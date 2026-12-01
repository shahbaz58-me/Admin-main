import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  onSnapshot,
  doc,
  updateDoc,
  deleteDoc,
  setDoc,
  deleteField,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  uploadOrderFile,
  deleteOrderStorageFile,
} from '../lib/firebase';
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
  inferDeliverableFileNameFromUrl,
  inferDeliverableFileType,
  isPaymentCleared,
  isValidHttpsUrl,
  isValidOrderStoragePath,
  normalizeCurrency,
  normalizeOrderStatus,
  resolveOpenRevisions,
  validateBriefSpecsInput,
  validateDeliverableUpload,
  validateDeliverablesAndProofInput,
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
import { buildNewBriefFirestorePayload, mapFirestoreDocToOrder } from '../lib/orderMapper';
import {
  isSupabaseOrdersEnabled,
  mapSupabaseBriefRowsToOrders,
  subscribeSupabaseOrderList,
} from '../lib/supabaseOrderList';
import { adminListBriefs, adminSetBriefStatus, adminSendPaymentRequest } from '../lib/supabaseWorkflow';
import { parseApiResponse } from '../lib/apiHelper';
import { buildDeliverableSummaries, sanitizeActivityHistoryForClient } from '../../functions/src/syncMappers';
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

async function callPrivilegedOrderApi(
  endpoint: string,
  body: Record<string, unknown>
): Promise<ApiCallOutcome> {
  const idToken = await auth.currentUser?.getIdToken().catch(() => null);
  if (!idToken) {
    return { handled: false, reason: 'network' };
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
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

    setLoading(true);
    setSyncError(null);

    if (isSupabaseOrdersEnabled()) {
      const unsubscribeSupabase = subscribeSupabaseOrderList({
        onOrders: (mappedOrders, nextCollectionMap) => {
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
        docCollectionMapRef.current.clear();
        unsubscribeSupabase();
      };
    }

    const briefsPath = 'briefs';
    const briefsRef = collection(db, briefsPath);
    const legacyOrdersRef = collection(db, 'orders');

    let briefsMap = new Map<string, Order>();
    let legacyOrdersMap = new Map<string, Order>();

    const updateCombinedOrders = () => {
      const mergedMap = new Map<string, Order>();
      const nextCollectionMap = new Map<string, 'orders' | 'briefs'>();

      // Legacy /orders loaded first for backward compatibility
      legacyOrdersMap.forEach((ord, id) => {
        mergedMap.set(id, ord);
        nextCollectionMap.set(id, 'orders');
      });
      // Canonical shared /briefs collection takes priority, while preserving private admin-only fields stored on /orders
      briefsMap.forEach((brf, id) => {
        const privateAdminOrder = legacyOrdersMap.get(id);
        const mergedBrief: Order = privateAdminOrder
          ? {
              ...brf,
              internalAdminNotes: privateAdminOrder.internalAdminNotes || brf.internalAdminNotes,
              paymentVerifiedBy: privateAdminOrder.paymentVerifiedBy || brf.paymentVerifiedBy,
              paymentReference: privateAdminOrder.paymentReference || brf.paymentReference,
              watermarkedProofStoragePath:
                privateAdminOrder.watermarkedProofStoragePath || brf.watermarkedProofStoragePath,
              deliverables:
                brf.deliverables && brf.deliverables.length > 0
                  ? brf.deliverables
                  : privateAdminOrder.deliverables || [],
              finalPrintReadyUrls:
                brf.finalPrintReadyUrls && brf.finalPrintReadyUrls.length > 0
                  ? brf.finalPrintReadyUrls
                  : privateAdminOrder.finalPrintReadyUrls || [],
              finalFilesUrl: brf.finalFilesUrl || privateAdminOrder.finalFilesUrl,
            }
          : brf;
        mergedMap.set(id, mergedBrief);
        nextCollectionMap.set(id, 'briefs');
      });

      docCollectionMapRef.current = nextCollectionMap;

      const combined = Array.from(mergedMap.values());
      combined.sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      setOrders(combined);
      setLoading(false);
      setSyncError(null);
    };

    const unsubBriefs = onSnapshot(
      briefsRef,
      (snapshot) => {
        briefsMap = new Map();
        snapshot.forEach((docSnap) => {
          briefsMap.set(docSnap.id, mapFirestoreDocToOrder(docSnap));
        });

        if (!hasInitializedOrdersRef.current) {
          hasInitializedOrdersRef.current = true;
          previousOrderStatesRef.current.clear();
          briefsMap.forEach((ord, id) => {
            previousOrderStatesRef.current.set(id, {
              status: ord.status,
              revisionCount: ord.revisionHistory?.length || 0,
              acceptedAt: ord.acceptedAt,
              clientPaymentConfirmedAt: ord.clientPaymentConfirmedAt,
            });
          });
        } else {
          snapshot.docChanges().forEach((change) => {
            const ord = briefsMap.get(change.doc.id);
            if (!ord) return;
            const prev = previousOrderStatesRef.current.get(ord.id);
            const rawData = change.doc.data() as Record<string, unknown>;
            const actorSource = typeof rawData.lastSyncedBy === 'string' ? rawData.lastSyncedBy : '';

            if (change.type === 'added' && !prev && actorSource !== 'admin_panel') {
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
            } else if (change.type === 'modified' && actorSource !== 'admin_panel') {
              if (
                ord.clientPaymentConfirmedAt &&
                ord.clientPaymentConfirmedAt !== prev?.clientPaymentConfirmedAt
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
              const prevRevCount = prev?.revisionCount ?? 0;
              if (
                (ord.status === 'In Revision' && prev?.status !== 'In Revision') ||
                nextRevCount > prevRevCount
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
                prev?.status !== 'Completed' &&
                !prev?.acceptedAt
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
            }
          });

          previousOrderStatesRef.current.clear();
          briefsMap.forEach((ord, id) => {
            previousOrderStatesRef.current.set(id, {
              status: ord.status,
              revisionCount: ord.revisionHistory?.length || 0,
              acceptedAt: ord.acceptedAt,
              clientPaymentConfirmedAt: ord.clientPaymentConfirmedAt,
            });
          });
        }

        updateCombinedOrders();
      },
      (error) => {
        setLoading(false);
        setSyncError(error instanceof Error ? error.message : 'Failed to sync briefs from Firestore.');
        try {
          handleFirestoreError(error, OperationType.LIST, briefsPath);
        } catch {
          // Logged via handleFirestoreError
        }
      }
    );

    const unsubLegacyOrders = onSnapshot(
      legacyOrdersRef,
      (snapshot) => {
        legacyOrdersMap = new Map();
        snapshot.forEach((docSnap) => {
          legacyOrdersMap.set(docSnap.id, mapFirestoreDocToOrder(docSnap));
        });
        updateCombinedOrders();
      },
      () => {
        // Silently ignore if /orders legacy collection has no docs or errors
      }
    );

    return () => {
      hasInitializedOrdersRef.current = false;
      previousOrderStatesRef.current.clear();
      docCollectionMapRef.current.clear();
      unsubBriefs();
      unsubLegacyOrders();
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

  const getOrderDocRef = (orderId: string) => {
    return doc(db, resolveOrderCollection(orderId), orderId);
  };

  const getOrderOrThrow = (orderId: string): Order => {
    const found = orders.find((o) => o.id === orderId);
    if (!found) {
      throw new Error(
        `Order ${orderId} was not found in active ${
          isSupabaseOrdersEnabled() ? 'Supabase' : 'Firestore'
        } state.`
      );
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

  const assertFirebaseWriteMode = (actionLabel: string) => {
    if (isSupabaseOrdersEnabled()) {
      throw new Error(
        `${actionLabel} is not yet migrated to Supabase in Phase 1 (order-list migration).`
      );
    }
  };

  const triggerOrderStatusEmailIfNeeded = async (
    orderSnapshot: Order,
    previousStatus: OrderStatus,
    nextStatus: OrderStatus
  ) => {
    const stage = shouldSendStatusEmail(previousStatus, nextStatus);
    if (!stage) return;

    const idToken = await auth.currentUser?.getIdToken().catch(() => null);
    const result = await sendOrderStatusEmailNotification({
      order: orderSnapshot,
      previousStatus,
      nextStatus,
      idToken,
    });

    const targetRef = getOrderDocRef(orderSnapshot.id);
    if (result.sent) {
      await updateDoc(targetRef, {
        statusEmailHandledBy: 'admin_panel',
        lastStatusEmailStage: result.stage,
        lastStatusEmailProvider: result.provider,
        lastStatusEmailSentAt: result.sentAt,
        lastStatusEmailError: deleteField(),
      }).catch(() => {});
    } else if (!result.skipped && result.error) {
      await updateDoc(targetRef, {
        lastStatusEmailStage: result.stage || stage,
        lastStatusEmailError: result.error.slice(0, 500),
      }).catch(() => {});
    }
  };

  const markBriefReviewed = async (orderId: string, reviewNotes?: string) => {
    assertFirebaseWriteMode('Marking brief reviewed');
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

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    const payload: Record<string, unknown> = {
      status: order.status,
      activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
    };
    if (cleanNotes) {
      payload.reviewNotes = cleanNotes;
      payload.clientReviewUpdate = cleanNotes;
      payload.reviewRecordedAt = now;
      payload.reviewRecordedBy = isBrief ? 'Press Ready Studio' : (adminEmail || 'Admin');
    }

    try {
      await updateDoc(doc(db, targetCol, orderId), payload);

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
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const sendPaymentRequest = async (orderId: string, params: SendPaymentRequestParams) => {
    assertFirebaseWriteMode('Sending payment requests');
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

    if (isSupabaseOrdersEnabled()) {
      await adminSendPaymentRequest({
        briefId: orderId, amount: Number(params.amount), currency: params.currency,
        paymentLink: cleanLink, paymentInstructions: cleanInstructions,
        quoteBreakdown: cleanBreakdown, reviewNotes: cleanReviewNotes,
        deliveryTime: params.deliveryTime !== undefined ? dtCheck.value : null,
        numberOfRevisions: params.numberOfRevisions !== undefined ? revCheck.value : null,
      });
      await refreshSupabaseOrders();
      return;
    }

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

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    const payload: Record<string, unknown> = {
      quoteAmount: Number(params.amount),
      amount: Number(params.amount),
      currency: params.currency,
      quoteBreakdown: cleanBreakdown,
      paymentLink: cleanLink,
      paymentUrl: cleanLink,
      paymentInstructions: cleanInstructions,
      paymentStatus: 'Pending Payment',
      paymentRequestedAt: now,
      paymentRequestedBy: isBrief ? 'Press Ready Studio' : (adminEmail || 'Admin'),
      status: 'Payment Pending',
      clientNotification: {
        type: 'payment_pending',
        title: `Quote ready for ${order.orderNumber}`,
        message: `Price set to ${formattedAmount}. Status moved to Payment Pending.`,
        createdAt: now,
      },
      activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
    };

    if (params.deliveryTime !== undefined) {
      payload.turnaroundUrgency = dtCheck.value;
      payload.deliveryTime = dtCheck.value;
    }
    if (params.numberOfRevisions !== undefined) {
      payload.numberOfRevisions = revCheck.value !== null ? revCheck.value : deleteField();
    }
    if (cleanReviewNotes) {
      payload.reviewNotes = cleanReviewNotes;
      payload.clientReviewUpdate = cleanReviewNotes;
      payload.reviewRecordedAt = now;
      payload.reviewRecordedBy = isBrief ? 'Press Ready Studio' : (adminEmail || 'Admin');
    }

    try {
      await updateDoc(doc(db, targetCol, orderId), payload);

      await createNotification(
        'status_change',
        `Order ${order.orderNumber} moved to Payment Pending`,
        `Quote set to ${formattedAmount}${cleanLink ? ' with payment link' : ''}.`,
        orderId,
        order.orderNumber,
        `pay_req_${now}`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const updateDeliveryAndRevisions = async (
    orderId: string,
    params: {
      deliveryTime?: string;
      numberOfRevisions?: string | number | null;
      relockAfterSave?: boolean;
    }
  ) => {
    assertFirebaseWriteMode('Updating delivery and revision terms');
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

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    const payload: Record<string, unknown> = {
      activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
    };
    if (params.deliveryTime !== undefined) {
      payload.turnaroundUrgency = dtCheck.value;
      payload.deliveryTime = dtCheck.value;
    }
    if (params.numberOfRevisions !== undefined) {
      payload.numberOfRevisions = revCheck.value !== null ? revCheck.value : deleteField();
    }
    if (order.paymentStatus === 'Paid' && params.relockAfterSave !== false) {
      payload.deliveryRevisionsUnlocked = false;
    }

    try {
      await updateDoc(doc(db, targetCol, orderId), payload);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const setDeliveryRevisionsUnlocked = async (orderId: string, unlocked: boolean) => {
    assertFirebaseWriteMode('Unlocking delivery and revision fields');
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

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    try {
      await updateDoc(doc(db, targetCol, orderId), {
        deliveryRevisionsUnlocked: unlocked,
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const verifyPaymentManually = async (orderId: string, paymentReference?: string) => {
    assertFirebaseWriteMode('Manual payment verification');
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
      return;
    }

    const now = new Date().toISOString();
    const formattedAmount = formatCurrency(order.quoteAmount, order.currency);

    const updatedHistory = appendActivityEvent(order.activityHistory, {
      eventKey: `payment_verified_${orderId}`,
      action: 'Payment Manually Verified',
      details: `Admin ${adminEmail || 'Studio Admin'} verified ${formattedAmount} received${cleanRef ? ` (Ref: ${cleanRef})` : ''}. Order moved to In Progress and Delivery & Revisions locked.`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    const payload: Record<string, unknown> = {
      paymentStatus: 'Paid',
      paymentVerifiedAt: now,
      deliveryRevisionsUnlocked: false,
      status: 'In Progress',
      clientNotification: {
        type: 'payment_verified',
        title: `Payment verified for ${order.orderNumber}`,
        message: `Payment of ${formattedAmount} confirmed. Artwork production is now In Progress.`,
        createdAt: now,
      },
      activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
    };

    if (!isBrief) {
      payload.paymentVerifiedBy = adminEmail || 'Admin';
      payload.paymentReference = cleanRef;
    }

    try {
      await updateDoc(doc(db, targetCol, orderId), payload);

      if (isBrief && (adminEmail || cleanRef)) {
        // Persist internal verification metadata into the private admin-only collection without leaking to client
        await setDoc(
          doc(db, 'orders', orderId),
          {
            paymentStatus: 'Paid',
            paymentVerifiedAt: now,
            paymentVerifiedBy: adminEmail || 'Admin',
            paymentReference: cleanRef,
            status: 'In Progress',
            orderNumber: order.orderNumber,
            clientEmail: order.clientEmail,
            clientName: order.clientName,
            designName: order.designName,
            updatedAt: now,
            lastSyncedBy: 'admin_panel',
          },
          { merge: true }
        ).catch(() => {});
      }

      await createNotification(
        'payment_made',
        `Payment verified for ${order.orderNumber}`,
        `Admin confirmed ${formattedAmount}. Production started (In Progress).`,
        orderId,
        order.orderNumber,
        `payment_verified`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const updatePaymentStatus = async (orderId: string, paymentStatus: PaymentStatus) => {
    assertFirebaseWriteMode('Updating payment status');
    const order = getOrderOrThrow(orderId);
    if (order.status === 'Completed') {
      throw new Error('Completed orders are locked and cannot be modified.');
    }
    if (paymentStatus === 'Paid') {
      await verifyPaymentManually(orderId, order.paymentReference);
      return;
    }

    const now = new Date().toISOString();
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: 'Payment Status Updated',
      details: `Payment status updated from ${order.paymentStatus} to ${paymentStatus}.`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    try {
      await updateDoc(doc(db, targetCol, orderId), {
        paymentStatus,
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const updateOrderStatus = async (orderId: string, status: OrderStatus, note?: string) => {
    const order = getOrderOrThrow(orderId);
    const transitionCheck = validateStatusTransition(order.status, status, order.paymentStatus);
    if (transitionCheck.valid === false) {
      throw new Error(transitionCheck.error);
    }

    if (isSupabaseOrdersEnabled()) {
      const targetSupabaseStatus = status === 'In Progress' ? 'Order In Progress' : status;
      await adminSetBriefStatus(orderId, targetSupabaseStatus, note);
      await refreshSupabaseOrders();
      return;
    }

    const apiOutcome = await callPrivilegedOrderApi(
      `/api/orders/${encodeURIComponent(orderId)}/status`,
      {
        status,
        ...(note !== undefined ? { note } : {}),
      }
    );

    if (apiOutcome.handled) {
      await triggerOrderStatusEmailIfNeeded(order, order.status, status).catch(() => {});
      return;
    }

    const now = new Date().toISOString();
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: `Status Changed to ${status}`,
      details: `Order moved from ${order.status} to ${status}.${note ? ` Note: ${note}` : ''}`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const targetEmailStage = shouldSendStatusEmail(order.status, status);
    const clientEmailJsActive = isClientEmailJsConfigured();
    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';

    const payload: Record<string, unknown> = {
      status,
      activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
      ...(targetEmailStage && clientEmailJsActive
        ? {
            statusEmailHandledBy: 'admin_panel',
            lastStatusEmailStage: targetEmailStage,
          }
        : {}),
    };
    if (!isBrief && note !== undefined) {
      payload.internalAdminNotes = note;
    }

    try {
      await updateDoc(doc(db, targetCol, orderId), payload);

      if (isBrief && note !== undefined) {
        // Persist internal admin note in private /orders collection without leaking to client
        await setDoc(
          doc(db, 'orders', orderId),
          {
            internalAdminNotes: note,
            status,
            orderNumber: order.orderNumber,
            clientEmail: order.clientEmail,
            clientName: order.clientName,
            designName: order.designName,
            updatedAt: now,
            lastSyncedBy: 'admin_panel',
          },
          { merge: true }
        ).catch(() => {});
      }

      await createNotification(
        'status_change',
        `Order ${order.orderNumber} updated to ${status}`,
        `Status changed from ${order.status} to ${status}.`,
        orderId,
        order.orderNumber,
        `status_${status}_${now}`
      );

      await triggerOrderStatusEmailIfNeeded(order, order.status, status).catch(() => {});
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const uploadDeliverables = async (
    orderId: string,
    files: File[],
    options: UploadDeliverablesOptions = {},
    onProgress?: (fileIndex: number, percent: number) => void
  ): Promise<DeliverableFile[]> => {
    assertFirebaseWriteMode('Uploading deliverables');
    const order = getOrderOrThrow(orderId);
    if (!files || files.length === 0) {
      throw new Error('Select at least one file to upload.');
    }
    const uploadCheck = validateDeliverableUpload(order);
    if (uploadCheck.valid === false) {
      throw new Error(uploadCheck.error);
    }

    const baseVersion = options.version || (order.deliverables?.length || 0) + 1;
    const uploadedDeliverables: DeliverableFile[] = [];

    const targetCol = resolveOrderCollection(orderId);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const result = await uploadOrderFile(
        orderId,
        'deliverables',
        file,
        (pct) => {
          if (onProgress) onProgress(i, pct);
        },
        targetCol
      );

      uploadedDeliverables.push({
        id: `deliv_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
        name: file.name,
        url: result.url,
        storagePath: result.storagePath,
        version: baseVersion,
        fileType: options.fileTypeLabel || file.type || 'Production File',
        fileSize: formatFileSize(result.sizeBytes),
        uploadedAt: new Date().toISOString(),
        uploadedBy: adminEmail || 'Admin',
        notes: (options.notes || '').trim(),
      });
    }

    const now = new Date().toISOString();
    const mergedDeliverables = appendDeliverablesUnique(order.deliverables, uploadedDeliverables);
    const shouldResubmit = Boolean(options.resubmitRevision) && order.status === 'In Revision';
    const shouldDeliver =
      options.markAsDelivered !== false &&
      isPaymentCleared(order.paymentStatus) &&
      (order.status === 'In Progress' || shouldResubmit);

    const isBrief = targetCol === 'briefs';
    const nextStatus: OrderStatus = shouldDeliver ? 'Delivered' : order.status;
    const downloadUnlocked =
      isPaymentCleared(order.paymentStatus) && (nextStatus === 'Completed' || Boolean(order.acceptedAt));
    const nextRevisionHistory = shouldResubmit
      ? resolveOpenRevisions(
          order.revisionHistory,
          isBrief ? 'Studio Admin' : adminEmail || 'Admin',
          options.notes
        )
      : order.revisionHistory;

    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: shouldResubmit ? 'Revision Completed & Resubmitted' : 'Deliverables Uploaded',
      details: `Uploaded ${uploadedDeliverables.length} file(s) (${uploadedDeliverables
        .map((f) => f.name)
        .join(', ')}).${nextStatus !== order.status ? ` Status updated to ${nextStatus}.` : ''}`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const deliverableEmailStage = shouldSendStatusEmail(order.status, nextStatus);
    const clientEmailJsActive = isClientEmailJsConfigured();
    const sanitizedForBrief = mergedDeliverables.map(({ storagePath: _sp, uploadedBy: _ub, ...rest }) => ({
      ...rest,
      uploadedBy: 'Press Ready Studio',
    }));
    try {
      await updateDoc(doc(db, targetCol, orderId), {
        deliverableSummaries: buildDeliverableSummaries(mergedDeliverables),
        deliverables: isBrief ? (downloadUnlocked ? sanitizedForBrief : []) : mergedDeliverables,
        downloadUnlocked,
        revisionHistory: nextRevisionHistory,
        status: nextStatus,
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
        ...(shouldDeliver
          ? {
              proofReadyAt: now,
              clientNotification: {
                type: 'order_delivered',
                title: `Proof ready for review: ${order.orderNumber}`,
                message:
                  'Your watermarked delivery preview is ready. Review and accept delivery or request a revision.',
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
      });

      if (isBrief) {
        await setDoc(
          doc(db, 'orders', orderId),
          {
            deliverables: mergedDeliverables,
            status: nextStatus,
            orderNumber: order.orderNumber,
            clientEmail: order.clientEmail,
            clientName: order.clientName,
            designName: order.designName,
            updatedAt: now,
            lastSyncedBy: 'admin_panel',
          },
          { merge: true }
        ).catch(() => {});
      }

      await createNotification(
        'status_change',
        shouldResubmit
          ? `Revision resubmitted for ${order.orderNumber}`
          : `Deliverable uploaded for ${order.orderNumber}`,
        `${uploadedDeliverables.length} file(s) ready for client review.`,
        orderId,
        order.orderNumber,
        `deliv_${now}`
      );

      await triggerOrderStatusEmailIfNeeded(
        { ...order, deliverables: mergedDeliverables },
        order.status,
        nextStatus
      ).catch(() => {});

      return uploadedDeliverables;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const replaceDeliverable = async (
    orderId: string,
    deliverableId: string,
    file: File,
    onProgress?: (percent: number) => void
  ): Promise<DeliverableFile> => {
    assertFirebaseWriteMode('Replacing deliverables');
    const order = getOrderOrThrow(orderId);
    const uploadCheck = validateDeliverableUpload(order);
    if (uploadCheck.valid === false) {
      throw new Error(uploadCheck.error);
    }

    const existing = (order.deliverables || []).find((d) => d.id === deliverableId);
    if (!existing) {
      throw new Error('Deliverable entry not found.');
    }

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    const result = await uploadOrderFile(orderId, 'deliverables', file, onProgress, targetCol);
    const now = new Date().toISOString();

    const replacement: DeliverableFile = {
      ...existing,
      name: file.name,
      url: result.url,
      storagePath: result.storagePath,
      version: (existing.version || 1) + 1,
      fileType: inferDeliverableFileType(file.name) || file.type || existing.fileType,
      fileSize: formatFileSize(result.sizeBytes),
      uploadedAt: now,
      uploadedBy: adminEmail || 'Admin',
    };

    const nextDeliverables = (order.deliverables || []).map((d) =>
      d.id === deliverableId ? replacement : d
    );

    const nextFinalUrls = (order.finalPrintReadyUrls || []).map((u) =>
      u === existing.url ? result.url : u
    );

    const downloadUnlocked =
      isPaymentCleared(order.paymentStatus) &&
      (order.status === 'Completed' || Boolean(order.acceptedAt));

    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: 'Deliverable Replaced',
      details: `Replaced "${existing.name}" (v${existing.version}) with "${replacement.name}" (v${replacement.version}).`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const sanitizedForBrief = nextDeliverables.map(({ storagePath: _sp, uploadedBy: _ub, ...rest }) => ({
      ...rest,
      uploadedBy: 'Press Ready Studio',
    }));

    try {
      await updateDoc(doc(db, targetCol, orderId), {
        deliverableSummaries: buildDeliverableSummaries(nextDeliverables),
        deliverables: isBrief ? (downloadUnlocked ? sanitizedForBrief : []) : nextDeliverables,
        finalPrintReadyUrls: isBrief ? (downloadUnlocked ? nextFinalUrls : []) : nextFinalUrls,
        downloadUnlocked,
        ...(order.finalFilesUrl === existing.url && (!isBrief || downloadUnlocked)
          ? { finalFilesUrl: result.url }
          : {}),
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      });

      if (isBrief) {
        await setDoc(
          doc(db, 'orders', orderId),
          {
            deliverables: nextDeliverables,
            finalPrintReadyUrls: nextFinalUrls,
            ...(order.finalFilesUrl === existing.url ? { finalFilesUrl: result.url } : {}),
            orderNumber: order.orderNumber,
            clientEmail: order.clientEmail,
            clientName: order.clientName,
            designName: order.designName,
            updatedAt: now,
            lastSyncedBy: 'admin_panel',
          },
          { merge: true }
        ).catch(() => {});
      }

      if (isValidOrderStoragePath(existing.storagePath)) {
        await deleteOrderStorageFile(existing.storagePath).catch(() => {});
      }

      return replacement;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const replaceWatermarkedProof = async (
    orderId: string,
    file: File,
    onProgress?: (percent: number) => void
  ): Promise<{ url: string; storagePath: string }> => {
    assertFirebaseWriteMode('Replacing watermarked proofs');
    const order = getOrderOrThrow(orderId);
    if (order.status === 'Completed') {
      throw new Error('Completed orders are locked and cannot be modified.');
    }

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    const previousStoragePath = order.watermarkedProofStoragePath;
    const result = await uploadOrderFile(orderId, 'proofs', file, onProgress, targetCol);
    const now = new Date().toISOString();

    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: 'Watermarked Proof Replaced',
      details: `Uploaded updated watermarked proof "${file.name}".`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    try {
      await updateDoc(doc(db, targetCol, orderId), {
        watermarkedProofUrl: result.url,
        ...(!isBrief ? { watermarkedProofStoragePath: result.storagePath } : {}),
        proofUrl: result.url,
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      });

      if (isBrief) {
        await setDoc(
          doc(db, 'orders', orderId),
          {
            watermarkedProofUrl: result.url,
            watermarkedProofStoragePath: result.storagePath,
            proofUrl: result.url,
            orderNumber: order.orderNumber,
            clientEmail: order.clientEmail,
            clientName: order.clientName,
            designName: order.designName,
            updatedAt: now,
            lastSyncedBy: 'admin_panel',
          },
          { merge: true }
        ).catch(() => {});
      }

      if (
        previousStoragePath &&
        previousStoragePath !== result.storagePath &&
        isValidOrderStoragePath(previousStoragePath)
      ) {
        await deleteOrderStorageFile(previousStoragePath).catch(() => {});
      }

      return { url: result.url, storagePath: result.storagePath };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const saveDeliverablesAndProof = async (
    orderId: string,
    params: SaveDeliverablesAndProofParams
  ): Promise<{ statusChangedToReview: boolean }> => {
    assertFirebaseWriteMode('Saving deliverables and proofs');
    const order = getOrderOrThrow(orderId);
    const check = validateDeliverablesAndProofInput({
      order,
      watermarkedProofUrl: params.watermarkedProofUrl,
      finalPrintReadyUrls: params.finalPrintReadyUrls,
      proofUrl: params.proofUrl,
      finalFilesUrl: params.finalFilesUrl,
      setReadyForReview: params.setReadyForReview,
    });
    if (check.valid === false) {
      throw new Error(check.error);
    }

    const shouldSetReview = Boolean(params.setReadyForReview);
    const nextStatus: OrderStatus = shouldSetReview ? 'Delivered' : order.status;
    const statusChangedToReview = shouldSetReview && order.status !== 'Delivered';

    const cleanDeliveryMessage = params.deliveryMessage?.trim() || '';

    const apiOutcome = await callPrivilegedOrderApi(
      `/api/orders/${encodeURIComponent(orderId)}/deliver`,
      {
        watermarkedProofUrl: check.watermarkedProofUrl,
        watermarkedProofStoragePath: params.watermarkedProofStoragePath,
        finalPrintReadyUrls: check.finalPrintReadyUrls,
        proofUrl: check.proofUrl,
        finalFilesUrl: check.finalFilesUrl,
        finalFileMetaByUrl: params.finalFileMetaByUrl,
        deliverables: params.deliverables,
        resolutionNotes: cleanDeliveryMessage || undefined,
        setReadyForReview: shouldSetReview,
      }
    );

    if (apiOutcome.handled) {
      if (shouldSetReview) {
        await triggerOrderStatusEmailIfNeeded(
          {
            ...order,
            proofUrl: check.proofUrl || order.proofUrl,
            finalFilesUrl: check.finalFilesUrl || order.finalFilesUrl,
            watermarkedProofUrl: check.watermarkedProofUrl || undefined,
            finalPrintReadyUrls: check.finalPrintReadyUrls,
          },
          order.status,
          nextStatus
        ).catch(() => {});
      }
      return { statusChangedToReview };
    }

    const now = new Date().toISOString();
    const paymentCleared = isPaymentCleared(order.paymentStatus);
    const existingDeliverables = Array.isArray(order.deliverables) ? order.deliverables : [];
    const incomingDeliverables =
      paymentCleared && Array.isArray(params.deliverables) ? params.deliverables : [];
    const mergedFromIncoming =
      incomingDeliverables.length > 0
        ? appendDeliverablesUnique(existingDeliverables, incomingDeliverables)
        : existingDeliverables;
    const existingUrls = new Set(mergedFromIncoming.map((d) => d.url));
    const nextVersion = mergedFromIncoming.length + 1;

    const newDeliverableEntries: DeliverableFile[] = [];
    if (paymentCleared) {
      check.finalPrintReadyUrls.forEach((url, idx) => {
        if (existingUrls.has(url)) return;
        const meta = params.finalFileMetaByUrl?.[url];
        const fileName =
          meta?.name || inferDeliverableFileNameFromUrl(url, `print_ready_${idx + 1}`);
        newDeliverableEntries.push({
          id: `deliv_url_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          name: fileName,
          url,
          storagePath: meta?.storagePath,
          version: nextVersion,
          fileType: meta?.fileType || inferDeliverableFileType(fileName || url),
          fileSize: meta?.fileSize || 'External HTTPS URL',
          uploadedAt: now,
          uploadedBy: adminEmail || 'Admin',
          notes: cleanDeliveryMessage || 'Final Print-Ready File',
        });
      });
    }

    const mergedDeliverables =
      newDeliverableEntries.length > 0
        ? appendDeliverablesUnique(mergedFromIncoming, newDeliverableEntries)
        : mergedFromIncoming;

    const isInRevision =
      order.status === 'In Revision' || (order.status as string) === 'Revision Requested';
    const nextRevisionHistory =
      shouldSetReview && isInRevision
        ? resolveOpenRevisions(order.revisionHistory, adminEmail || 'Admin', cleanDeliveryMessage || undefined)
        : order.revisionHistory;

    const cleanDirectProofUrl = check.proofUrl || '';
    const cleanDirectFinalFilesUrl = check.finalFilesUrl || '';

    const summaryParts: string[] = [];
    if (cleanDirectProofUrl) summaryParts.push('proofUrl saved');
    if (cleanDirectFinalFilesUrl) summaryParts.push('finalFilesUrl saved');
    if (check.watermarkedProofUrl) summaryParts.push('Watermarked proof preview URL saved');
    if (check.finalPrintReadyUrls.length > 0) {
      summaryParts.push(`${check.finalPrintReadyUrls.length} final print-ready file URL(s) saved`);
    }
    if (shouldSetReview) {
      summaryParts.push('status set to Delivered');
    }

    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: shouldSetReview
        ? isInRevision
          ? 'Revision Completed & Resubmitted'
          : 'Proof & Deliverables Marked Delivered'
        : 'Deliverables & Proof Saved',
      details:
        cleanDeliveryMessage ||
        (summaryParts.length > 0
          ? `${summaryParts.join('; ')}.`
          : 'Updated Deliverables & Proof URLs.'),
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const emailStage = shouldSendStatusEmail(order.status, nextStatus);
    const clientEmailJsActive = isClientEmailJsConfigured();
    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    const downloadUnlocked = paymentCleared && (nextStatus === 'Completed' || Boolean(order.acceptedAt));
    const deliverableSummaries = buildDeliverableSummaries(mergedDeliverables);
    const safeActivityHistory = isBrief
      ? sanitizeActivityHistoryForClient(updatedHistory)
      : updatedHistory;

    const sanitizedDeliverablesForBrief = mergedDeliverables.map(
      ({ storagePath: _sp, uploadedBy: _ub, ...rest }) => ({
        ...rest,
        uploadedBy: 'Press Ready Studio',
      })
    );

    const payload: Record<string, unknown> = {
      ...(params.proofUrl !== undefined
        ? { proofUrl: cleanDirectProofUrl || deleteField() }
        : {}),
      ...(params.finalFilesUrl !== undefined
        ? {
            finalFilesUrl:
              (!isBrief || downloadUnlocked) && cleanDirectFinalFilesUrl
                ? cleanDirectFinalFilesUrl
                : deleteField(),
          }
        : {}),
      watermarkedProofUrl: check.watermarkedProofUrl || deleteField(),
      deliverableSummaries,
      deliverables: isBrief ? (downloadUnlocked ? sanitizedDeliverablesForBrief : []) : mergedDeliverables,
      finalPrintReadyUrls: !isBrief || downloadUnlocked ? check.finalPrintReadyUrls : [],
      downloadUnlocked,
      revisionHistory: nextRevisionHistory,
      status: nextStatus,
      activityHistory: safeActivityHistory,
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
      ...(shouldSetReview
        ? {
            proofReadyAt: now,
            clientNotification: {
              type: 'order_delivered',
              title: `Proof ready for review: ${order.orderNumber}`,
              message:
                cleanDeliveryMessage ||
                'Your watermarked delivery preview is ready. Review and accept delivery or request a revision.',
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
    };

    if (!isBrief && check.watermarkedProofUrl && params.watermarkedProofStoragePath?.trim()) {
      payload.watermarkedProofStoragePath = params.watermarkedProofStoragePath.trim();
    }

    try {
      await updateDoc(doc(db, targetCol, orderId), payload);

      if (isBrief) {
        // Persist full deliverables and storagePath into private /orders collection without exposing to client
        await setDoc(
          doc(db, 'orders', orderId),
          {
            deliverables: mergedDeliverables,
            ...(params.watermarkedProofStoragePath?.trim()
              ? { watermarkedProofStoragePath: params.watermarkedProofStoragePath.trim() }
              : {}),
            status: nextStatus,
            orderNumber: order.orderNumber,
            clientEmail: order.clientEmail,
            clientName: order.clientName,
            designName: order.designName,
            updatedAt: now,
            lastSyncedBy: 'admin_panel',
          },
          { merge: true }
        ).catch(() => {});
      }

      if (shouldSetReview) {
        await createNotification(
          'status_change',
          `Delivered for Review: ${order.orderNumber}`,
          `Watermarked proof and deliverables saved for ${order.designName} and marked Delivered.`,
          orderId,
          order.orderNumber,
          `proof_ready_${now}`
        );

        await triggerOrderStatusEmailIfNeeded(
          {
            ...order,
            deliverables: mergedDeliverables,
            proofUrl: cleanDirectProofUrl || order.proofUrl,
            finalFilesUrl: cleanDirectFinalFilesUrl || order.finalFilesUrl,
            watermarkedProofUrl: check.watermarkedProofUrl || undefined,
            finalPrintReadyUrls: check.finalPrintReadyUrls,
          },
          order.status,
          nextStatus
        ).catch(() => {});
      }

      return { statusChangedToReview };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const resubmitRevision = async (orderId: string, resolutionNotes?: string) => {
    assertFirebaseWriteMode('Resubmitting revisions');
    const order = getOrderOrThrow(orderId);
    const check = validateRevisionResubmit(order);
    if (check.valid === false) {
      throw new Error(check.error);
    }

    const apiOutcome = await callPrivilegedOrderApi(
      `/api/orders/${encodeURIComponent(orderId)}/deliver`,
      {
        setReadyForReview: true,
        resolutionNotes: resolutionNotes?.trim(),
      }
    );

    if (apiOutcome.handled) {
      await triggerOrderStatusEmailIfNeeded(order, order.status, 'Delivered').catch(() => {});
      return;
    }

    const now = new Date().toISOString();
    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    const updatedRevisions = resolveOpenRevisions(
      order.revisionHistory,
      isBrief ? 'Studio Admin' : adminEmail || 'Admin',
      resolutionNotes
    );
    const updatedHistory = appendActivityEvent(order.activityHistory, {
      action: 'Revision Completed / Resubmit',
      details: `${isBrief ? 'Studio Admin' : `Admin ${adminEmail || 'Studio Admin'}`} resubmitted deliverables for client review.${
        resolutionNotes ? ` Notes: ${resolutionNotes}` : ''
      }`,
      actorRole: 'admin',
      actorEmail: adminEmail || undefined,
      timestamp: now,
    });

    const resubmitEmailStage = shouldSendStatusEmail(order.status, 'Delivered');
    const clientEmailJsActive = isClientEmailJsConfigured();
    try {
      await updateDoc(doc(db, targetCol, orderId), {
        status: 'Delivered',
        proofReadyAt: now,
        clientNotification: {
          type: 'order_delivered',
          title: `Revised proof ready: ${order.orderNumber}`,
          message:
            'Your revised watermarked preview is ready for review. Accept final delivery or request additional edits.',
          createdAt: now,
        },
        revisionHistory: updatedRevisions,
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
        ...(resubmitEmailStage && clientEmailJsActive
          ? {
              statusEmailHandledBy: 'admin_panel',
              lastStatusEmailStage: resubmitEmailStage,
            }
          : {}),
      });

      await createNotification(
        'status_change',
        `Revision completed for ${order.orderNumber}`,
        `Revised deliverables resubmitted and ready for client preview.`,
        orderId,
        order.orderNumber,
        `rev_resubmit_${now}`
      );

      await triggerOrderStatusEmailIfNeeded(order, order.status, 'Delivered').catch(() => {});
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const clientAcceptDelivery = async (orderId: string, clientFeedback?: string) => {
    assertFirebaseWriteMode('Accepting delivery');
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

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    try {
      await updateDoc(doc(db, targetCol, orderId), {
        status: 'Completed',
        acceptedAt: now,
        clientAcceptanceNotes: cleanFeedback || deleteField(),
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'client_action',
      });

      await createNotification(
        'order_completed',
        `Delivery Accepted: ${order.orderNumber}`,
        `${order.clientName} accepted final deliverables for "${order.designName}". Order completed & print-ready downloads unlocked!`,
        orderId,
        order.orderNumber,
        `accepted_${now}`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const clientRequestRevision = async (orderId: string, feedback: string) => {
    assertFirebaseWriteMode('Requesting revision');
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

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    try {
      await updateDoc(doc(db, targetCol, orderId), {
        status: 'In Revision',
        revisionNotes: check.feedback,
        revisionRequestedAt: now,
        revisionHistory: nextRevisionHistory,
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'client_action',
      });

      await createNotification(
        'revision_requested',
        `Revision Requested: ${order.orderNumber}`,
        `${order.clientName} requested round #${roundNumber}: "${check.feedback.slice(0, 80)}"`,
        orderId,
        order.orderNumber,
        `rev_req_${now}`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const removeDeliverable = async (orderId: string, deliverableId: string) => {
    assertFirebaseWriteMode('Removing deliverables');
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

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    const downloadUnlocked =
      isPaymentCleared(order.paymentStatus) &&
      (order.status === 'Completed' || Boolean(order.acceptedAt));
    const sanitizedForBrief = updated.map(({ storagePath: _sp, uploadedBy: _ub, ...rest }) => ({
      ...rest,
      uploadedBy: 'Press Ready Studio',
    }));
    try {
      if (target.storagePath) {
        await deleteOrderStorageFile(target.storagePath);
      }
      await updateDoc(doc(db, targetCol, orderId), {
        deliverableSummaries: buildDeliverableSummaries(updated),
        deliverables: isBrief ? (downloadUnlocked ? sanitizedForBrief : []) : updated,
        downloadUnlocked,
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      });

      if (isBrief) {
        await setDoc(
          doc(db, 'orders', orderId),
          {
            deliverables: updated,
            orderNumber: order.orderNumber,
            clientEmail: order.clientEmail,
            clientName: order.clientName,
            designName: order.designName,
            updatedAt: now,
            lastSyncedBy: 'admin_panel',
          },
          { merge: true }
        ).catch(() => {});
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const updateOrderNotes = async (
    orderId: string,
    briefInstructions?: string,
    internalAdminNotes?: string
  ) => {
    const order = getOrderOrThrow(orderId);

    if (isSupabaseOrdersEnabled()) {
      if (briefInstructions !== undefined) {
        throw new Error(
          'Editing client brief instructions is not yet migrated to Supabase in Phase 1.'
        );
      }
      if (internalAdminNotes !== undefined) {
        await adminSetBriefStatus(orderId, 'notes-only', internalAdminNotes);
        await refreshSupabaseOrders();
      }
      return;
    }

    const now = new Date().toISOString();
    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';

    // 1. Client-facing briefInstructions
    if (briefInstructions !== undefined) {
      const briefPayload: Record<string, unknown> = {
        briefInstructions,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      };
      try {
        await updateDoc(doc(db, targetCol, orderId), briefPayload);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
      }
    }

    // 2. Sensitive internalAdminNotes: NEVER write to client-accessible /briefs collection!
    if (internalAdminNotes !== undefined) {
      try {
        await setDoc(
          doc(db, 'orders', orderId),
          {
            internalAdminNotes,
            status: order.status,
            paymentStatus: order.paymentStatus,
            orderNumber: order.orderNumber,
            clientEmail: order.clientEmail,
            clientName: order.clientName,
            designName: order.designName,
            updatedAt: now,
            lastSyncedBy: 'admin_panel',
          },
          { merge: true }
        );
      } catch (err) {
        console.warn('Could not persist internal admin notes to /orders:', err);
      }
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
    assertFirebaseWriteMode('Updating brief specifications');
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

    const payload: Record<string, unknown> = {
      numberOfItems: check.numberOfItems !== null ? check.numberOfItems : deleteField(),
      artworkComplexity:
        check.artworkComplexity !== null ? check.artworkComplexity : deleteField(),
      activityHistory: updatedHistory,
      updatedAt: now,
      lastSyncedBy: 'admin_panel',
    };

    if (specs.turnaroundUrgency !== undefined) {
      payload.turnaroundUrgency = dtCheck.value;
      payload.deliveryTime = dtCheck.value;
    }
    if (specs.numberOfRevisions !== undefined) {
      payload.numberOfRevisions = revCheck.value !== null ? revCheck.value : deleteField();
    }
    if ((deliveryChanged || revisionsChanged) && order.paymentStatus === 'Paid') {
      payload.deliveryRevisionsUnlocked = false;
    }
    if (specs.quoteAmount !== undefined) {
      const amountCheck = validateQuoteAmount(specs.quoteAmount);
      if (amountCheck.valid) {
        payload.quoteAmount = amountCheck.value;
        payload.amount = amountCheck.value;
      }
    }
    if (specs.paymentLink !== undefined) {
      const cleanLink = specs.paymentLink.trim();
      payload.paymentLink = cleanLink;
      payload.paymentUrl = cleanLink;
      if (cleanLink && order.paymentStatus === 'Unquoted') {
        payload.paymentStatus = 'Pending Payment';
      }
    }
    if (specs.designName !== undefined) payload.designName = specs.designName.trim().slice(0, 128);
    if (specs.briefInstructions !== undefined) payload.briefInstructions = specs.briefInstructions.trim().slice(0, 4000);

    const targetCol = resolveOrderCollection(orderId);
    const isBrief = targetCol === 'briefs';
    if (isBrief) {
      payload.activityHistory = sanitizeActivityHistoryForClient(updatedHistory);
    }
    try {
      await updateDoc(doc(db, targetCol, orderId), payload);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${targetCol}/${orderId}`);
    }
  };

  const createOrder = async (orderData: Partial<Order>): Promise<string> => {
    assertFirebaseWriteMode('Creating orders');
    const ordersPath = 'briefs';
    try {
      const now = new Date().toISOString();
      const orderRef = doc(collection(db, ordersPath));
      const { orderNumber, documentData } = buildNewBriefFirestorePayload({
        orderId: orderRef.id,
        orderData,
        existingOrders: orders,
        adminEmail,
        now,
      });

      await setDoc(orderRef, documentData);

      createNotification(
        'new_brief',
        `New brief submitted: ${orderNumber}`,
        `${String(documentData.clientName)} submitted "${String(documentData.designName)}".`,
        orderRef.id,
        orderNumber,
        'brief_submitted'
      ).catch((notifErr) => {
        console.warn('Admin notification write failed after brief creation:', notifErr);
      });

      return orderRef.id;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, ordersPath);
    }
  };

  const recordEmailDispatchStatus = async (
    orderId: string,
    result: { emailSent: boolean; emailSentAt?: string; emailDeliveryError?: string }
  ) => {
    if (isSupabaseOrdersEnabled()) {
      return;
    }
    const now = new Date().toISOString();
    const payload: Record<string, unknown> = {
      emailSent: result.emailSent,
      updatedAt: now,
    };
    if (result.emailSent) {
      payload.emailSentAt = result.emailSentAt || now;
      payload.emailDeliveryError = deleteField();
    } else if (result.emailDeliveryError) {
      payload.emailDeliveryError = result.emailDeliveryError.slice(0, 500);
    }

    const targetCol = resolveOrderCollection(orderId);
    try {
      await updateDoc(doc(db, targetCol, orderId), payload);
    } catch (err) {
      console.warn('Could not persist email dispatch status:', err);
    }
  };

  const deleteOrder = async (orderId: string) => {
    assertFirebaseWriteMode('Deleting orders');
    const targetCol = resolveOrderCollection(orderId);
    const docPath = `${targetCol}/${orderId}`;
    try {
      await deleteDoc(doc(db, targetCol, orderId));
      if (selectedOrderId === orderId) {
        setSelectedOrderId(null);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, docPath);
    }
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
