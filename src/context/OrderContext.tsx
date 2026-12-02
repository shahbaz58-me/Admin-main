import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { requireSupabase, supabase } from '../lib/supabase';
import type { Json, TablesUpdate } from '../lib/supabase.types';
import {
  STORAGE_BUCKET_DELIVERABLES,
  createPrivateDownloadUrl,
  removePrivateFile,
  uploadOrderStorageObject,
} from '../lib/supabaseStorage';
import {
  isClientEmailJsConfigured,
  sendOrderStatusEmailNotification,
  shouldSendStatusEmail,
} from '../lib/emailjs';
import {
  CurrencyCode,
  DeliverableFile,
  Order,
  OrderStatus,
  PaymentStatus,
  RevisionHistoryEntry,
} from '../types';
import {
  appendActivityEvent,
  appendDeliverablesUnique,
  canEditDeliveryAndRevisions,
  formatCurrency,
  formatFileSize,
  inferDeliverableFileType,
  isPaymentCleared,
  isValidHttpsUrl,
  isValidOrderStoragePath,
  normalizeCurrency,
  resolveOpenRevisions,
  validateBriefSpecsInput,
  validateDeliverableUpload,
  validateDeliveryTime,
  validateNumberOfRevisions,
  validatePaymentRequestInput,
  validatePaymentVerification,
  validateQuoteAmount,
  validateRevisionRequestInput,
  validateRevisionResubmit,
  validateReviewNote,
  validateStatusTransition,
} from '../lib/validation';
import { buildNewBriefSupabasePayload } from '../lib/orderMapper';
import {
  mapSupabaseBriefRowsToOrders,
  subscribeSupabaseOrderList,
} from '../lib/supabaseOrderList';
import { adminListBriefs, adminPublishDelivery, adminSetBriefStatus } from '../lib/supabaseWorkflow';
import { buildDeliverableSummaries, sanitizeActivityHistoryForClient } from '../lib/syncMappers';
import { useAuth } from './AuthContext';
import { useNotifications } from './NotificationContext';

export interface SendPaymentRequestParams {
  amount: number;
  currency: CurrencyCode;
  paymentLink: string;
  paymentInstructions?: string;
  quoteBreakdown?: string;
  deliveryTime?: string;
  numberOfRevisions?: string | number | null;
  reviewNotes?: string;
}

export interface UploadDeliverablesOptions {
  version?: number;
  notes?: string;
  fileTypeLabel?: string;
  markAsDelivered?: boolean;
  resubmitRevision?: boolean;
}

export interface SaveDeliverablesAndProofParams {
  watermarkedProofUrl: string;
  watermarkedProofStoragePath?: string;
  watermarkedProofSizeBytes?: number;
  watermarkedProofContentType?: string;
  finalPrintReadyUrls: string[] | string;
  proofUrl?: string;
  finalFilesUrl?: string;
  finalFileMetaByUrl?: Record<string, { name: string; storagePath?: string; fileSize?: string; fileType?: string }>;
  deliverables?: DeliverableFile[];
  deliveryMessage?: string;
  setReadyForReview?: boolean;
}

interface OrderContextType {
  orders: Order[];
  loading: boolean;
  syncError: string | null;
  selectedOrder: Order | null;
  setSelectedOrder: (order: Order | null) => void;
  markBriefReviewed: (orderId: string, reviewNotes?: string) => Promise<void>;
  sendPaymentRequest: (orderId: string, params: SendPaymentRequestParams) => Promise<void>;
  updateDeliveryAndRevisions: (
    orderId: string,
    params: {
      deliveryTime?: string;
      numberOfRevisions?: string | number | null;
      relockAfterSave?: boolean;
    }
  ) => Promise<void>;
  setDeliveryRevisionsUnlocked: (orderId: string, unlocked: boolean) => Promise<void>;
  verifyPaymentManually: (orderId: string, paymentReference?: string) => Promise<void>;
  updatePaymentStatus: (orderId: string, paymentStatus: PaymentStatus) => Promise<void>;
  updateOrderStatus: (orderId: string, status: OrderStatus, note?: string) => Promise<void>;
  uploadDeliverables: (
    orderId: string,
    files: File[],
    options?: UploadDeliverablesOptions,
    onProgress?: (fileIndex: number, percent: number) => void
  ) => Promise<DeliverableFile[]>;
  replaceDeliverable: (
    orderId: string,
    deliverableId: string,
    file: File,
    onProgress?: (percent: number) => void
  ) => Promise<DeliverableFile>;
  replaceWatermarkedProof: (
    orderId: string,
    file: File,
    onProgress?: (percent: number) => void
  ) => Promise<{ url: string; storagePath: string }>;
  saveDeliverablesAndProof: (
    orderId: string,
    params: SaveDeliverablesAndProofParams
  ) => Promise<{ statusChangedToReview: boolean }>;
  resubmitRevision: (orderId: string, resolutionNotes?: string) => Promise<void>;
  clientAcceptDelivery: (orderId: string, clientFeedback?: string) => Promise<void>;
  clientRequestRevision: (orderId: string, feedback: string) => Promise<void>;
  removeDeliverable: (orderId: string, deliverableId: string) => Promise<void>;
  updateOrderNotes: (
    orderId: string,
    briefInstructions?: string,
    internalAdminNotes?: string
  ) => Promise<void>;
  updateOrderSpecs: (
    orderId: string,
    specs: {
      numberOfItems?: string | number | null;
      artworkComplexity?: string | null;
      turnaroundUrgency?: string;
      numberOfRevisions?: string | number | null;
      quoteAmount?: string | number | null;
      paymentLink?: string;
      designName?: string;
      briefInstructions?: string;
    }
  ) => Promise<void>;
  createOrder: (orderData: Partial<Order>) => Promise<string>;
  recordEmailDispatchStatus: (
    orderId: string,
    result: { emailSent: boolean; emailSentAt?: string; emailDeliveryError?: string }
  ) => Promise<void>;
  deleteOrder: (orderId: string) => Promise<void>;
  resolveOrderCollection: (orderId: string) => 'orders' | 'briefs';
}

const OrderContext = createContext<OrderContextType | undefined>(undefined);

type ApiCallOutcome =
  | { handled: true; data: Record<string, unknown> }
  | { handled: false; reason: 'iam_unavailable' | 'network' };

async function getSupabaseAccessToken(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  return data.session?.access_token ?? null;
}

async function callPrivilegedOrderApi(
  endpoint: string,
  body: Record<string, unknown>
): Promise<ApiCallOutcome> {
  const accessToken = await getSupabaseAccessToken();
  if (!accessToken) {
    return { handled: false, reason: 'network' };
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  } catch {
    return { handled: false, reason: 'network' };
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const rawText = await response.text().catch(() => '');
  const isHtml =
    contentType.includes('text/html') ||
    rawText.trim().toLowerCase().startsWith('<!doctype') ||
    rawText.trim().toLowerCase().startsWith('<html') ||
    /<html[\s>]/i.test(rawText);

  if (isHtml || response.status === 404) {
    return { handled: false, reason: 'network' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { handled: false, reason: 'network' };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { handled: false, reason: 'network' };
  }

  const record = parsed as Record<string, unknown>;

  if (response.status === 503 && record.code === 'SERVER_IAM_NOT_CONFIGURED') {
    return { handled: false, reason: 'iam_unavailable' };
  }

  if (!response.ok) {
    const errorMsg =
      typeof record.error === 'string' && record.error.trim()
        ? record.error.trim()
        : `Server request failed with HTTP ${response.status}.`;
    throw new Error(errorMsg);
  }

  if (record.success !== true) {
    const errorMsg =
      typeof record.error === 'string' && record.error.trim()
        ? record.error.trim()
        : `API operation failed: Unconfirmed success response from ${endpoint}.`;
    throw new Error(errorMsg);
  }

  return { handled: true, data: record };
}

export const OrderProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, loading: authLoading, isAdmin, adminEmail, adminRole } = useAuth();
  const { createNotification } = useNotifications();
  const createNotificationRef = useRef(createNotification);
  createNotificationRef.current = createNotification;
  const hasInitializedOrdersRef = useRef(false);
  const previousOrderStatesRef = useRef<
    Map<
      string,
      {
        status: OrderStatus;
        revisionCount: number;
        acceptedAt?: string;
        clientPaymentConfirmedAt?: string;
      }
    >
  >(new Map());
  const docCollectionMapRef = useRef<Map<string, 'orders' | 'briefs'>>(new Map());

  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading || !user || !isAdmin) {
      hasInitializedOrdersRef.current = false;
      previousOrderStatesRef.current.clear();
      docCollectionMapRef.current.clear();
      setOrders([]);
      setSelectedOrderId(null);
      setSyncError(null);
      setLoading(authLoading);
      return;
    }

    if (!supabase) {
      setOrders([]);
      setLoading(false);
      setSyncError('Supabase client is not configured.');
      return;
    }

    setLoading(true);
    setSyncError(null);

    const unsubscribeSupabase = subscribeSupabaseOrderList({
      onOrders: (mappedOrders, nextCollectionMap) => {
        if (!hasInitializedOrdersRef.current) {
          hasInitializedOrdersRef.current = true;
          previousOrderStatesRef.current.clear();
          mappedOrders.forEach((ord) => {
            previousOrderStatesRef.current.set(ord.id, {
              status: ord.status,
              revisionCount: ord.revisionHistory?.length || 0,
              acceptedAt: ord.acceptedAt,
              clientPaymentConfirmedAt: ord.clientPaymentConfirmedAt,
            });
          });
        } else {
          mappedOrders.forEach((ord) => {
            const prev = previousOrderStatesRef.current.get(ord.id);
            if (!prev) {
              createNotificationRef
                .current(
                  'new_brief',
                  `New brief submitted: ${ord.orderNumber}`,
                  `${ord.clientName} submitted "${ord.designName}".`,
                  ord.id,
                  ord.orderNumber,
                  'brief_submitted'
                )
                .catch(() => {});
              return;
            }

            if (
              ord.clientPaymentConfirmedAt &&
              ord.clientPaymentConfirmedAt !== prev.clientPaymentConfirmedAt
            ) {
              createNotificationRef
                .current(
                  'payment_made',
                  `Payment confirmation submitted: ${ord.orderNumber}`,
                  `${ord.clientName} marked payment completed for "${ord.designName}". Verify funds and mark Paid.`,
                  ord.id,
                  ord.orderNumber,
                  `client_claim_${ord.clientPaymentConfirmedAt}`
                )
                .catch(() => {});
            }

            const nextRevCount = ord.revisionHistory?.length || 0;
            if (
              (ord.status === 'In Revision' && prev.status !== 'In Revision') ||
              nextRevCount > prev.revisionCount
            ) {
              createNotificationRef
                .current(
                  'revision_requested',
                  `Revision Requested: ${ord.orderNumber}`,
                  ord.revisionNotes
                    ? `${ord.clientName}: "${ord.revisionNotes.slice(0, 80)}"`
                    : `${ord.clientName} requested artwork revisions.`,
                  ord.id,
                  ord.orderNumber,
                  `rev_req_r${Math.max(1, nextRevCount)}`
                )
                .catch(() => {});
            } else if (
              (ord.status === 'Completed' || Boolean(ord.acceptedAt)) &&
              prev.status !== 'Completed' &&
              !prev.acceptedAt
            ) {
              createNotificationRef
                .current(
                  'order_completed',
                  `Delivery Accepted: ${ord.orderNumber}`,
                  `${ord.clientName} accepted final deliverables for "${ord.designName}".`,
                  ord.id,
                  ord.orderNumber,
                  'accepted'
                )
                .catch(() => {});
            }
          });

          previousOrderStatesRef.current.clear();
          mappedOrders.forEach((ord) => {
            previousOrderStatesRef.current.set(ord.id, {
              status: ord.status,
              revisionCount: ord.revisionHistory?.length || 0,
              acceptedAt: ord.acceptedAt,
              clientPaymentConfirmedAt: ord.clientPaymentConfirmedAt,
            });
          });
        }

        docCollectionMapRef.current = nextCollectionMap;
        setOrders(mappedOrders);
        setLoading(false);
        setSyncError(null);
      },
      onError: (message) => {
        setLoading(false);
        setSyncError(message);
      },
    });

    return () => {
      hasInitializedOrdersRef.current = false;
      previousOrderStatesRef.current.clear();
      docCollectionMapRef.current.clear();
      unsubscribeSupabase();
    };
  }, [authLoading, user, isAdmin]);

  const selectedOrder = useMemo(
    () => orders.find((o) => o.id === selectedOrderId) || null,
    [orders, selectedOrderId]
  );

  const setSelectedOrder = (order: Order | null) => {
    setSelectedOrderId(order ? order.id : null);
  };

  const resolveOrderCollection = (orderId: string): 'orders' | 'briefs' => {
    return docCollectionMapRef.current.get(orderId) || 'briefs';
  };

  const getOrderOrThrow = (orderId: string): Order => {
    const found = orders.find((o) => o.id === orderId);
    if (!found) {
      throw new Error(`Order ${orderId} was not found in active Supabase state.`);
    }
    return found;
  };

  const refreshSupabaseOrders = async () => {
    const rows = await adminListBriefs();
    const { orders: mappedOrders, collectionMap } = mapSupabaseBriefRowsToOrders(rows);
    docCollectionMapRef.current = collectionMap;
    setOrders(mappedOrders);
    setSyncError(null);
  };

  const updateSupabaseBrief = async (
    orderId: string,
    opts: {
      columns?: TablesUpdate<'briefs'>;
      briefDataPatch?: Record<string, unknown>;
      briefDataDeleteKeys?: string[];
      skipRefresh?: boolean;
    }
  ) => {
    const client = requireSupabase();
    const { data: existingRow, error: fetchError } = await client
      .from('briefs')
      .select('brief_data')
      .eq('id', orderId)
      .single();

    if (fetchError) {
      throw new Error(fetchError.message);
    }

    const baseBriefData =
      existingRow?.brief_data &&
      typeof existingRow.brief_data === 'object' &&
      !Array.isArray(existingRow.brief_data)
        ? ({ ...(existingRow.brief_data as Record<string, unknown>) } as Record<string, unknown>)
        : {};

    if (opts.briefDataPatch) {
      Object.assign(baseBriefData, opts.briefDataPatch);
    }
    if (opts.briefDataDeleteKeys) {
      for (const key of opts.briefDataDeleteKeys) {
        delete baseBriefData[key];
      }
    }

    const now = new Date().toISOString();
    const updatePayload: TablesUpdate<'briefs'> = {
      ...(opts.columns || {}),
      brief_data: baseBriefData as NonNullable<Json>,
      updated_at: now,
    };

    const { error: updateError } = await client
      .from('briefs')
      .update(updatePayload)
      .eq('id', orderId);

    if (updateError) {
      throw new Error(updateError.message);
    }

    if (!opts.skipRefresh) {
      await refreshSupabaseOrders();
    }
  };

  const triggerOrderStatusEmailIfNeeded = async (
    orderSnapshot: Order,
    previousStatus: OrderStatus,
    nextStatus: OrderStatus
  ) => {
    const stage = shouldSendStatusEmail(previousStatus, nextStatus);
    if (!stage) return;

    const accessToken = await getSupabaseAccessToken();
    const result = await sendOrderStatusEmailNotification({
      order: orderSnapshot,
      previousStatus,
      nextStatus,
      idToken: accessToken,
    });

    if (result.sent) {
      await updateSupabaseBrief(orderSnapshot.id, {
        briefDataPatch: {
          statusEmailHandledBy: 'admin_panel',
          lastStatusEmailStage: result.stage,
          lastStatusEmailProvider: result.provider,
          lastStatusEmailSentAt: result.sentAt,
        },
        briefDataDeleteKeys: ['lastStatusEmailError'],
        skipRefresh: true,
      }).catch(() => {});
    } else if (!result.skipped && result.error) {
      await updateSupabaseBrief(orderSnapshot.id, {
        briefDataPatch: {
          lastStatusEmailStage: result.stage || stage,
          lastStatusEmailError: result.error.slice(0, 500),
        },
        skipRefresh: true,
      }).catch(() => {});
    }
  };

  const markBriefReviewed = async (orderId: string, reviewNotes?: string) => {
    const order = getOrderOrThrow(orderId);
    if (order.status === 'Completed') {
      throw new Error('Completed orders cannot be modified.');
    }

    const noteCheck = validateReviewNote(reviewNotes);
    if (noteCheck.valid === false) {
      throw new Error(noteCheck.error);
    }

    const now = new Date().toISOString();
    const cleanNotes = noteCheck.value;
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      eventKey: `brief_reviewed_${orderId}`,
      action: 'Brief Reviewed',
      details: cleanNotes
        ? `Admin ${adminEmail || 'Studio Admin'} reviewed artwork specs: "${cleanNotes}"`
        : `Admin ${adminEmail || 'Studio Admin'} reviewed artwork specs and instructions.`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const sanitizedHistory = sanitizeActivityHistoryForClient(updatedHistory);
    const briefDataPatch: Record<string, unknown> = {
      status: order.status,
      activityHistory: sanitizedHistory,
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
    };

    if (cleanNotes) {
      briefDataPatch.reviewNotes = cleanNotes;
      briefDataPatch.clientReviewUpdate = cleanNotes;
      briefDataPatch.reviewRecordedAt = now;
      briefDataPatch.reviewRecordedBy = 'Press Ready Studio';
    }

    // The database stores canonical workflow states; the Admin UI uses
    // friendly labels such as "Under Review". Change status through the RPC.
    await adminSetBriefStatus(orderId, 'Brief Reviewed');
    await updateSupabaseBrief(orderId, {
      briefDataPatch,
    });

    await createNotification(
      'status_change',
      `Brief reviewed for ${order.orderNumber}`,
      cleanNotes
        ? `Review note: "${cleanNotes.slice(0, 80)}"`
        : `${order.designName} reviewed by admin under Under Review.`,
      orderId,
      order.orderNumber,
      `brief_reviewed_${now}`
    );
  };

  const sendPaymentRequest = async (orderId: string, params: SendPaymentRequestParams) => {
    const order = getOrderOrThrow(orderId);
    const check = validatePaymentRequestInput({
      amount: params.amount,
      currency: params.currency,
      paymentLink: params.paymentLink,
      orderStatus: order.status,
      deliveryTime: params.deliveryTime,
      numberOfRevisions: params.numberOfRevisions,
    });
    if (check.valid === false) {
      throw new Error(check.error);
    }

    const dtCheck =
      params.deliveryTime !== undefined
        ? validateDeliveryTime(params.deliveryTime, false)
        : ({ valid: true, value: order.turnaroundUrgency || '' } as const);
    if (dtCheck.valid === false) {
      throw new Error(dtCheck.error);
    }

    const revCheck =
      params.numberOfRevisions !== undefined
        ? validateNumberOfRevisions(params.numberOfRevisions)
        : ({ valid: true, value: order.numberOfRevisions ?? null } as const);
    if (revCheck.valid === false) {
      throw new Error(revCheck.error);
    }

    const deliveryChanged =
      params.deliveryTime !== undefined && dtCheck.value !== (order.turnaroundUrgency || '');
    const revisionsChanged =
      params.numberOfRevisions !== undefined &&
      (revCheck.value ?? undefined) !== order.numberOfRevisions;

    if (deliveryChanged || revisionsChanged) {
      const lockCheck = canEditDeliveryAndRevisions(order);
      if (lockCheck.allowed === false) {
        throw new Error(lockCheck.reason);
      }
    }

    const noteCheck = validateReviewNote(params.reviewNotes);
    if (noteCheck.valid === false) {
      throw new Error(noteCheck.error);
    }

    const cleanLink = params.paymentLink.trim();
    const cleanInstructions = (params.paymentInstructions || '').trim();
    const cleanBreakdown = (params.quoteBreakdown || '').trim();
    const cleanReviewNotes = noteCheck.value;

    const apiOutcome = await callPrivilegedOrderApi(
      `/api/orders/${encodeURIComponent(orderId)}/quote-update`,
      {
        amount: Number(params.amount),
        currency: params.currency,
        paymentLink: cleanLink,
        paymentInstructions: cleanInstructions,
        quoteBreakdown: cleanBreakdown,
        reviewNotes: cleanReviewNotes,
        ...(params.deliveryTime !== undefined ? { deliveryTime: dtCheck.value } : {}),
        ...(params.numberOfRevisions !== undefined ? { numberOfRevisions: revCheck.value } : {}),
      }
    );

    if (apiOutcome.handled) {
      await refreshSupabaseOrders();
      return;
    }

    const now = new Date().toISOString();
    const formattedAmount = formatCurrency(params.amount, params.currency);

    const deliverySummaryParts: string[] = [];
    if (dtCheck.value) deliverySummaryParts.push(`Delivery: ${dtCheck.value}`);
    if (revCheck.value !== null) {
      deliverySummaryParts.push(`Revisions: ${revCheck.value}`);
    }

    const updatedHistory = appendActivityEvent(order.activityHistory, {
      eventKey: `payment_requested_${orderId}_${now}`,
      action: 'Quote & Payment Pending Updated',
      details: `Updated fee to ${formattedAmount}${
        cleanLink ? ' with verified HTTPS external payment link' : ' (no external payment link)'
      }.${deliverySummaryParts.length > 0 ? ` (${deliverySummaryParts.join(' · ')})` : ''}${
        cleanReviewNotes ? ` Note: "${cleanReviewNotes}"` : ''
      }`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const columns: TablesUpdate<'briefs'> = {
      quote_amount: Number(params.amount),
      currency: params.currency,
      payment_link: cleanLink || null,
      payment_instructions: cleanInstructions || null,
      payment_status: 'pending',
      status: 'Payment Pending',
      ...(params.deliveryTime !== undefined ? { delivery_time: dtCheck.value || null } : {}),
      ...(params.numberOfRevisions !== undefined ? { number_of_revisions: revCheck.value } : {}),
    };

    const briefDataPatch: Record<string, unknown> = {
      quoteAmount: Number(params.amount),
      amount: Number(params.amount),
      currency: params.currency,
      quoteBreakdown: cleanBreakdown,
      paymentLink: cleanLink,
      paymentUrl: cleanLink,
      paymentInstructions: cleanInstructions,
      paymentStatus: 'Pending Payment',
      paymentRequestedAt: now,
      paymentRequestedBy: 'Press Ready Studio',
      status: 'Payment Pending',
      clientNotification: {
        type: 'payment_pending',
        title: `Quote ready for ${order.orderNumber}`,
        message: `Price set to ${formattedAmount}. Status moved to Payment Pending.`,
        createdAt: now,
      },
      activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
    };

    const briefDataDeleteKeys: string[] = [];
    if (params.deliveryTime !== undefined) {
      briefDataPatch.turnaroundUrgency = dtCheck.value;
      briefDataPatch.deliveryTime = dtCheck.value;
    }
    if (params.numberOfRevisions !== undefined) {
      if (revCheck.value !== null) {
        briefDataPatch.numberOfRevisions = revCheck.value;
      } else {
        briefDataDeleteKeys.push('numberOfRevisions');
      }
    }
    if (cleanReviewNotes) {
      briefDataPatch.reviewNotes = cleanReviewNotes;
      briefDataPatch.clientReviewUpdate = cleanReviewNotes;
      briefDataPatch.reviewRecordedAt = now;
      briefDataPatch.reviewRecordedBy = 'Press Ready Studio';
    }

    await updateSupabaseBrief(orderId, {
      columns,
      briefDataPatch,
      briefDataDeleteKeys,
    });

    await createNotification(
      'status_change',
      `Order ${order.orderNumber} moved to Payment Pending`,
      `Quote set to ${formattedAmount}${cleanLink ? ' with payment link' : ''}.`,
      orderId,
      order.orderNumber,
      `pay_req_${now}`
    );
  };

  const updateDeliveryAndRevisions = async (
    orderId: string,
    params: {
      deliveryTime?: string;
      numberOfRevisions?: string | number | null;
      relockAfterSave?: boolean;
    }
  ) => {
    const order = getOrderOrThrow(orderId);
    const lockCheck = canEditDeliveryAndRevisions(order);
    if (lockCheck.allowed === false) {
      throw new Error(lockCheck.reason);
    }

    const dtCheck =
      params.deliveryTime !== undefined
        ? validateDeliveryTime(params.deliveryTime, false)
        : ({ valid: true, value: order.turnaroundUrgency || '' } as const);
    if (dtCheck.valid === false) {
      throw new Error(dtCheck.error);
    }

    const revCheck =
      params.numberOfRevisions !== undefined
        ? validateNumberOfRevisions(params.numberOfRevisions)
        : ({ valid: true, value: order.numberOfRevisions ?? null } as const);
    if (revCheck.valid === false) {
      throw new Error(revCheck.error);
    }

    const now = new Date().toISOString();
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: 'Delivery & Revisions Updated',
      details: `Updated Delivery Time (${dtCheck.value || 'Not specified'}) and Number of Revisions (${
        revCheck.value !== null ? revCheck.value : 'Not specified'
      }).`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const columns: TablesUpdate<'briefs'> = {};
    const briefDataPatch: Record<string, unknown> = {
      activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
    };
    const briefDataDeleteKeys: string[] = [];

    if (params.deliveryTime !== undefined) {
      columns.delivery_time = dtCheck.value || null;
      briefDataPatch.turnaroundUrgency = dtCheck.value;
      briefDataPatch.deliveryTime = dtCheck.value;
    }
    if (params.numberOfRevisions !== undefined) {
      columns.number_of_revisions = revCheck.value;
      if (revCheck.value !== null) {
        briefDataPatch.numberOfRevisions = revCheck.value;
      } else {
        briefDataDeleteKeys.push('numberOfRevisions');
      }
    }
    if (order.paymentStatus === 'Paid' && params.relockAfterSave !== false) {
      briefDataPatch.deliveryRevisionsUnlocked = false;
    }

    await updateSupabaseBrief(orderId, {
      columns,
      briefDataPatch,
      briefDataDeleteKeys,
    });
  };

  const setDeliveryRevisionsUnlocked = async (orderId: string, unlocked: boolean) => {
    const order = getOrderOrThrow(orderId);
    if (order.status === 'Completed') {
      throw new Error('Completed orders are locked and cannot be modified.');
    }
    if (adminRole !== 'superadmin' && adminRole !== 'admin') {
      throw new Error('Only an authorized Admin can reopen locked Delivery & Revisions fields.');
    }

    const now = new Date().toISOString();
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: unlocked ? 'Reopened Delivery & Revisions Editing' : 'Locked Delivery & Revisions Editing',
      details: unlocked
        ? `Authorized admin ${adminEmail || 'Studio Admin'} reopened Delivery Time and Revisions editing after payment verification.`
        : `Authorized admin ${adminEmail || 'Studio Admin'} locked Delivery Time and Revisions editing.`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    await updateSupabaseBrief(orderId, {
      briefDataPatch: {
        deliveryRevisionsUnlocked: unlocked,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      },
    });
  };

  const verifyPaymentManually = async (orderId: string, paymentReference?: string) => {
    const order = getOrderOrThrow(orderId);
    const check = validatePaymentVerification(order);
    if (check.valid === false) {
      throw new Error(check.error);
    }

    const cleanRef = (paymentReference || '').trim();
    const apiOutcome = await callPrivilegedOrderApi(
      `/api/orders/${encodeURIComponent(orderId)}/verify-payment`,
      {
        paymentReference: cleanRef,
      }
    );

    if (apiOutcome.handled) {
      await refreshSupabaseOrders();
      return;
    }

    const now = new Date().toISOString();
    const formattedAmount = formatCurrency(order.quoteAmount, order.currency);

    const updatedHistory = appendActivityEvent(order.activityHistory, {
      eventKey: `payment_verified_${orderId}`,
      action: 'Payment Manually Verified',
      details: `Studio Admin verified ${formattedAmount} received${cleanRef ? ` (Ref: ${cleanRef})` : ''}. Order moved to In Progress and Delivery & Revisions locked.`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const { data: authData, error: authError } = await requireSupabase().auth.getUser();
    if (authError || !authData.user?.id) {
      throw new Error('Could not verify the signed-in admin identity. Please sign in again.');
    }

    await updateSupabaseBrief(orderId, {
      columns: {
        payment_status: 'verified',
        payment_verified_at: now,
        payment_verified_by: authData.user.id,
        status: 'Order In Progress',
      },
      briefDataPatch: {
        paymentStatus: 'Paid',
        paymentVerifiedAt: now,
        paymentReference: cleanRef,
        deliveryRevisionsUnlocked: false,
        status: 'In Progress',
        clientNotification: {
          type: 'payment_verified',
          title: `Payment verified for ${order.orderNumber}`,
          message: `Payment of ${formattedAmount} confirmed. Artwork production is now In Progress.`,
          createdAt: now,
        },
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      },
    });

    await createNotification(
      'payment_made',
      `Payment verified for ${order.orderNumber}`,
      `Admin confirmed ${formattedAmount}. Production started (In Progress).`,
      orderId,
      order.orderNumber,
      'payment_verified'
    );
  };

  const updatePaymentStatus = async (orderId: string, paymentStatus: PaymentStatus) => {
    const order = getOrderOrThrow(orderId);
    if (order.status === 'Completed') {
      throw new Error('Completed orders are locked and cannot be modified.');
    }
    if (paymentStatus === 'Paid') {
      await verifyPaymentManually(orderId, order.paymentReference);
      return;
    }

    const databasePaymentStatus: Record<PaymentStatus, string> = {
      Unquoted: 'unpaid',
      'Quote Sent': 'pending',
      'Pending Payment': 'pending',
      Paid: 'verified',
      Waived: 'waived',
      Refunded: 'refunded',
    };
    const canonicalStatus = databasePaymentStatus[paymentStatus];
    if (!canonicalStatus) {
      throw new Error('Unsupported payment status.');
    }
    if (order.status !== 'Under Review' && order.status !== 'Payment Pending'
        && (canonicalStatus === 'unpaid' || canonicalStatus === 'pending' || canonicalStatus === 'rejected' || canonicalStatus === 'refunded')) {
      throw new Error('Payment cannot be downgraded after production has started.');
    }

    const now = new Date().toISOString();
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: 'Payment Status Updated',
      details: `Payment status updated from ${order.paymentStatus} to ${paymentStatus}.`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    await updateSupabaseBrief(orderId, {
      columns: { payment_status: canonicalStatus },
      briefDataPatch: {
        paymentStatus,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      },
    });
  };

  const updateOrderStatus = async (orderId: string, status: OrderStatus, note?: string) => {
    const order = getOrderOrThrow(orderId);
    const transitionCheck = validateStatusTransition(order.status, status, order.paymentStatus);
    if (transitionCheck.valid === false) {
      throw new Error(transitionCheck.error);
    }

    // Route every status transition through the database workflow RPC.
    // The database maps UI labels to canonical brief statuses and enforces
    // payment verification and client acceptance independently of the UI.
    const rpcStatus =
      status === 'Under Review' ? 'Brief Reviewed' : status;
    await adminSetBriefStatus(orderId, rpcStatus, note);
    await refreshSupabaseOrders();

    const now = new Date().toISOString();
    await createNotification(
      'status_change',
      `Order ${order.orderNumber} updated to ${status}`,
      `Status changed from ${order.status} to ${status}.`,
      orderId,
      order.orderNumber,
      `status_${status}_${now}`
    );

    await triggerOrderStatusEmailIfNeeded(order, order.status, status).catch(() => {});
  };

  const uploadDeliverables = async (
    orderId: string,
    files: File[],
    options: UploadDeliverablesOptions = {},
    onProgress?: (fileIndex: number, percent: number) => void
  ): Promise<DeliverableFile[]> => {
    const order = getOrderOrThrow(orderId);
    if (!files || files.length === 0) {
      throw new Error('Select at least one file to upload.');
    }
    const uploadCheck = validateDeliverableUpload(order);
    if (uploadCheck.valid === false) {
      throw new Error(uploadCheck.error);
    }
    if (!isPaymentCleared(order.paymentStatus)) {
      throw new Error('Payment must be verified or waived before publishing deliverables.');
    }

    const shouldResubmit = Boolean(options.resubmitRevision) && order.status === 'In Revision';
    const publishForReview =
      options.markAsDelivered !== false &&
      (order.status === 'In Progress' || order.status === 'Delivered' || shouldResubmit);
    const uploadedDeliverables: DeliverableFile[] = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const uploaded = await uploadOrderStorageObject(
        orderId,
        'deliverables',
        file,
        (pct) => onProgress?.(i, pct),
        STORAGE_BUCKET_DELIVERABLES
      );

      const published = await adminPublishDelivery({
        briefId: orderId,
        name: file.name,
        storagePath: uploaded.storagePath,
        contentType: file.type || 'application/octet-stream',
        sizeBytes: uploaded.sizeBytes,
        isPreview: false,
        notes: (options.notes || '').trim() || null,
        idempotencyKey: `admin-upload:${orderId}:${uploaded.storagePath}`,
        publishForReview,
      }) as {
        id: string;
        name: string;
        storage_path: string;
        content_type: string;
        size_bytes: number;
        version: number;
        created_at: string;
        notes: string | null;
      };

      uploadedDeliverables.push({
        id: published.id,
        name: published.name,
        // Never persist a bearer signed URL in brief_data. The Client Panel
        // requests a fresh, short-lived URL only after the server-side gates pass.
        url: '',
        storagePath: published.storage_path,
        version: published.version,
        fileType: options.fileTypeLabel || published.content_type || 'Production File',
        fileSize: formatFileSize(published.size_bytes),
        uploadedAt: published.created_at || new Date().toISOString(),
        uploadedBy: adminEmail || 'Admin',
        notes: published.notes || (options.notes || '').trim(),
      });
    }

    const now = new Date().toISOString();
    const mergedDeliverables = appendDeliverablesUnique(order.deliverables, uploadedDeliverables);
    const nextStatus: OrderStatus = publishForReview ? 'Delivered' : order.status;
    const nextRevisionHistory = shouldResubmit
      ? resolveOpenRevisions(order.revisionHistory, 'Studio Admin', options.notes)
      : order.revisionHistory;

    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: shouldResubmit ? 'Revision Completed & Resubmitted' : 'Deliverables Uploaded',
      details: `Uploaded ${uploadedDeliverables.length} file(s) (${uploadedDeliverables
        .map((f) => f.name)
        .join(', ')}).${publishForReview ? ' Status updated to Ready for Review.' : ' Files saved as draft.'}`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const deliverableEmailStage = shouldSendStatusEmail(order.status, nextStatus);
    const clientEmailJsActive = isClientEmailJsConfigured();

    await updateSupabaseBrief(orderId, {
      briefDataPatch: {
        deliverableSummaries: buildDeliverableSummaries(mergedDeliverables),
        deliverables: mergedDeliverables,
        downloadUnlocked: false,
        revisionHistory: nextRevisionHistory,
        status: nextStatus,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
        ...(publishForReview
          ? {
              proofReadyAt: now,
              clientNotification: {
                type: 'order_delivered',
                title: `Print-ready delivery ready for review: ${order.orderNumber}`,
                message: 'Your delivery is ready. Review the available preview and accept the final files or request a revision.',
                createdAt: now,
              },
            }
          : {}),
        ...(deliverableEmailStage && clientEmailJsActive
          ? {
              statusEmailHandledBy: 'admin_panel',
              lastStatusEmailStage: deliverableEmailStage,
            }
          : {}),
      },
    });

    await createNotification(
      'status_change',
      publishForReview
        ? `Deliverables ready for review: ${order.orderNumber}`
        : `Draft deliverables uploaded: ${order.orderNumber}`,
      `${uploadedDeliverables.length} file(s) uploaded to private storage.`,
      orderId,
      order.orderNumber,
      `deliv_${now}`
    );

    if (publishForReview) {
      await triggerOrderStatusEmailIfNeeded(
        { ...order, deliverables: mergedDeliverables },
        order.status,
        nextStatus
      ).catch(() => {});
    }

    await refreshSupabaseOrders();
    return uploadedDeliverables;
  };

  const replaceDeliverable = async (
    orderId: string,
    deliverableId: string,
    file: File,
    onProgress?: (percent: number) => void
  ): Promise<DeliverableFile> => {
    const order = getOrderOrThrow(orderId);
    const uploadCheck = validateDeliverableUpload(order);
    if (uploadCheck.valid === false) {
      throw new Error(uploadCheck.error);
    }
    if (!isPaymentCleared(order.paymentStatus)) {
      throw new Error('Payment must be verified or waived before replacing deliverables.');
    }

    const existing = (order.deliverables || []).find((d) => d.id === deliverableId);
    if (!existing) throw new Error('Deliverable entry not found.');

    const uploaded = await uploadOrderStorageObject(
      orderId,
      'deliverables',
      file,
      onProgress,
      STORAGE_BUCKET_DELIVERABLES
    );
    const publishForReview = order.status === 'Delivered' || order.status === 'In Revision';
    const published = await adminPublishDelivery({
      briefId: orderId,
      name: file.name,
      storagePath: uploaded.storagePath,
      contentType: file.type || 'application/octet-stream',
      sizeBytes: uploaded.sizeBytes,
      isPreview: false,
      notes: 'Replacement deliverable',
      idempotencyKey: `admin-replace:${orderId}:${uploaded.storagePath}`,
      publishForReview,
    }) as {
      id: string;
      name: string;
      storage_path: string;
      content_type: string;
      size_bytes: number;
      version: number;
      created_at: string;
      notes: string | null;
    };

    const now = new Date().toISOString();
    const replacement: DeliverableFile = {
      id: published.id,
      name: published.name,
      url: '',
      storagePath: published.storage_path,
      version: published.version,
      fileType: inferDeliverableFileType(file.name) || published.content_type || file.type || existing.fileType,
      fileSize: formatFileSize(published.size_bytes),
      uploadedAt: published.created_at || now,
      uploadedBy: adminEmail || 'Admin',
      notes: published.notes || '',
    };
    const nextDeliverables = [
      ...(order.deliverables || []).filter((d) => d.id !== deliverableId),
      replacement,
    ];
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: 'Deliverable Replaced',
      details: `Replaced "${existing.name}" (v${existing.version}) with "${replacement.name}" (v${replacement.version}).`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    await updateSupabaseBrief(orderId, {
      briefDataPatch: {
        deliverableSummaries: buildDeliverableSummaries(nextDeliverables),
        deliverables: nextDeliverables,
        downloadUnlocked: false,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      },
    });

    // Remove the replaced metadata/object only after the new record is committed.
    if (existing.storagePath) {
      const { error: deleteError } = await requireSupabase()
        .from('deliverables')
        .delete()
        .eq('brief_id', orderId)
        .eq('storage_path', existing.storagePath);
      if (deleteError) throw deleteError;
      if (isValidOrderStoragePath(existing.storagePath)) {
        await removePrivateFile(STORAGE_BUCKET_DELIVERABLES, existing.storagePath);
      }
    }

    await refreshSupabaseOrders();
    return replacement;
  };

  const replaceWatermarkedProof = async (
    orderId: string,
    file: File,
    onProgress?: (percent: number) => void
  ): Promise<{ url: string; storagePath: string }> => {
    const order = getOrderOrThrow(orderId);
    if (order.status === 'Completed') {
      throw new Error('Completed orders are locked and cannot be modified.');
    }
    if (!isPaymentCleared(order.paymentStatus)) {
      throw new Error('Payment must be verified or waived before publishing a proof preview.');
    }

    const uploaded = await uploadOrderStorageObject(
      orderId,
      'proofs',
      file,
      onProgress,
      STORAGE_BUCKET_DELIVERABLES
    );
    const published = await adminPublishDelivery({
      briefId: orderId,
      name: file.name,
      storagePath: uploaded.storagePath,
      contentType: file.type || 'image/png',
      sizeBytes: uploaded.sizeBytes,
      isPreview: true,
      notes: 'Watermarked proof preview',
      idempotencyKey: `admin-preview:${orderId}:${uploaded.storagePath}`,
      publishForReview: true,
    }) as { id: string; storage_path: string; created_at: string };

    const now = new Date().toISOString();
    const shortLivedPreviewUrl = await createPrivateDownloadUrl(
      STORAGE_BUCKET_DELIVERABLES,
      published.storage_path,
      300
    );
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: 'Watermarked Proof Uploaded',
      details: `Uploaded updated watermarked proof "${file.name}".`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    await updateSupabaseBrief(orderId, {
      briefDataPatch: {
        watermarkedProofUrl: shortLivedPreviewUrl,
        watermarkedProofStoragePath: published.storage_path,
        proofUrl: shortLivedPreviewUrl,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      },
    });
    await refreshSupabaseOrders();
    return { url: shortLivedPreviewUrl, storagePath: published.storage_path };
  };

  const saveDeliverablesAndProof = async (
    orderId: string,
    params: SaveDeliverablesAndProofParams
  ): Promise<{ statusChangedToReview: boolean }> => {
    const order = getOrderOrThrow(orderId);
    const paymentCleared = isPaymentCleared(order.paymentStatus);
    if (!paymentCleared) {
      throw new Error('Payment must be verified or waived before publishing delivery files.');
    }

    const shouldSetReview = Boolean(params.setReadyForReview);
    const cleanDeliveryMessage = (params.deliveryMessage || '').trim().slice(0, 500);
    const finalItems = Array.isArray(params.deliverables) ? params.deliverables : [];
    const externalUrls = [
      ...(Array.isArray(params.finalPrintReadyUrls)
        ? params.finalPrintReadyUrls
        : typeof params.finalPrintReadyUrls === 'string'
          ? [params.finalPrintReadyUrls]
          : []),
      params.proofUrl || '',
      params.finalFilesUrl || '',
      params.watermarkedProofUrl || '',
    ].filter((url) => typeof url === 'string' && url.trim());

    if (externalUrls.length) {
      throw new Error('External or pre-signed URLs are not accepted for final delivery. Upload the actual files to private storage.');
    }

    if (finalItems.some((item) => !item.storagePath || !isValidOrderStoragePath(item.storagePath))) {
      throw new Error('Every final deliverable must be uploaded to the private deliverables storage folder.');
    }

    if (shouldSetReview && !finalItems.length) {
      throw new Error('Upload at least one new private final print-ready file before publishing delivery for review.');
    }

    const newDeliverables: DeliverableFile[] = [];
    for (const [index, item] of finalItems.entries()) {
      const sizeBytes = Number((item as DeliverableFile & { sizeBytes?: number }).sizeBytes || 0);
      const contentType =
        (item as DeliverableFile & { contentType?: string }).contentType ||
        item.fileType ||
        'application/octet-stream';

      if (!sizeBytes || sizeBytes > 50 * 1024 * 1024) {
        throw new Error(`File size is missing or invalid for "${item.name}". Please re-upload the file.`);
      }
      if (!item.storagePath!.startsWith(`briefs/${orderId}/deliverables/`)) {
        throw new Error(`Invalid private Storage path for "${item.name}".`);
      }

      const published = await adminPublishDelivery({
        briefId: orderId,
        name: item.name,
        storagePath: item.storagePath!,
        contentType,
        sizeBytes,
        isPreview: false,
        notes: item.notes || cleanDeliveryMessage || null,
        idempotencyKey: `admin-delivery:${orderId}:${item.storagePath}`,
        publishForReview: false,
      }) as {
        id: string;
        name: string;
        storage_path: string;
        content_type: string;
        size_bytes: number;
        version: number;
        created_at: string;
        notes: string | null;
      };

      newDeliverables.push({
        id: published.id,
        name: published.name,
        url: '',
        storagePath: published.storage_path,
        version: published.version,
        fileType: published.content_type || contentType,
        fileSize: formatFileSize(published.size_bytes),
        uploadedAt: published.created_at || new Date().toISOString(),
        uploadedBy: adminEmail || 'Admin',
        notes: published.notes || '',
      });
    }

    let publishedPreviewPath = '';
    if (params.watermarkedProofStoragePath) {
      const previewPath = params.watermarkedProofStoragePath;
      if (!previewPath.startsWith(`briefs/${orderId}/proofs/`)) {
        throw new Error('Watermarked proof must be uploaded to the private proofs folder.');
      }
      // Preview metadata is registered separately and remains non-downloadable
      // as a final file until the client accepts the verified delivery.
      const preview = await adminPublishDelivery({
        briefId: orderId,
        name: 'Watermarked proof preview',
        storagePath: previewPath,
        contentType: params.watermarkedProofContentType || 'image/png',
        sizeBytes: Number(params.watermarkedProofSizeBytes || 0),
        isPreview: true,
        notes: cleanDeliveryMessage || 'Watermarked proof preview',
        idempotencyKey: `admin-preview:${orderId}:${previewPath}`,
        publishForReview: false,
      }) as { storage_path: string };
      publishedPreviewPath = preview.storage_path;
    }

    if (shouldSetReview) {
      await adminSetBriefStatus(orderId, 'Delivered', cleanDeliveryMessage || undefined);
    }

    const now = new Date().toISOString();
    const nextStatus: OrderStatus = shouldSetReview ? 'Delivered' : order.status;
    const mergedDeliverables = appendDeliverablesUnique(order.deliverables || [], newDeliverables);
    const isInRevision = order.status === 'In Revision';
    const nextRevisionHistory =
      shouldSetReview && isInRevision
        ? resolveOpenRevisions(order.revisionHistory, adminEmail || 'Admin', cleanDeliveryMessage || undefined)
        : order.revisionHistory;
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: shouldSetReview
        ? isInRevision ? 'Revision Completed & Resubmitted' : 'Delivery Published for Review'
        : 'Private Delivery Files Uploaded',
      details: cleanDeliveryMessage ||
        `Registered ${newDeliverables.length} private final deliverable(s) in Supabase Storage.`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });
    const emailStage = shouldSendStatusEmail(order.status, nextStatus);
    const clientEmailJsActive = isClientEmailJsConfigured();

    await updateSupabaseBrief(orderId, {
      briefDataPatch: {
        deliverableSummaries: buildDeliverableSummaries(mergedDeliverables),
        deliverables: mergedDeliverables,
        finalPrintReadyUrls: [],
        downloadUnlocked: false,
        revisionHistory: nextRevisionHistory,
        status: nextStatus,
        ...(publishedPreviewPath
          ? {
              watermarkedProofStoragePath: publishedPreviewPath,
              watermarkedProofUrl: '',
              proofUrl: '',
            }
          : {}),
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
        ...(shouldSetReview
          ? {
              proofReadyAt: now,
              clientNotification: {
                type: 'order_delivered',
                title: `Proof ready for review: ${order.orderNumber}`,
                message: 'Your private delivery is ready. Review the available preview, accept the final files, or request a revision.',
                createdAt: now,
              },
            }
          : {}),
        ...(emailStage && clientEmailJsActive
          ? {
              statusEmailHandledBy: 'admin_panel',
              lastStatusEmailStage: emailStage,
            }
          : {}),
      },
      briefDataDeleteKeys: ['finalFilesUrl', 'proofUrl'],
    });

    await createNotification(
      'status_change',
      shouldSetReview
        ? `Delivered for Review: ${order.orderNumber}`
        : `Private files uploaded: ${order.orderNumber}`,
      `${newDeliverables.length} private final file(s) registered for the client order.`,
      orderId,
      order.orderNumber,
      `private-delivery-${now}`
    );

    if (shouldSetReview) {
      await triggerOrderStatusEmailIfNeeded(
        { ...order, deliverables: mergedDeliverables },
        order.status,
        nextStatus
      ).catch(() => {});
    }
    await refreshSupabaseOrders();
    return { statusChangedToReview: shouldSetReview && order.status !== 'Delivered' };
  };

  const resubmitRevision = async (orderId: string, resolutionNotes?: string) => {
    const order = getOrderOrThrow(orderId);
    const check = validateRevisionResubmit(order);
    if (check.valid === false) throw new Error(check.error);
    if (!isPaymentCleared(order.paymentStatus)) {
      throw new Error('Payment must remain verified or waived before resubmitting a delivery.');
    }

    const { data: finalRows, error: filesError } = await requireSupabase()
      .from('deliverables')
      .select('id')
      .eq('brief_id', orderId)
      .eq('is_preview', false)
      .limit(1);
    if (filesError) throw filesError;
    if (!finalRows?.length) {
      throw new Error('Upload at least one private final file before resubmitting this revision.');
    }

    // Reopen the existing private final files for review using the canonical
    // database status workflow. No public or long-lived URL is generated.
    await adminSetBriefStatus(orderId, 'Delivered', resolutionNotes?.trim());
    const now = new Date().toISOString();
    const updatedRevisions = resolveOpenRevisions(
      order.revisionHistory,
      'Studio Admin',
      resolutionNotes
    );
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: 'Revision Completed / Resubmit',
      details: `Studio Admin resubmitted private deliverables for client review.${resolutionNotes ? ` Notes: ${resolutionNotes}` : ''}`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const resubmitEmailStage = shouldSendStatusEmail(order.status, 'Delivered');
    const clientEmailJsActive = isClientEmailJsConfigured();

    await updateSupabaseBrief(orderId, {
      briefDataPatch: {
        status: 'Delivered',
        proofReadyAt: now,
        downloadUnlocked: false,
        clientNotification: {
          type: 'order_delivered',
          title: `Revised files ready: ${order.orderNumber}`,
          message: 'Your revised private files are ready for review. Accept the final delivery or request another revision.',
          createdAt: now,
        },
        revisionHistory: updatedRevisions,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
        ...(resubmitEmailStage && clientEmailJsActive
          ? {
              statusEmailHandledBy: 'admin_panel',
              lastStatusEmailStage: resubmitEmailStage,
            }
          : {}),
      },
    });

    await createNotification(
      'status_change',
      `Revision completed for ${order.orderNumber}`,
      'Revised private deliverables resubmitted and ready for client review.',
      orderId,
      order.orderNumber,
      `rev_resubmit_${now}`
    );
    await triggerOrderStatusEmailIfNeeded(order, order.status, 'Delivered').catch(() => {});
    await refreshSupabaseOrders();
  };

  const clientAcceptDelivery = async (orderId: string, clientFeedback?: string) => {
    const order = getOrderOrThrow(orderId);
    if (order.status === 'Completed' || order.acceptedAt) {
      throw new Error('This brief has already been accepted and completed.');
    }
    if (!isPaymentCleared(order.paymentStatus)) {
      throw new Error('Payment must be Paid or Waived before marking client delivery accepted.');
    }

    const cleanFeedback = (clientFeedback || '').trim().slice(0, 1000);
    const apiOutcome = await callPrivilegedOrderApi(
      `/api/briefs/${encodeURIComponent(orderId)}/accept`,
      { feedback: cleanFeedback }
    );
    if (apiOutcome.handled) {
      await refreshSupabaseOrders();
      return;
    }

    const now = new Date().toISOString();
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      eventKey: `delivery_accepted_${orderId}_${now}`,
      action: 'Delivery Accepted by Client',
      details: cleanFeedback
        ? `Client accepted final artwork deliverables: "${cleanFeedback}". Final unwatermarked downloads unlocked.`
        : 'Client accepted final artwork deliverables. Final unwatermarked downloads unlocked.',
      actorRole: 'client',
      actorEmail: order.clientEmail || undefined,
      timestamp: now,
    });

    await updateSupabaseBrief(orderId, {
      columns: {
        status: 'Completed',
        accepted_at: now,
      },
      briefDataPatch: {
        status: 'Completed',
        acceptedAt: now,
        downloadUnlocked: true,
        ...(cleanFeedback ? { clientAcceptanceNotes: cleanFeedback } : {}),
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'client_action',
      },
      briefDataDeleteKeys: cleanFeedback ? [] : ['clientAcceptanceNotes'],
    });

    await createNotification(
      'order_completed',
      `Delivery Accepted: ${order.orderNumber}`,
      `${order.clientName} accepted final deliverables for "${order.designName}". Order completed & print-ready downloads unlocked!`,
      orderId,
      order.orderNumber,
      `accepted_${now}`
    );
  };

  const clientRequestRevision = async (orderId: string, feedback: string) => {
    const order = getOrderOrThrow(orderId);
    const check = validateRevisionRequestInput({
      feedback,
      numberOfRevisions: order.numberOfRevisions,
      revisionHistory: order.revisionHistory,
      orderStatus: order.status,
    });
    if (check.valid === false) {
      throw new Error(check.error);
    }

    const apiOutcome = await callPrivilegedOrderApi(
      `/api/briefs/${encodeURIComponent(orderId)}/request-revision`,
      { feedback: check.feedback }
    );
    if (apiOutcome.handled) {
      await refreshSupabaseOrders();
      return;
    }

    const now = new Date().toISOString();
    const roundNumber = (order.revisionHistory?.length || 0) + 1;
    const newEntry: RevisionHistoryEntry = {
      id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      round: roundNumber,
      feedback: check.feedback,
      requestedAt: now,
      requestedBy: order.clientEmail || 'Client',
      status: 'open',
    };

    const nextRevisionHistory = [...(order.revisionHistory || []), newEntry];
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      eventKey: `revision_requested_${orderId}_r${roundNumber}`,
      action: `Revision Round #${roundNumber} Requested`,
      details: `Client requested artwork changes: "${check.feedback.slice(0, 200)}"`,
      actorRole: 'client',
      actorEmail: order.clientEmail || undefined,
      timestamp: now,
    });

    await updateSupabaseBrief(orderId, {
      columns: {
        status: 'In Revision',
        revision_note: check.feedback,
        revisions_used: nextRevisionHistory.length,
      },
      briefDataPatch: {
        status: 'In Revision',
        revisionNotes: check.feedback,
        revisionRequestedAt: now,
        revisionHistory: nextRevisionHistory,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'client_action',
      },
    });

    await createNotification(
      'revision_requested',
      `Revision Requested: ${order.orderNumber}`,
      `${order.clientName} requested round #${roundNumber}: "${check.feedback.slice(0, 80)}"`,
      orderId,
      order.orderNumber,
      `rev_req_${now}`
    );
  };

  const removeDeliverable = async (orderId: string, deliverableId: string) => {
    const order = getOrderOrThrow(orderId);
    const target = (order.deliverables || []).find((d) => d.id === deliverableId);
    if (!target) return;

    const now = new Date().toISOString();
    const updated = (order.deliverables || []).filter((d) => d.id !== deliverableId);
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: 'Deliverable Removed',
      details: `Removed deliverable ${target.name} (v${target.version}).`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    if (target.storagePath) {
      const { error: deleteError } = await requireSupabase()
        .from('deliverables')
        .delete()
        .eq('brief_id', orderId)
        .eq('storage_path', target.storagePath);
      if (deleteError) throw deleteError;
      if (isValidOrderStoragePath(target.storagePath)) {
        await removePrivateFile(STORAGE_BUCKET_DELIVERABLES, target.storagePath);
      }
    }

    await updateSupabaseBrief(orderId, {
      briefDataPatch: {
        deliverableSummaries: buildDeliverableSummaries(updated),
        deliverables: updated,
        downloadUnlocked: false,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      },
    });
    await refreshSupabaseOrders();
  };

  const updateOrderNotes = async (
    orderId: string,
    briefInstructions?: string,
    internalAdminNotes?: string
  ) => {
    getOrderOrThrow(orderId);
    const now = new Date().toISOString();

    const columns: TablesUpdate<'briefs'> = {};
    const briefDataPatch: Record<string, unknown> = {
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
    };

    if (briefInstructions !== undefined) {
      const cleanInstructions = briefInstructions.trim().slice(0, 4000);
      briefDataPatch.briefInstructions = cleanInstructions;
      briefDataPatch.description = cleanInstructions;
      briefDataPatch.instructions = cleanInstructions;
    }

    if (internalAdminNotes !== undefined) {
      columns.admin_notes = internalAdminNotes;
    }

    await updateSupabaseBrief(orderId, {
      columns,
      briefDataPatch,
    });
  };

  const updateOrderSpecs = async (
    orderId: string,
    specs: {
      numberOfItems?: string | number | null;
      artworkComplexity?: string | null;
      turnaroundUrgency?: string;
      numberOfRevisions?: string | number | null;
      quoteAmount?: string | number | null;
      paymentLink?: string;
      designName?: string;
      briefInstructions?: string;
    }
  ) => {
    const order = getOrderOrThrow(orderId);
    if (order.status === 'Completed') {
      throw new Error('Completed orders cannot be modified.');
    }

    const check = validateBriefSpecsInput({
      numberOfItems: specs.numberOfItems,
      artworkComplexity: specs.artworkComplexity,
      orderStatus: order.status,
    });
    if (check.valid === false) {
      throw new Error(check.error);
    }

    const dtCheck =
      specs.turnaroundUrgency !== undefined
        ? validateDeliveryTime(specs.turnaroundUrgency, false)
        : ({ valid: true, value: order.turnaroundUrgency || '' } as const);
    if (dtCheck.valid === false) {
      throw new Error(dtCheck.error);
    }

    const revCheck = validateNumberOfRevisions(specs.numberOfRevisions);
    if (revCheck.valid === false) {
      throw new Error(revCheck.error);
    }

    const deliveryChanged =
      specs.turnaroundUrgency !== undefined && dtCheck.value !== (order.turnaroundUrgency || '');
    const revisionsChanged =
      specs.numberOfRevisions !== undefined &&
      (revCheck.value ?? undefined) !== order.numberOfRevisions;

    if (deliveryChanged || revisionsChanged) {
      const lockCheck = canEditDeliveryAndRevisions(order);
      if (lockCheck.allowed === false) {
        throw new Error(lockCheck.reason);
      }
    }

    if (specs.quoteAmount !== undefined) {
      const amountCheck = validateQuoteAmount(specs.quoteAmount);
      if (amountCheck.valid === false) {
        throw new Error(amountCheck.error);
      }
    }

    if (specs.paymentLink !== undefined && specs.paymentLink.trim() && !isValidHttpsUrl(specs.paymentLink)) {
      throw new Error('Custom Payment Link must be a valid verified HTTPS URL.');
    }

    if (specs.designName !== undefined && !specs.designName.trim()) {
      throw new Error('Brief Title is required.');
    }

    if (specs.briefInstructions !== undefined && !specs.briefInstructions.trim()) {
      throw new Error('Brief Description is required.');
    }

    const now = new Date().toISOString();
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: 'Specifications Updated',
      details: `Updated brief specs and details for ${(specs.designName ?? order.designName).trim()}.`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const columns: TablesUpdate<'briefs'> = {};
    const briefDataPatch: Record<string, unknown> = {
      activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
    };
    const briefDataDeleteKeys: string[] = [];

    if (check.numberOfItems !== null) {
      briefDataPatch.numberOfItems = check.numberOfItems;
      briefDataPatch.itemCount = check.numberOfItems;
    } else {
      briefDataDeleteKeys.push('numberOfItems', 'itemCount');
    }

    if (check.artworkComplexity !== null) {
      briefDataPatch.artworkComplexity = check.artworkComplexity;
      briefDataPatch.complexityLevel = check.artworkComplexity;
    } else {
      briefDataDeleteKeys.push('artworkComplexity', 'complexityLevel');
    }

    if (specs.turnaroundUrgency !== undefined) {
      columns.delivery_time = dtCheck.value || null;
      briefDataPatch.turnaroundUrgency = dtCheck.value;
      briefDataPatch.deliveryTime = dtCheck.value;
    }
    if (specs.numberOfRevisions !== undefined) {
      columns.number_of_revisions = revCheck.value;
      if (revCheck.value !== null) {
        briefDataPatch.numberOfRevisions = revCheck.value;
      } else {
        briefDataDeleteKeys.push('numberOfRevisions');
      }
    }
    if ((deliveryChanged || revisionsChanged) && order.paymentStatus === 'Paid') {
      briefDataPatch.deliveryRevisionsUnlocked = false;
    }
    if (specs.quoteAmount !== undefined) {
      const amountCheck = validateQuoteAmount(specs.quoteAmount);
      if (amountCheck.valid) {
        columns.quote_amount = amountCheck.value;
        briefDataPatch.quoteAmount = amountCheck.value;
        briefDataPatch.amount = amountCheck.value;
      }
    }
    if (specs.paymentLink !== undefined) {
      const cleanLink = specs.paymentLink.trim();
      columns.payment_link = cleanLink || null;
      briefDataPatch.paymentLink = cleanLink;
      briefDataPatch.paymentUrl = cleanLink;
      if (cleanLink && order.paymentStatus === 'Unquoted') {
        columns.payment_status = 'pending';
        briefDataPatch.paymentStatus = 'Pending Payment';
      }
    }
    if (specs.designName !== undefined) {
      const cleanDesignName = specs.designName.trim().slice(0, 128);
      briefDataPatch.designName = cleanDesignName;
      briefDataPatch.artworkTitle = cleanDesignName;
      briefDataPatch.title = cleanDesignName;
      briefDataPatch.projectTitle = cleanDesignName;
    }
    if (specs.briefInstructions !== undefined) {
      const cleanDesc = specs.briefInstructions.trim().slice(0, 4000);
      briefDataPatch.briefInstructions = cleanDesc;
      briefDataPatch.description = cleanDesc;
      briefDataPatch.instructions = cleanDesc;
    }

    await updateSupabaseBrief(orderId, {
      columns,
      briefDataPatch,
      briefDataDeleteKeys,
    });
  };

  const createOrder = async (orderData: Partial<Order>): Promise<string> => {
    const client = requireSupabase();
    const orderId = crypto.randomUUID();
    const now = new Date().toISOString();

    const { orderNumber, documentData, briefInsert } = buildNewBriefSupabasePayload({
      orderId,
      orderData,
      existingOrders: orders,
      fallbackClientId: user?.uid || '',
      now,
    });

    if (!briefInsert.client_id) {
      throw new Error('Authenticated admin session required to record a new brief.');
    }

    const { error } = await client.from('briefs').insert({
      ...briefInsert,
      brief_data: briefInsert.brief_data as NonNullable<Json>,
    });

    if (error) {
      throw new Error(error.message);
    }

    await refreshSupabaseOrders();

    createNotification(
      'new_brief',
      `New brief submitted: ${orderNumber}`,
      `${String(documentData.clientName)} submitted "${String(documentData.designName)}".`,
      orderId,
      orderNumber,
      'brief_submitted'
    ).catch((notifErr) => {
      console.warn('Admin notification write failed after brief creation:', notifErr);
    });

    return orderId;
  };

  const recordEmailDispatchStatus = async (
    orderId: string,
    result: { emailSent: boolean; emailSentAt?: string; emailDeliveryError?: string }
  ) => {
    const now = new Date().toISOString();
    const briefDataPatch: Record<string, unknown> = {
      emailSent: result.emailSent,
      updatedAt: now,
    };
    const briefDataDeleteKeys: string[] = [];

    if (result.emailSent) {
      briefDataPatch.emailSentAt = result.emailSentAt || now;
      briefDataDeleteKeys.push('emailDeliveryError');
    } else if (result.emailDeliveryError) {
      briefDataPatch.emailDeliveryError = result.emailDeliveryError.slice(0, 500);
    }

    await updateSupabaseBrief(orderId, {
      briefDataPatch,
      briefDataDeleteKeys,
      skipRefresh: true,
    }).catch((err) => {
      console.warn('Could not persist email dispatch status:', err);
    });
  };

  const deleteOrder = async (orderId: string) => {
    const { error } = await requireSupabase().from('briefs').delete().eq('id', orderId);
    if (error) {
      throw new Error(error.message);
    }
    if (selectedOrderId === orderId) {
      setSelectedOrderId(null);
    }
    await refreshSupabaseOrders();
  };

  return (
    <OrderContext.Provider
      value={{
        orders,
        loading,
        syncError,
        selectedOrder,
        setSelectedOrder,
        markBriefReviewed,
        sendPaymentRequest,
        updateDeliveryAndRevisions,
        setDeliveryRevisionsUnlocked,
        verifyPaymentManually,
        updatePaymentStatus,
        updateOrderStatus,
        uploadDeliverables,
        replaceDeliverable,
        replaceWatermarkedProof,
        saveDeliverablesAndProof,
        resubmitRevision,
        clientAcceptDelivery,
        clientRequestRevision,
        removeDeliverable,
        updateOrderNotes,
        updateOrderSpecs,
        createOrder,
        recordEmailDispatchStatus,
        deleteOrder,
        resolveOrderCollection,
      }}
    >
      {children}
    </OrderContext.Provider>
  );
};

export const useOrders = () => {
  const context = useContext(OrderContext);
  if (!context) {
    throw new Error('useOrders must be used within an OrderProvider');
  }
  return context;
};
