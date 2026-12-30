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
  canDeleteBriefOrder,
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
import {
  adminDeleteBriefCompletely,
  adminListBriefs,
  adminPublishDeliveryWithStageRecovery,
  adminReviewBrief,
  adminSendPaymentRequest,
  adminSetBriefStatus,
  adminVerifyPayment,
} from '../lib/supabaseWorkflow';
import {
  buildDeliverableSummaries,
  sanitizeActivityHistoryForClient,
  selectLastDeliveredFiles,
} from '../lib/syncMappers';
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

async function getSupabaseAccessToken(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  return data.session?.access_token ?? null;
}

async function cleanupSupersededFinalDeliverables(params: {
  orderId: string;
  keepDeliverable: DeliverableFile | undefined;
  protectedStoragePaths?: Array<string | undefined>;
}): Promise<void> {
  const { orderId, keepDeliverable, protectedStoragePaths = [] } = params;
  if (!keepDeliverable) return;

  const client = requireSupabase();
  const { data: rows, error: listError } = await client
    .from('deliverables')
    .select('id, storage_path, is_preview')
    .eq('brief_id', orderId);
  if (listError) throw listError;

  const allRows = rows ?? [];
  const supersededRows = allRows.filter(
    (row) => !row.is_preview && row.id !== keepDeliverable.id
  );
  if (supersededRows.length === 0) {
    return;
  }

  const protectedSet = new Set<string>(
    [
      keepDeliverable.storagePath,
      ...protectedStoragePaths,
      ...allRows.filter((row) => row.is_preview).map((row) => row.storage_path),
    ]
      .filter((p): p is string => typeof p === 'string' && Boolean(p.trim()))
      .map((p) => p.trim())
  );

  const supersededIds = supersededRows.map((row) => row.id);
  const { error: deleteError } = await client
    .from('deliverables')
    .delete()
    .eq('brief_id', orderId)
    .in('id', supersededIds);
  if (deleteError) throw deleteError;

  const pathsToRemove = Array.from(
    new Set(
      supersededRows
        .map((row) => (typeof row.storage_path === 'string' ? row.storage_path.trim() : ''))
        .filter((p) => Boolean(p) && !protectedSet.has(p) && isValidOrderStoragePath(p))
    )
  );

  await Promise.all(
    pathsToRemove.map((storagePath) =>
      removePrivateFile(STORAGE_BUCKET_DELIVERABLES, storagePath).catch((err) => {
        console.warn('Could not delete superseded deliverable object from storage:', err);
      })
    )
  );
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
  const adminCreatedBriefIdsRef = useRef<Set<string>>(new Set());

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
              if (
                adminCreatedBriefIdsRef.current.has(ord.id) ||
                ord.clientUid === user?.uid
              ) {
                return;
              }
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
      adminCreatedBriefIdsRef.current.clear();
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
    // Never store internal admin notes or payment references in client-readable brief_data.
    for (const sensitiveKey of [
      'internalAdminNotes',
      'admin_notes',
      'paymentReference',
      'payment_reference',
    ]) {
      delete baseBriefData[sensitiveKey];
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
    const cleanNotes = noteCheck.value;

    // One database transaction updates status, client-visible review notes,
    // and the audit event. No direct browser UPDATE on public.briefs.
    await adminReviewBrief(orderId, cleanNotes || null);
    await refreshSupabaseOrders();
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
    if (check.valid === false) throw new Error(check.error);

    const dtCheck =
      params.deliveryTime !== undefined
        ? validateDeliveryTime(params.deliveryTime, false)
        : ({ valid: true, value: order.turnaroundUrgency || '' } as const);
    if (dtCheck.valid === false) throw new Error(dtCheck.error);

    const revCheck =
      params.numberOfRevisions !== undefined
        ? validateNumberOfRevisions(params.numberOfRevisions)
        : ({ valid: true, value: order.numberOfRevisions ?? null } as const);
    if (revCheck.valid === false) throw new Error(revCheck.error);

    const deliveryChanged =
      params.deliveryTime !== undefined && dtCheck.value !== (order.turnaroundUrgency || '');
    const revisionsChanged =
      params.numberOfRevisions !== undefined &&
      (revCheck.value ?? undefined) !== order.numberOfRevisions;
    if (deliveryChanged || revisionsChanged) {
      const lockCheck = canEditDeliveryAndRevisions(order);
      if (lockCheck.allowed === false) throw new Error(lockCheck.reason);
    }

    const noteCheck = validateReviewNote(params.reviewNotes);
    if (noteCheck.valid === false) throw new Error(noteCheck.error);

    const amount = Number(params.amount);
    const currency = params.currency.toUpperCase() as CurrencyCode;
    const paymentLink = params.paymentLink.trim();
    const paymentInstructions = (params.paymentInstructions || '').trim();
    const quoteBreakdown = (params.quoteBreakdown || '').trim();
    const reviewNotes = noteCheck.value;

    await adminSendPaymentRequest({
      briefId: orderId,
      amount,
      currency,
      paymentLink: paymentLink || null,
      paymentInstructions: paymentInstructions || null,
      quoteBreakdown: quoteBreakdown || null,
      reviewNotes: reviewNotes || null,
      deliveryTime: dtCheck.value || null,
      numberOfRevisions: revCheck.value,
    });

    await refreshSupabaseOrders();
    await triggerOrderStatusEmailIfNeeded(order, order.status, 'Payment Pending').catch(() => {});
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

    // Use the authenticated, atomic Supabase RPC directly. The old same-origin
    // /api route is not deployed as a Pages Function and caused HTTP 405 responses.
    await adminVerifyPayment(orderId, cleanRef || null);
    await refreshSupabaseOrders();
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
    if (
      isPaymentCleared(order.paymentStatus) &&
      (canonicalStatus === 'unpaid' || canonicalStatus === 'pending')
    ) {
      throw new Error('Verified or waived payments cannot be downgraded back to unpaid/pending.');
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

    const shouldStartProduction =
      paymentStatus === 'Waived' &&
      (order.status === 'Under Review' || order.status === 'Payment Pending');

    await updateSupabaseBrief(orderId, {
      columns: { payment_status: canonicalStatus },
      briefDataPatch: {
        paymentStatus,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      },
      skipRefresh: shouldStartProduction,
    });

    if (shouldStartProduction) {
      await adminSetBriefStatus(orderId, 'Order In Progress');
      await refreshSupabaseOrders();
    }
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

    let effectiveStatus: OrderStatus = order.status;
    if (effectiveStatus === 'Under Review' || effectiveStatus === 'Payment Pending') {
      await adminSetBriefStatus(orderId, 'Order In Progress');
      effectiveStatus = 'In Progress';
    }

    const shouldResubmit = Boolean(options.resubmitRevision) && order.status === 'In Revision';
    const publishForReview =
      options.markAsDelivered !== false &&
      (effectiveStatus === 'In Progress' || effectiveStatus === 'Delivered' || shouldResubmit);
    const uploadedDeliverables: DeliverableFile[] = [];
    const uploadedStoragePaths: string[] = [];

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const uploaded = await uploadOrderStorageObject(
          orderId,
          'deliverables',
          file,
          (pct) => onProgress?.(i, pct),
          STORAGE_BUCKET_DELIVERABLES
        );
        uploadedStoragePaths.push(uploaded.storagePath);

        const publishedResult = await adminPublishDeliveryWithStageRecovery(
          {
            briefId: orderId,
            name: file.name,
            storagePath: uploaded.storagePath,
            contentType: file.type || 'application/octet-stream',
            sizeBytes: uploaded.sizeBytes,
            isPreview: false,
            notes: (options.notes || '').trim(),
            idempotencyKey: `admin-upload:${orderId}:${uploaded.storagePath}`,
            publishForReview,
          },
          { status: effectiveStatus, paymentStatus: order.paymentStatus }
        );
        if (publishedResult.transitionedToInProgress) {
          effectiveStatus = 'In Progress';
        }
        const published = publishedResult.data as {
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
    } catch (err) {
      await Promise.all(
        uploadedStoragePaths.map((storagePath) =>
          removePrivateFile(STORAGE_BUCKET_DELIVERABLES, storagePath).catch(() => {})
        )
      );
      throw err;
    }

    const now = new Date().toISOString();
    const mergedDeliverables = appendDeliverablesUnique(order.deliverables, uploadedDeliverables);
    const latestDeliverables = selectLastDeliveredFiles<DeliverableFile>(mergedDeliverables);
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
        deliverableSummaries: buildDeliverableSummaries(latestDeliverables),
        deliverables: latestDeliverables,
        finalPrintReadyUrls: [],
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

    await cleanupSupersededFinalDeliverables({
      orderId,
      keepDeliverable: latestDeliverables[0],
      protectedStoragePaths: [order.watermarkedProofStoragePath],
    });

    if (publishForReview) {
      await triggerOrderStatusEmailIfNeeded(
        { ...order, deliverables: latestDeliverables },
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
    let published: {
      id: string;
      name: string;
      storage_path: string;
      content_type: string;
      size_bytes: number;
      version: number;
      created_at: string;
      notes: string | null;
    };
    try {
      const result = await adminPublishDeliveryWithStageRecovery(
        {
          briefId: orderId,
          name: file.name,
          storagePath: uploaded.storagePath,
          contentType: file.type || 'application/octet-stream',
          sizeBytes: uploaded.sizeBytes,
          isPreview: false,
          notes: 'Replacement deliverable',
          idempotencyKey: `admin-replace:${orderId}:${uploaded.storagePath}`,
          publishForReview,
        },
        { status: order.status, paymentStatus: order.paymentStatus }
      );
      published = result.data as typeof published;
    } catch (err) {
      await removePrivateFile(STORAGE_BUCKET_DELIVERABLES, uploaded.storagePath).catch(() => {});
      throw err;
    }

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
    const nextDeliverables = selectLastDeliveredFiles<DeliverableFile>([
      ...(order.deliverables || []).filter((d) => d.id !== deliverableId),
      replacement,
    ]);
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
        finalPrintReadyUrls: [],
        downloadUnlocked: false,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      },
    });

    await cleanupSupersededFinalDeliverables({
      orderId,
      keepDeliverable: nextDeliverables[0],
      protectedStoragePaths: [order.watermarkedProofStoragePath],
    });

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
    let published: { id: string; storage_path: string; created_at: string };
    try {
      const result = await adminPublishDeliveryWithStageRecovery(
        {
          briefId: orderId,
          name: file.name,
          storagePath: uploaded.storagePath,
          contentType: file.type || 'image/png',
          sizeBytes: uploaded.sizeBytes,
          isPreview: true,
          notes: 'Watermarked proof preview',
          idempotencyKey: `admin-preview:${orderId}:${uploaded.storagePath}`,
          publishForReview: true,
        },
        { status: order.status, paymentStatus: order.paymentStatus }
      );
      published = result.data as typeof published;
    } catch (err) {
      await removePrivateFile(STORAGE_BUCKET_DELIVERABLES, uploaded.storagePath).catch(() => {});
      throw err;
    }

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
    if (order.status === 'Completed') {
      throw new Error('Order is completed and locked.');
    }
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

    let currentWorkflowStatus: OrderStatus = order.status;
    const newDeliverables: DeliverableFile[] = [];
    for (const [, item] of finalItems.entries()) {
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

      const publishedResult = await adminPublishDeliveryWithStageRecovery(
        {
          briefId: orderId,
          name: item.name,
          storagePath: item.storagePath!,
          contentType,
          sizeBytes,
          isPreview: false,
          notes: (item.notes || cleanDeliveryMessage || '').trim(),
          idempotencyKey: `admin-delivery:${orderId}:${item.storagePath}`,
          publishForReview: false,
        },
        { status: currentWorkflowStatus, paymentStatus: order.paymentStatus }
      );
      if (publishedResult.transitionedToInProgress) {
        currentWorkflowStatus = 'In Progress';
      }
      const published = publishedResult.data as {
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
      const previewResult = await adminPublishDeliveryWithStageRecovery(
        {
          briefId: orderId,
          name: 'Watermarked proof preview',
          storagePath: previewPath,
          contentType: params.watermarkedProofContentType || 'image/png',
          sizeBytes: Number(params.watermarkedProofSizeBytes || 0),
          isPreview: true,
          notes: cleanDeliveryMessage || 'Watermarked proof preview',
          idempotencyKey: `admin-preview:${orderId}:${previewPath}`,
          publishForReview: false,
        },
        { status: currentWorkflowStatus, paymentStatus: order.paymentStatus }
      );
      if (previewResult.transitionedToInProgress) {
        currentWorkflowStatus = 'In Progress';
      }
      const preview = previewResult.data as { storage_path: string };
      publishedPreviewPath = preview.storage_path;
    }

    if (shouldSetReview) {
      await adminSetBriefStatus(orderId, 'Delivered', cleanDeliveryMessage || undefined);
    }

    const now = new Date().toISOString();
    const nextStatus: OrderStatus = shouldSetReview ? 'Delivered' : order.status;
    const mergedDeliverables = appendDeliverablesUnique(order.deliverables || [], newDeliverables);
    const latestDeliverables = selectLastDeliveredFiles<DeliverableFile>(mergedDeliverables);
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
        deliverableSummaries: buildDeliverableSummaries(latestDeliverables),
        deliverables: latestDeliverables,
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

    if (latestDeliverables.length > 0) {
      await cleanupSupersededFinalDeliverables({
        orderId,
        keepDeliverable: latestDeliverables[0],
        protectedStoragePaths: [
          publishedPreviewPath || order.watermarkedProofStoragePath,
        ],
      });
    }

    if (shouldSetReview) {
      await triggerOrderStatusEmailIfNeeded(
        { ...order, deliverables: latestDeliverables },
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
    const latestDeliverables = selectLastDeliveredFiles<DeliverableFile>(order.deliverables);

    await updateSupabaseBrief(orderId, {
      briefDataPatch: {
        status: 'Delivered',
        proofReadyAt: now,
        deliverableSummaries: buildDeliverableSummaries(latestDeliverables),
        deliverables: latestDeliverables,
        finalPrintReadyUrls: [],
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

    if (latestDeliverables.length > 0) {
      await cleanupSupersededFinalDeliverables({
        orderId,
        keepDeliverable: latestDeliverables[0],
        protectedStoragePaths: [order.watermarkedProofStoragePath],
      });
    }

    await triggerOrderStatusEmailIfNeeded(
      { ...order, deliverables: latestDeliverables },
      order.status,
      'Delivered'
    ).catch(() => {});
    await refreshSupabaseOrders();
  };

  // Client actions are intentionally not impersonated from the Admin Panel.
  // The authenticated client performs these through the owner-scoped Supabase RPCs
  // in the Client Portal, which records accepted_by = auth.uid().
  const clientAcceptDelivery = async (_orderId: string, _clientFeedback?: string): Promise<void> => {
    throw new Error('Delivery acceptance must be completed by the client from the Client Portal.');
  };

  const clientRequestRevision = async (_orderId: string, _feedback: string): Promise<void> => {
    throw new Error('Revision requests must be submitted by the client from the Client Portal.');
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

    if (target.storagePath && isValidOrderStoragePath(target.storagePath)) {
      await removePrivateFile(STORAGE_BUCKET_DELIVERABLES, target.storagePath).catch((err) => {
        console.warn('Could not delete removed deliverable object from storage:', err);
      });
    }
    await refreshSupabaseOrders();
  };

  const updateOrderNotes = async (
    orderId: string,
    briefInstructions?: string,
    internalAdminNotes?: string
  ) => {
    getOrderOrThrow(orderId);

    // Internal notes belong in the admin-only table, never in client-readable briefs.
    if (internalAdminNotes !== undefined) {
      const { error } = await requireSupabase().rpc('admin_update_private_brief_notes', {
        p_brief_id: orderId,
        p_notes: internalAdminNotes,
      });
      if (error) throw error;
    }

    if (briefInstructions !== undefined) {
      const now = new Date().toISOString();
      const cleanInstructions = briefInstructions.trim().slice(0, 4000);
      await updateSupabaseBrief(orderId, {
        briefDataPatch: {
          briefInstructions: cleanInstructions,
          description: cleanInstructions,
          instructions: cleanInstructions,
          updatedAt: now,
          lastSyncedBy: 'admin_panel',
        },
      });
    } else if (internalAdminNotes !== undefined) {
      await refreshSupabaseOrders();
    }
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

    let resolvedClientUid =
      typeof orderData.clientUid === 'string' ? orderData.clientUid.trim() : '';
    const normalizedClientEmail =
      typeof orderData.clientEmail === 'string'
        ? orderData.clientEmail.trim().toLowerCase()
        : '';

    if (!resolvedClientUid && normalizedClientEmail) {
      try {
        const { data: matchedProfile } = await client
          .from('profiles')
          .select('id')
          .ilike('email', normalizedClientEmail)
          .order('created_at', { ascending: true })
          .limit(1)
          .maybeSingle();
        if (matchedProfile?.id) {
          resolvedClientUid = matchedProfile.id;
        }
      } catch {
        // Non-blocking lookup: fall back cleanly if profile lookup is unavailable
      }
    }

    const effectiveOrderData = resolvedClientUid
      ? { ...orderData, clientUid: resolvedClientUid }
      : orderData;

    const { orderNumber, documentData, briefInsert } = buildNewBriefSupabasePayload({
      orderId,
      orderData: effectiveOrderData,
      existingOrders: orders,
      fallbackClientId: user?.uid || '',
      now,
    });

    if (!briefInsert.client_id) {
      throw new Error('Authenticated admin session required to record a new brief.');
    }

    adminCreatedBriefIdsRef.current.add(orderId);
    const { error } = await client.from('briefs').insert({
      ...briefInsert,
      brief_data: briefInsert.brief_data as NonNullable<Json>,
    });

    if (error) {
      adminCreatedBriefIdsRef.current.delete(orderId);
      throw new Error(error.message);
    }

    await refreshSupabaseOrders();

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
    const order = getOrderOrThrow(orderId);
    const eligibility = canDeleteBriefOrder(order);
    if (eligibility.allowed === false) {
      throw new Error(eligibility.reason);
    }

    // Run the existing RLS-protected cleanup directly through Supabase.
    // The legacy same-origin /api route is not deployed as a Pages Function.
    await adminDeleteBriefCompletely(orderId);

    setOrders((prev) => prev.filter((item) => item.id !== orderId));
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
