import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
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
  isImageFile,
  isPaymentCleared,
  isValidHttpsUrl,
  isValidOrderStoragePath,
  normalizeCurrency,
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
import { subscribeSupabaseOrderList } from '../lib/supabaseOrderList';
import {
  adminCreateNotification,
  adminDeleteDeliverable,
  adminInsertDeliverables,
  adminInsertOrderEvent,
  adminListDeliverables,
  adminSendPaymentRequest,
  adminSetBriefStatus,
  adminStartOrder,
  adminUpdateBriefData,
  adminUpdateDeliverable,
  adminUpdatePrivateBrief,
} from '../lib/supabaseWorkflow';
import {
  deleteOrderStorageFile,
  resolveStorageLocation,
  uploadOrderFile,
} from '../lib/supabaseStorage';
import { requireSupabase } from '../lib/supabase';
import { buildDeliverableSummaries } from '../lib/workflowMappers';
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
    params: { deliveryTime?: string; numberOfRevisions?: string | number | null; relockAfterSave?: boolean }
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
  replaceDeliverable: (orderId: string, deliverableId: string, file: File, onProgress?: (percent: number) => void) => Promise<DeliverableFile>;
  replaceWatermarkedProof: (orderId: string, file: File, onProgress?: (percent: number) => void) => Promise<{ url: string; storagePath: string }>;
  saveDeliverablesAndProof: (orderId: string, params: SaveDeliverablesAndProofParams) => Promise<{ statusChangedToReview: boolean }>;
  resubmitRevision: (orderId: string, resolutionNotes?: string) => Promise<void>;
  clientAcceptDelivery: (orderId: string, clientFeedback?: string) => Promise<void>;
  clientRequestRevision: (orderId: string, feedback: string) => Promise<void>;
  removeDeliverable: (orderId: string, deliverableId: string) => Promise<void>;
  updateOrderNotes: (orderId: string, briefInstructions?: string, internalAdminNotes?: string) => Promise<void>;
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

function toDatabasePaymentStatus(status: PaymentStatus): 'unpaid' | 'pending' | 'verified' | 'rejected' | 'waived' {
  switch (status) {
    case 'Paid':
      return 'verified';
    case 'Waived':
      return 'waived';
    case 'Pending Payment':
    case 'Quote Sent':
      return 'pending';
    case 'Refunded':
      throw new Error('Refunded is not yet supported by the Supabase payment workflow.');
    default:
      return 'unpaid';
  }
}

function toDatabaseBriefStatus(status: OrderStatus): string {
  switch (status) {
    case 'Under Review': return 'Brief Reviewed';
    case 'Payment Pending': return 'Payment Pending';
    case 'In Progress': return 'Order In Progress';
    case 'Delivered': return 'Ready for Review';
    case 'In Revision': return 'Revision';
    case 'Completed': return 'Order Completed';
  }
}

function parseFormattedBytes(value: string): number {
  const match = /^([\d.]+)\s*(B|KB|MB|GB)$/i.exec(value.trim());
  if (!match) return 0;
  const amount = Number(match[1]);
  const unit = match[2].toUpperCase();
  const multiplier = unit === 'GB' ? 1024 ** 3 : unit === 'MB' ? 1024 ** 2 : unit === 'KB' ? 1024 : 1;
  return Number.isFinite(amount) ? Math.round(amount * multiplier) : 0;
}

function toDeliverableFile(row: {
  id: string;
  name: string;
  storage_path: string;
  content_type: string;
  size_bytes: number | null;
  version: number;
  created_at: string;
  uploaded_by: string;
  notes: string;
}): DeliverableFile {
  return {
    id: row.id,
    name: row.name,
    url: '',
    storagePath: row.storage_path,
    version: row.version,
    fileType: row.content_type || 'application/octet-stream',
    fileSize: formatFileSize(row.size_bytes || 0),
    uploadedAt: row.created_at,
    uploadedBy: row.uploaded_by,
    notes: row.notes || undefined,
  };
}

export const OrderProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, loading: authLoading, isAdmin, adminEmail } = useAuth();
  const { createNotification } = useNotifications();
  const createNotificationRef = useRef(createNotification);
  createNotificationRef.current = createNotification;

  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const previousOrderStatesRef = useRef<Map<string, {
    status: OrderStatus;
    revisionCount: number;
    acceptedAt?: string;
    clientPaymentConfirmedAt?: string;
  }>>(new Map());
  const initializedRef = useRef(false);

  useEffect(() => {
    if (authLoading || !user || !isAdmin) {
      initializedRef.current = false;
      previousOrderStatesRef.current.clear();
      setOrders([]);
      setSelectedOrderId(null);
      setSyncError(null);
      setLoading(authLoading);
      return;
    }

    setLoading(true);
    setSyncError(null);
    const unsubscribe = subscribeSupabaseOrderList({
      onOrders: (nextOrders) => {
        if (initializedRef.current) {
          for (const order of nextOrders) {
            const previous = previousOrderStatesRef.current.get(order.id);
            if (!previous) {
              if (order.status === 'Under Review') {
                void createNotificationRef.current(
                  'new_brief',
                  `New brief submitted: ${order.orderNumber}`,
                  `${order.clientName} submitted "${order.designName}".`,
                  order.id,
                  order.orderNumber,
                  'brief_submitted'
                ).catch(() => {});
              }
              continue;
            }
            if (
              order.clientPaymentConfirmedAt &&
              order.clientPaymentConfirmedAt !== previous.clientPaymentConfirmedAt
            ) {
              void createNotificationRef.current(
                'payment_made',
                `Payment confirmation submitted: ${order.orderNumber}`,
                `${order.clientName} marked payment completed for "${order.designName}". Verify funds and mark Paid.`,
                order.id,
                order.orderNumber,
                `client_claim_${order.clientPaymentConfirmedAt}`
              ).catch(() => {});
            }
            const revisionCount = order.revisionHistory?.length || 0;
            if ((order.status === 'In Revision' && previous.status !== 'In Revision') || revisionCount > previous.revisionCount) {
              void createNotificationRef.current(
                'revision_requested',
                `Revision Requested: ${order.orderNumber}`,
                order.revisionNotes
                  ? `${order.clientName}: "${order.revisionNotes.slice(0, 80)}"`
                  : `${order.clientName} requested artwork revisions.`,
                order.id,
                order.orderNumber,
                `rev_req_r${Math.max(1, revisionCount)}`
              ).catch(() => {});
            } else if (
              (order.status === 'Completed' || Boolean(order.acceptedAt)) &&
              previous.status !== 'Completed' &&
              !previous.acceptedAt
            ) {
              void createNotificationRef.current(
                'order_completed',
                `Delivery Accepted: ${order.orderNumber}`,
                `${order.clientName} accepted final deliverables for "${order.designName}".`,
                order.id,
                order.orderNumber,
                'accepted'
              ).catch(() => {});
            }
          }
        } else {
          initializedRef.current = true;
        }

        previousOrderStatesRef.current.clear();
        for (const order of nextOrders) {
          previousOrderStatesRef.current.set(order.id, {
            status: order.status,
            revisionCount: order.revisionHistory?.length || 0,
            acceptedAt: order.acceptedAt,
            clientPaymentConfirmedAt: order.clientPaymentConfirmedAt,
          });
        }
        setOrders(nextOrders);
        setLoading(false);
        setSyncError(null);
      },
      onError: (message) => {
        setLoading(false);
        setSyncError(message);
      },
    });

    return () => {
      initializedRef.current = false;
      previousOrderStatesRef.current.clear();
      unsubscribe();
    };
  }, [authLoading, user?.uid, isAdmin]);

  const selectedOrder = useMemo(
    () => orders.find((item) => item.id === selectedOrderId) || null,
    [orders, selectedOrderId]
  );

  const setSelectedOrder = (order: Order | null) => setSelectedOrderId(order?.id || null);
  const resolveOrderCollection = (_orderId: string): 'orders' | 'briefs' => 'briefs';

  const getOrderOrThrow = (orderId: string): Order => {
    const order = orders.find((item) => item.id === orderId);
    if (!order) throw new Error(`Brief ${orderId} was not found in the current Supabase session.`);
    return order;
  };

  const requireAdminUser = () => {
    if (!user?.uid || !isAdmin) throw new Error('An authenticated administrator session is required.');
    return user.uid;
  };

  const notifyClient = async (
    order: Order,
    type: string,
    title: string,
    body: string
  ): Promise<void> => {
    if (!order.clientUid) throw new Error('This brief is not linked to a client account.');
    await adminCreateNotification({
      recipientId: order.clientUid,
      briefId: order.id,
      type,
      title: title.slice(0, 180),
      body: body.slice(0, 500),
    });
  };

  const recordEvent = async (
    order: Order,
    action: string,
    details: Record<string, unknown> = {},
    visibleToClient = true
  ) => {
    await adminInsertOrderEvent({
      briefId: order.id,
      action,
      details,
      visibleToClient,
    });
  };

  const markBriefReviewed = async (orderId: string, reviewNotes?: string) => {
    const order = getOrderOrThrow(orderId);
    const noteCheck = validateReviewNote(reviewNotes);
    if (!noteCheck.valid) throw new Error(noteCheck.error);
    await adminSetBriefStatus(orderId, 'Brief Reviewed');
    const now = new Date().toISOString();
    await adminUpdateBriefData(orderId, {
      reviewNotes: noteCheck.value,
      clientReviewUpdate: noteCheck.value,
      reviewRecordedAt: noteCheck.value ? now : null,
      reviewRecordedBy: noteCheck.value ? 'Press Ready Studio' : null,
    });
    await recordEvent(order, 'Brief Reviewed', { reviewNotes: noteCheck.value });
    if (noteCheck.value) {
      await notifyClient(order, 'status_change', 'Your brief has been reviewed', noteCheck.value);
    }
  };

  const sendPaymentRequest = async (orderId: string, params: SendPaymentRequestParams) => {
    const order = getOrderOrThrow(orderId);
    const amountCheck = validateQuoteAmount(params.amount);
    if (!amountCheck.valid || amountCheck.value <= 0) {
      throw new Error(amountCheck.valid ? 'Payment amount must be greater than zero.' : amountCheck.error);
    }
    const revisionsCheck = validateNumberOfRevisions(params.numberOfRevisions);
    if (!revisionsCheck.valid) throw new Error(revisionsCheck.error);
    const deliveryCheck = validateDeliveryTime(params.deliveryTime, false);
    if (!deliveryCheck.valid) throw new Error(deliveryCheck.error);
    const inputCheck = validatePaymentRequestInput({
      amount: amountCheck.value,
      currency: params.currency,
      paymentLink: params.paymentLink,
      orderStatus: order.status,
      deliveryTime: params.deliveryTime,
      numberOfRevisions: params.numberOfRevisions,
    });
    if (!inputCheck.valid) throw new Error(inputCheck.error);

    await adminSendPaymentRequest({
      briefId: orderId,
      amount: amountCheck.value,
      currency: params.currency,
      paymentLink: params.paymentLink || null,
      paymentInstructions: params.paymentInstructions || null,
      quoteBreakdown: params.quoteBreakdown || null,
      reviewNotes: params.reviewNotes || null,
      deliveryTime: params.deliveryTime || null,
      numberOfRevisions: revisionsCheck.value,
    });
    await notifyClient(
      order,
      'payment_pending',
      `Quote ready for ${order.orderNumber}`,
      `Your quote is ${formatCurrency(amountCheck.value, params.currency)}. Please review the payment details in your client portal.`
    );
    await recordEvent(order, 'Quote & Payment Pending Updated', {
      amount: amountCheck.value,
      currency: params.currency,
      paymentLink: params.paymentLink || '',
    });
  };

  const updateDeliveryAndRevisions = async (
    orderId: string,
    params: { deliveryTime?: string; numberOfRevisions?: string | number | null; relockAfterSave?: boolean }
  ) => {
    const order = getOrderOrThrow(orderId);
    const lock = canEditDeliveryAndRevisions(order);
    if (!lock.allowed && !params.relockAfterSave) throw new Error(lock.reason);
    const patch: Record<string, unknown> = {};
    const rowPatch: Record<string, unknown> = {};
    if (params.deliveryTime !== undefined) {
      const result = validateDeliveryTime(params.deliveryTime, false);
      if (!result.valid) throw new Error(result.error);
      patch.deliveryTime = result.value;
      rowPatch.delivery_time = result.value || null;
    }
    if (params.numberOfRevisions !== undefined) {
      const result = validateNumberOfRevisions(params.numberOfRevisions);
      if (!result.valid) throw new Error(result.error);
      patch.numberOfRevisions = result.value;
      rowPatch.number_of_revisions = result.value;
    }
    patch.deliveryRevisionsUnlocked = false;
    await adminUpdateBriefData(orderId, patch, rowPatch as never);
    await recordEvent(order, 'Delivery Time & Revisions Updated', patch);
  };

  const setDeliveryRevisionsUnlocked = async (orderId: string, unlocked: boolean) => {
    const order = getOrderOrThrow(orderId);
    if (order.status === 'Completed') throw new Error('Completed orders are locked and cannot be modified.');
    await adminUpdateBriefData(orderId, { deliveryRevisionsUnlocked: unlocked });
    await recordEvent(order, unlocked ? 'Delivery & Revisions Reopened' : 'Delivery & Revisions Locked', {});
  };

  const verifyPaymentManually = async (orderId: string, paymentReference?: string) => {
    const order = getOrderOrThrow(orderId);
    const check = validatePaymentVerification(order);
    if (!check.valid) throw new Error(check.error);
    const now = new Date().toISOString();
    const uid = requireAdminUser();
    const { error } = await requireSupabase()
      .from('briefs')
      .update({
        payment_status: 'verified',
        payment_verified_at: now,
        payment_verified_by: uid,
        updated_at: now,
      })
      .eq('id', orderId);
    if (error) throw error;
    await adminUpdatePrivateBrief(orderId, { payment_reference: paymentReference?.trim() || null });
    await adminStartOrder(orderId);
    await recordEvent(order, 'Payment Manually Verified', {
      paymentReference: paymentReference?.trim() || '',
      amount: order.quoteAmount,
      currency: order.currency,
    });
    await notifyClient(
      order,
      'payment_verified',
      `Payment verified for ${order.orderNumber}`,
      'Your payment has been verified and artwork production is now in progress.'
    );
  };

  const updatePaymentStatus = async (orderId: string, paymentStatus: PaymentStatus) => {
    if (paymentStatus === 'Paid') return verifyPaymentManually(orderId);
    const order = getOrderOrThrow(orderId);
    const status = toDatabasePaymentStatus(paymentStatus);
    const { error } = await requireSupabase()
      .from('briefs')
      .update({ payment_status: status, updated_at: new Date().toISOString() })
      .eq('id', orderId);
    if (error) throw error;
    await recordEvent(order, 'Payment Status Updated', { paymentStatus });
  };

  const updateOrderStatus = async (orderId: string, status: OrderStatus, note?: string) => {
    const order = getOrderOrThrow(orderId);
    const transition = validateStatusTransition(order.status, status, order.paymentStatus);
    if (!transition.valid) throw new Error(transition.error);
    const cleanNote = (note || '').trim().slice(0, 2000);

    if (status === 'In Progress') {
      await adminStartOrder(orderId);
    } else {
      await adminSetBriefStatus(orderId, toDatabaseBriefStatus(status), cleanNote || undefined);
    }
    await recordEvent(order, `Status Changed to ${status}`, { note: cleanNote });
    if (status === 'Delivered') {
      await notifyClient(order, 'deliverable', 'Your proof is ready for review', 'Your watermarked proof is ready. Please review it in your client portal.');
    } else if (status === 'In Revision') {
      await notifyClient(order, 'revision_requested', 'Your order is in revision', cleanNote || 'The studio has updated the revision status.');
    } else if (status === 'Completed') {
      await notifyClient(order, 'order_completed', 'Your order is complete', 'Your order has been marked complete.');
    }
  };

  const uploadDeliverables = async (
    orderId: string,
    files: File[],
    options: UploadDeliverablesOptions = {},
    onProgress?: (fileIndex: number, percent: number) => void
  ): Promise<DeliverableFile[]> => {
    const order = getOrderOrThrow(orderId);
    const uid = requireAdminUser();
    if (!files.length) return [];
    const allowed = validateDeliverableUpload(order);
    if (!allowed.valid) throw new Error(allowed.error);

    const nextVersion = options.version ??
      ((order.deliverables || []).reduce((max, file) => Math.max(max, file.version || 0), 0) + 1);
    const rows = [];
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      const uploaded = await uploadOrderFile(orderId, 'deliverables', file, (percent) => onProgress?.(index, percent));
      rows.push({
        brief_id: orderId,
        uploaded_by: uid,
        name: file.name.slice(0, 200),
        storage_path: uploaded.storagePath,
        content_type: file.type || inferDeliverableFileType(file.name),
        size_bytes: file.size,
        version: nextVersion,
        is_preview: false,
        notes: (options.notes || '').slice(0, 500),
      });
    }
    const inserted = await adminInsertDeliverables(rows);
    const mapped = inserted.map(toDeliverableFile);
    if (options.markAsDelivered) {
      await saveDeliverablesAndProof(orderId, {
        watermarkedProofUrl: order.watermarkedProofUrl || '',
        watermarkedProofStoragePath: order.watermarkedProofStoragePath,
        proofUrl: order.proofUrl || '',
        finalFilesUrl: order.finalFilesUrl || '',
        finalPrintReadyUrls: order.finalPrintReadyUrls || [],
        deliverables: mapped,
        deliveryMessage: options.notes,
        setReadyForReview: true,
      });
    } else {
      await recordEvent(order, 'Deliverables Uploaded', { fileNames: files.map((file) => file.name) });
    }
    return mapped;
  };

  const replaceDeliverable = async (
    orderId: string,
    deliverableId: string,
    file: File,
    onProgress?: (percent: number) => void
  ): Promise<DeliverableFile> => {
    const order = getOrderOrThrow(orderId);
    const existing = order.deliverables.find((item) => item.id === deliverableId);
    if (!existing) throw new Error('The deliverable to replace could not be found.');
    const uid = requireAdminUser();
    const uploaded = await uploadOrderFile(orderId, 'deliverables', file, onProgress);
    const location = resolveStorageLocation(uploaded.storagePath);
    const { error } = await requireSupabase()
      .from('deliverables')
      .update({
        name: file.name.slice(0, 200),
        storage_path: uploaded.storagePath,
        content_type: file.type || inferDeliverableFileType(file.name),
        size_bytes: file.size,
        version: Math.max(1, existing.version + 1),
        uploaded_by: uid,
      })
      .eq('id', deliverableId);
    if (error) throw error;
    if (existing.storagePath) await deleteOrderStorageFile(existing.storagePath).catch(() => {});
    const updated = {
      ...existing,
      name: file.name,
      url: '',
      storagePath: uploaded.storagePath,
      version: existing.version + 1,
      fileType: file.type || inferDeliverableFileType(file.name),
      fileSize: formatFileSize(file.size),
      uploadedAt: new Date().toISOString(),
      uploadedBy: uid,
    };
    await recordEvent(order, 'Deliverable Replaced', { deliverableId, name: file.name, bucket: location.bucket });
    return updated;
  };

  const replaceWatermarkedProof = async (
    orderId: string,
    file: File,
    onProgress?: (percent: number) => void
  ): Promise<{ url: string; storagePath: string }> => {
    const order = getOrderOrThrow(orderId);
    const uid = requireAdminUser();
    if (!file.type.startsWith('image/')) throw new Error('Watermarked proof must be an image.');
    const uploaded = await uploadOrderFile(orderId, 'proofs', file, onProgress);
    const existingRows = await adminListDeliverables([orderId]);
    const oldPreviews = existingRows.filter((row) => row.is_preview);
    await adminInsertDeliverables([{
      brief_id: orderId,
      uploaded_by: uid,
      name: file.name.slice(0, 200),
      storage_path: uploaded.storagePath,
      content_type: file.type || 'image/png',
      size_bytes: file.size,
      version: Math.max(1, ...oldPreviews.map((row) => row.version + 1)),
      is_preview: true,
      notes: 'Watermarked proof preview',
    }]);
    await adminUpdateBriefData(orderId, {
      proofStoragePath: uploaded.storagePath,
      watermarkedProofStoragePath: uploaded.storagePath,
      proofUrl: '',
      watermarkedProofUrl: '',
    });
    for (const oldRow of oldPreviews) {
      if (oldRow.storage_path !== uploaded.storagePath) {
        await deleteOrderStorageFile(oldRow.storage_path).catch(() => {});
        await adminDeleteDeliverable(oldRow.id).catch(() => {});
      }
    }
    await recordEvent(order, 'Watermarked Proof Replaced', { name: file.name });
    return { url: '', storagePath: uploaded.storagePath };
  };

  const saveDeliverablesAndProof = async (
    orderId: string,
    params: SaveDeliverablesAndProofParams
  ): Promise<{ statusChangedToReview: boolean }> => {
    const order = getOrderOrThrow(orderId);
    const allowed = validateDeliverableUpload(order);
    if (!allowed.valid) throw new Error(allowed.error);
    const uid = requireAdminUser();
    const inputFiles = params.deliverables || [];
    const rows = inputFiles
      .filter((file) => Boolean(file.storagePath))
      .map((file) => ({
        brief_id: orderId,
        uploaded_by: uid,
        name: file.name.slice(0, 200),
        storage_path: file.storagePath!,
        content_type: file.fileType || 'application/octet-stream',
        size_bytes: parseFormattedBytes(file.fileSize),
        version: Math.max(1, file.version || 1),
        is_preview: false,
        notes: (params.deliveryMessage || file.notes || '').slice(0, 500),
      }));
    if (rows.length) {
      await adminInsertDeliverables(rows);
    }

    const externalFiles = inputFiles
      .filter((file) => !file.storagePath && isValidHttpsUrl(file.url))
      .map((file) => ({
        id: file.id,
        name: file.name,
        url: file.url,
        version: file.version,
        fileType: file.fileType,
        fileSize: file.fileSize,
        uploadedAt: file.uploadedAt,
        uploadedBy: file.uploadedBy || adminEmail || 'Admin',
        ...(file.notes ? { notes: file.notes } : {}),
      }));

    const previewPath = params.watermarkedProofStoragePath ||
      inputFiles.find((file) => file.storagePath && isImageFile(file.name, file.fileType))?.storagePath ||
      '';
    if (previewPath) {
      const currentRows = await adminListDeliverables([orderId]);
      if (!currentRows.some((row) => row.is_preview && row.storage_path === previewPath)) {
        await adminInsertDeliverables([{
          brief_id: orderId,
          uploaded_by: uid,
          name: 'Watermarked Proof Preview',
          storage_path: previewPath,
          content_type: 'image/png',
          size_bytes: 0,
          version: 1,
          is_preview: true,
          notes: 'Watermarked proof preview',
        }]);
      }
    }

    const finalUrls = Array.isArray(params.finalPrintReadyUrls)
      ? params.finalPrintReadyUrls
      : params.finalPrintReadyUrls.split(/[\r\n]+/).map((value) => value.trim()).filter(Boolean);
    const briefPatch: Record<string, unknown> = {
      deliverables: externalFiles,
      finalPrintReadyUrls: finalUrls,
      finalFilesUrl: params.finalFilesUrl || externalFiles[0]?.url || '',
      proofUrl: params.proofUrl || '',
      watermarkedProofUrl: params.watermarkedProofUrl || '',
      ...(previewPath ? {
        proofStoragePath: previewPath,
        watermarkedProofStoragePath: previewPath,
      } : {}),
      ...(params.deliveryMessage ? { lastUpdateSummary: params.deliveryMessage.slice(0, 500) } : {}),
      ...(params.setReadyForReview ? { proofReadyAt: new Date().toISOString() } : {}),
    };
    await adminUpdateBriefData(orderId, briefPatch);
    const statusChangedToReview = Boolean(params.setReadyForReview);
    if (statusChangedToReview) {
      await adminSetBriefStatus(orderId, 'Ready for Review');
      await notifyClient(
        order,
        'deliverable',
        'Watermarked proof ready for review',
        'Your watermarked proof is ready. Please review it in your client portal and accept delivery or request revisions.'
      );
    }
    await recordEvent(order, statusChangedToReview ? 'Delivery Published' : 'Deliverables & Proof Updated', {
      deliverableCount: rows.length + externalFiles.length,
      previewStoragePath: previewPath || null,
    });
    return { statusChangedToReview };
  };

  const resubmitRevision = async (orderId: string, resolutionNotes?: string) => {
    const order = getOrderOrThrow(orderId);
    const validation = validateRevisionResubmit(order);
    if (!validation.valid) throw new Error(validation.error);
    const nextHistory = resolveOpenRevisions(order.revisionHistory, adminEmail || 'Press Ready Studio', resolutionNotes);
    await adminUpdateBriefData(orderId, { revisionHistory: nextHistory, revisionNotes: '', lastUpdateSummary: 'Revised deliverables resubmitted for review.' }, {
      revision_note: null,
    } as never);
    await adminSetBriefStatus(orderId, 'Ready for Review');
    await notifyClient(order, 'deliverable', 'Revised artwork ready for review', 'The studio has uploaded your revised artwork. Please review the updated proof.');
    await recordEvent(order, 'Revised Delivery Sent', { resolutionNotes: resolutionNotes || '' });
  };

  const clientAcceptDelivery = async (orderId: string, clientFeedback?: string) => {
    const { error } = await requireSupabase().rpc('client_accept_delivery', { p_brief_id: orderId });
    if (error) throw error;
    if (clientFeedback?.trim()) {
      await adminUpdateBriefData(orderId, { clientAcceptanceNotes: clientFeedback.trim().slice(0, 1000) });
    }
  };

  const clientRequestRevision = async (orderId: string, feedback: string) => {
    const validation = validateRevisionRequestInput({ feedback });
    if (!validation.valid) throw new Error(validation.error);
    const { error } = await requireSupabase().rpc('client_request_revision', {
      p_brief_id: orderId,
      p_note: validation.feedback,
    });
    if (error) throw error;
  };

  const removeDeliverable = async (orderId: string, deliverableId: string) => {
    const order = getOrderOrThrow(orderId);
    const { data, error } = await requireSupabase()
      .from('deliverables')
      .select('id,storage_path')
      .eq('id', deliverableId)
      .eq('brief_id', orderId)
      .maybeSingle();
    if (error) throw error;
    if (data) {
      await adminDeleteDeliverable(deliverableId);
      if (data.storage_path) await deleteOrderStorageFile(data.storage_path).catch(() => {});
    }
    const external = (order.deliverables || [])
      .filter((file) => file.id !== deliverableId && !file.storagePath && isValidHttpsUrl(file.url))
      .map((file) => ({
        id: file.id,
        name: file.name,
        url: file.url,
        version: file.version,
        fileType: file.fileType,
        fileSize: file.fileSize,
        uploadedAt: file.uploadedAt,
        uploadedBy: file.uploadedBy || '',
      }));
    await adminUpdateBriefData(orderId, { deliverables: external });
    await recordEvent(order, 'Deliverable Removed', { deliverableId });
  };

  const updateOrderNotes = async (
    orderId: string,
    briefInstructions?: string,
    internalAdminNotes?: string
  ) => {
    const order = getOrderOrThrow(orderId);
    const patch: Record<string, unknown> = {};
    if (briefInstructions !== undefined) patch.briefInstructions = briefInstructions.slice(0, 4000);
    if (Object.keys(patch).length) await adminUpdateBriefData(orderId, patch);
    if (internalAdminNotes !== undefined) {
      await adminUpdatePrivateBrief(orderId, { internal_admin_notes: internalAdminNotes.slice(0, 4000) });
    }
    await recordEvent(order, 'Order Notes Updated', {
      clientInstructionsUpdated: briefInstructions !== undefined,
      internalNotesUpdated: internalAdminNotes !== undefined,
    }, false);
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
    const validation = validateBriefSpecsInput({
      numberOfItems: specs.numberOfItems,
      artworkComplexity: specs.artworkComplexity,
      orderStatus: order.status,
    });
    if (!validation.valid) throw new Error(validation.error);
    const patch: Record<string, unknown> = {};
    const rowPatch: Record<string, unknown> = {};
    if (specs.numberOfItems !== undefined) patch.numberOfItems = validation.numberOfItems;
    if (specs.artworkComplexity !== undefined) patch.artworkComplexity = validation.artworkComplexity;
    if (specs.turnaroundUrgency !== undefined) {
      const result = validateDeliveryTime(specs.turnaroundUrgency, false);
      if (!result.valid) throw new Error(result.error);
      patch.turnaroundUrgency = result.value;
      rowPatch.delivery_time = result.value || null;
    }
    if (specs.numberOfRevisions !== undefined) {
      const result = validateNumberOfRevisions(specs.numberOfRevisions);
      if (!result.valid) throw new Error(result.error);
      patch.numberOfRevisions = result.value;
      rowPatch.number_of_revisions = result.value;
    }
    if (specs.quoteAmount !== undefined) {
      const result = validateQuoteAmount(specs.quoteAmount);
      if (!result.valid) throw new Error(result.error);
      rowPatch.quote_amount = result.value;
      patch.quoteAmount = result.value;
    }
    if (specs.paymentLink !== undefined) {
      const clean = specs.paymentLink.trim();
      if (clean && !isValidHttpsUrl(clean)) throw new Error('Payment link must be a valid HTTPS URL.');
      rowPatch.payment_link = clean || null;
      patch.paymentLink = clean;
    }
    if (specs.designName !== undefined) patch.designName = specs.designName.trim().slice(0, 128);
    if (specs.briefInstructions !== undefined) patch.briefInstructions = specs.briefInstructions.trim().slice(0, 4000);
    if (Object.keys(patch).length || Object.keys(rowPatch).length) {
      await adminUpdateBriefData(orderId, patch, rowPatch as never);
      await recordEvent(order, 'Brief Specifications Updated', patch, false);
    }
  };

  const createOrder = async (orderData: Partial<Order>): Promise<string> => {
    requireAdminUser();
    const clientUid = orderData.clientUid?.trim();
    if (!clientUid) {
      throw new Error('Manual brief creation requires an existing Supabase client user ID. Ask the client to create an account first.');
    }
    const clientName = (orderData.clientName || '').trim();
    const clientEmail = (orderData.clientEmail || '').trim().toLowerCase();
    if (!clientName || !clientEmail) throw new Error('Client name and email are required.');
    const existingNumbers = orders.map((item) => item.orderNumber);
    const orderNumber = orderData.orderNumber || (await import('../lib/validation')).generateNextOrderNumber(existingNumbers);
    const payload = {
      client_id: clientUid,
      client_name: clientName.slice(0, 120),
      client_email: clientEmail.slice(0, 128),
      order_number: orderNumber,
      status: 'Brief Submitted',
      payment_status: 'unpaid',
      currency: normalizeCurrency(orderData.currency),
      delivery_time: orderData.turnaroundUrgency || null,
      number_of_revisions: orderData.numberOfRevisions ?? null,
      quote_amount: orderData.quoteAmount || 0,
      payment_link: orderData.paymentLink || null,
      payment_instructions: orderData.paymentInstructions || null,
      brief_data: {
        designName: orderData.designName || 'Untitled Artwork',
        title: orderData.designName || 'Untitled Artwork',
        briefInstructions: orderData.briefInstructions || '',
        serviceType: orderData.serviceType || '',
        printMethod: orderData.printMethod || '',
        dimensions: orderData.dimensions || '',
        colorRequirements: orderData.colorRequirements || '',
        garmentType: orderData.garmentType || '',
        numberOfItems: orderData.numberOfItems ?? null,
        artworkComplexity: orderData.artworkComplexity || '',
        referenceFiles: [],
      },
    };
    const { data, error } = await requireSupabase().from('briefs').insert(payload).select('id').single();
    if (error) throw error;
    return data.id;
  };

  const recordEmailDispatchStatus = async (
    orderId: string,
    result: { emailSent: boolean; emailSentAt?: string; emailDeliveryError?: string }
  ) => {
    const payload: Record<string, unknown> = {
      emailSent: result.emailSent,
      updatedAt: new Date().toISOString(),
    };
    if (result.emailSent) {
      payload.emailSentAt = result.emailSentAt || new Date().toISOString();
      payload.emailDeliveryError = '';
    } else if (result.emailDeliveryError) {
      payload.emailDeliveryError = result.emailDeliveryError.slice(0, 500);
    }
    await adminUpdateBriefData(orderId, payload);
  };

  const deleteOrder = async (orderId: string) => {
    getOrderOrThrow(orderId);
    const rows = await adminListDeliverables([orderId]);
    for (const row of rows) {
      if (row.storage_path) await deleteOrderStorageFile(row.storage_path).catch(() => {});
    }
    const { error } = await requireSupabase().from('briefs').delete().eq('id', orderId);
    if (error) throw error;
    if (selectedOrderId === orderId) setSelectedOrderId(null);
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
  if (!context) throw new Error('useOrders must be used within an OrderProvider');
  return context;
};
