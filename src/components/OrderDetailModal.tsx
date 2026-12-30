import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  CheckCircle2,
  DollarSign,
  Upload,
  Download,
  FileText,
  MessageSquare,
  Send,
  AlertTriangle,
  ShieldCheck,
  Trash2,
  ExternalLink,
  Edit3,
  Copy,
  Check,
  Eye,
  Lock,
  Unlock,
  RefreshCw,
  CreditCard,
  FileCheck,
  Link2,
  Paperclip,
  Loader2,
} from 'lucide-react';
import { CurrencyCode, DeliverableFile, Order, OrderStatus } from '../types';
import { ORDER_STATUS_STEPS, STATUS_CONFIG, PAYMENT_STATUS_CONFIG } from '../lib/statusConfig';
import {
  CURRENCY_SYMBOLS,
  SUPPORTED_CURRENCIES,
  TURNAROUND_OPTIONS,
  canDeleteBriefOrder,
  canEditDeliveryAndRevisions,
  extractSupabaseStorageLocation,
  formatCurrency,
  formatFileSize,
  inferDeliverableFileNameFromUrl,
  inferDeliverableFileType,
  isImageFile,
  isPaymentCleared,
  isPdfFile,
  isSafeDataPreviewUrl,
  isSafeExternalUrl,
  isSafePreviewUrl,
  isValidHttpsUrl,
  isValidOrderStoragePath,
  isValidReferenceStoragePath,
  validateDeliverableUpload,
  validateDeliveryTime,
  validateNumberOfRevisions,
  validatePaymentRequestInput,
  validatePaymentVerification,
} from '../lib/validation';
import {
  STORAGE_BUCKET_BRIEF_REFERENCES,
  STORAGE_BUCKET_DELIVERABLES,
  createPreviewUrlForAuthorizedFile,
  getAuthorizedOrderFileUrl,
  removePrivateFile,
  resolveAuthorizedReferenceFileUrl,
  triggerAuthorizedFileDownload,
  uploadOrderStorageObject,
} from '../lib/supabaseStorage';
import { selectLastDeliveredFiles } from '../lib/syncMappers';
import { useAuth } from '../context/AuthContext';
import { useOrders } from '../context/OrderContext';
import { useOrderMessages } from '../hooks/useOrderMessages';
import { ConfirmDialog } from './ConfirmDialog';

interface OrderDetailModalProps {
  order: Order;
  onClose: () => void;
  initialTab?: 'brief' | 'payment' | 'deliverables' | 'chat';
}

export const OrderDetailModal: React.FC<OrderDetailModalProps> = ({
  order,
  onClose,
  initialTab = 'brief',
}) => {
  const { adminRole, adminEmail } = useAuth();
  const {
    sendPaymentRequest,
    updateDeliveryAndRevisions,
    setDeliveryRevisionsUnlocked,
    verifyPaymentManually,
    updateOrderStatus,
    replaceDeliverable,
    saveDeliverablesAndProof,
    removeDeliverable,
    updateOrderNotes,
    resolveOrderCollection,
    deleteOrder,
  } = useOrders();

  const [activeTab, setActiveTab] = useState<'brief' | 'payment' | 'deliverables' | 'chat'>(
    initialTab
  );

  // Client-visible review update / notes
  const [reviewNotes, setReviewNotes] = useState<string>(
    order.reviewNotes || order.clientReviewUpdate || ''
  );

  // Payment Management independent per-order state
  const [projectFee, setProjectFee] = useState<string>(order.quoteAmount ? String(order.quoteAmount) : '');
  const [currency, setCurrency] = useState<CurrencyCode>(order.currency || 'USD');
  const [paymentLink, setPaymentLink] = useState<string>(order.paymentLink || '');
  const [paymentInstructions, setPaymentInstructions] = useState<string>(order.paymentInstructions || '');
  const [quoteBreakdown, setQuoteBreakdown] = useState<string>(order.quoteBreakdown || '');
  const [paymentReference, setPaymentReference] = useState<string>(order.paymentReference || '');
  const [deliveryTime, setDeliveryTime] = useState<string>(order.turnaroundUrgency || '');
  const [revisionsCount, setRevisionsCount] = useState<string>(
    order.numberOfRevisions !== undefined ? String(order.numberOfRevisions) : ''
  );

  // Unified Fiverr-style Deliverables state
  const deliveryFilesInputRef = useRef<HTMLInputElement | null>(null);
  const [queuedFiles, setQueuedFiles] = useState<File[]>([]);
  const [queuedLinks, setQueuedLinks] = useState<string[]>([]);
  const [linkInput, setLinkInput] = useState<string>('');
  const [showLinkInput, setShowLinkInput] = useState<boolean>(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState<boolean>(false);
  const [deliveryMessage, setDeliveryMessage] = useState<string>('');
  const [deliveryUploadProgress, setDeliveryUploadProgress] = useState<Record<number, number>>({});
  const [isDelivering, setIsDelivering] = useState<boolean>(false);
  const [replacingDeliverableId, setReplacingDeliverableId] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<{
    name: string;
    url: string;
    fileType?: string;
    isBlobUrl?: boolean;
    loadError?: boolean;
    sourceFile?: {
      id?: string;
      name: string;
      url: string;
      fileType?: string;
      storagePath?: string;
      bucket?: string;
    };
    sourceBucket?: string;
  } | null>(null);
  const [busyFileAction, setBusyFileAction] = useState<{
    key: string;
    type: 'preview' | 'download';
  } | null>(null);
  const [downloadingAllRefs, setDownloadingAllRefs] = useState<boolean>(false);
  const activePreviewBlobUrlRef = useRef<string | null>(null);

  // Internal notes
  const [adminNotes, setAdminNotes] = useState<string>(order.internalAdminNotes || '');
  const [isSavingNotes, setIsSavingNotes] = useState(false);

  // Feedback banners & action loading
  const [actionBusy, setActionBusy] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Confirmation dialogs
  const [confirmAction, setConfirmAction] = useState<
    | null
    | { type: 'send_payment' }
    | { type: 'verify_payment' }
    | { type: 'reopen_delivery_revisions' }
    | { type: 'remove_deliverable'; deliverable: DeliverableFile }
    | { type: 'delete_order' }
  >(null);

  // Live order chat
  const parentCol = resolveOrderCollection(order.id);
  const {
    messages,
    loading: messagesLoading,
    error: messagesError,
    sendMessage,
    markAllAsRead,
  } = useOrderMessages(order.id, parentCol, order.sourceBriefId, order.clientEmail);
  const [chatInput, setChatInput] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);

  // Strictly reset ALL local form fields whenever switching to a different brief/order
  // so no payment link, fee, or note from one brief can ever leak into another brief.
  useEffect(() => {
    setReviewNotes(order.reviewNotes || order.clientReviewUpdate || '');
    setProjectFee(order.quoteAmount ? String(order.quoteAmount) : '');
    setCurrency(order.currency || 'USD');
    setPaymentLink(order.paymentLink || '');
    setPaymentInstructions(order.paymentInstructions || '');
    setQuoteBreakdown(order.quoteBreakdown || '');
    setPaymentReference(order.paymentReference || '');
    setDeliveryTime(order.turnaroundUrgency || '');
    setRevisionsCount(
      order.numberOfRevisions !== undefined ? String(order.numberOfRevisions) : ''
    );
    setAdminNotes(order.internalAdminNotes || '');
    setQueuedFiles([]);
    setQueuedLinks([]);
    setLinkInput('');
    setShowLinkInput(false);
    setIsDraggingFiles(false);
    setDeliveryMessage('');
    setDeliveryUploadProgress({});
    setPreviewFile(null);
    setFeedbackError(null);
    setFeedbackSuccess(null);
    setConfirmAction(null);
  }, [order.id]);

  // Keep payment inputs synced when Supabase brief payment fields update
  useEffect(() => {
    setProjectFee(order.quoteAmount ? String(order.quoteAmount) : '');
    setCurrency(order.currency || 'USD');
    setPaymentLink(order.paymentLink || '');
    setPaymentInstructions(order.paymentInstructions || '');
    setQuoteBreakdown(order.quoteBreakdown || '');
    setPaymentReference(order.paymentReference || '');
  }, [
    order.quoteAmount,
    order.currency,
    order.paymentLink,
    order.paymentInstructions,
    order.quoteBreakdown,
    order.paymentReference,
  ]);

  // Keep Delivery Time & Revisions synced when Supabase brief updates
  useEffect(() => {
    setDeliveryTime(order.turnaroundUrgency || '');
    setRevisionsCount(
      order.numberOfRevisions !== undefined ? String(order.numberOfRevisions) : ''
    );
  }, [order.turnaroundUrgency, order.numberOfRevisions]);

  // Keep internal notes synced
  useEffect(() => {
    setAdminNotes(order.internalAdminNotes || '');
  }, [order.internalAdminNotes]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmAction && !actionBusy && !isDelivering) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, confirmAction, actionBusy, isDelivering]);

  useEffect(() => {
    if (activeTab === 'chat' && messages.some((m) => !m.readByAdmin)) {
      markAllAsRead();
    }
  }, [activeTab, messages, markAllAsRead]);

  useEffect(() => {
    return () => {
      if (activePreviewBlobUrlRef.current) {
        URL.revokeObjectURL(activePreviewBlobUrlRef.current);
        activePreviewBlobUrlRef.current = null;
      }
    };
  }, [order.id]);

  const resolveFileAccessUrl = async (
    file: {
      name: string;
      url: string;
      storagePath?: string;
      bucket?: string;
    },
    bucket: string,
    download: boolean
  ): Promise<string> => {
    if (bucket === STORAGE_BUCKET_BRIEF_REFERENCES) {
      return resolveAuthorizedReferenceFileUrl(file, {
        defaultBucket: bucket,
        download,
      });
    }

    if (isValidOrderStoragePath(file.storagePath)) {
      try {
        return await getAuthorizedOrderFileUrl(
          file.storagePath!,
          file.bucket || bucket,
          300,
          download ? { download: file.name || true } : undefined
        );
      } catch {
        // Fall back to extracted storage URL or safe external URL
      }
    }

    const extracted = extractSupabaseStorageLocation(file.url);
    if (extracted) {
      try {
        return await getAuthorizedOrderFileUrl(
          extracted.storagePath,
          extracted.bucket,
          300,
          download ? { download: file.name || true } : undefined
        );
      } catch {
        // Fall back to verified HTTPS URL
      }
    }

    if (isSafeExternalUrl(file.url) || isSafeDataPreviewUrl(file.url)) {
      return file.url;
    }

    throw new Error(
      download
        ? 'No valid download link found for this file.'
        : 'No valid authorized URL found for this file.'
    );
  };

  const openAuthorizedPreview = async (
    file: {
      id?: string;
      name: string;
      url: string;
      fileType?: string;
      storagePath?: string;
      bucket?: string;
    },
    bucket: string = STORAGE_BUCKET_DELIVERABLES
  ) => {
    const actionKey = file.id || file.storagePath || file.url || file.name;
    setBusyFileAction({ key: actionKey, type: 'preview' });
    setFeedbackError(null);

    if (activePreviewBlobUrlRef.current) {
      URL.revokeObjectURL(activePreviewBlobUrlRef.current);
      activePreviewBlobUrlRef.current = null;
    }

    try {
      const resolvedUrl = await resolveFileAccessUrl(file, bucket, false);
      const previewTarget = await createPreviewUrlForAuthorizedFile(
        resolvedUrl,
        file.name,
        file.fileType
      );
      if (previewTarget.isBlobUrl) {
        activePreviewBlobUrlRef.current = previewTarget.url;
      }
      setPreviewFile({
        name: file.name,
        url: previewTarget.url,
        fileType: file.fileType,
        isBlobUrl: previewTarget.isBlobUrl,
        loadError: false,
        sourceFile: file,
        sourceBucket: bucket,
      });
    } catch (err) {
      showError(err);
    } finally {
      setBusyFileAction(null);
    }
  };

  const closePreview = () => {
    if (activePreviewBlobUrlRef.current) {
      URL.revokeObjectURL(activePreviewBlobUrlRef.current);
      activePreviewBlobUrlRef.current = null;
    }
    setPreviewFile(null);
  };

  const downloadAuthorizedFile = async (
    file: {
      id?: string;
      name: string;
      url: string;
      storagePath?: string;
      bucket?: string;
    },
    bucket: string = STORAGE_BUCKET_DELIVERABLES
  ) => {
    const actionKey = file.id || file.storagePath || file.url || file.name;
    setBusyFileAction({ key: actionKey, type: 'download' });
    setFeedbackError(null);
    try {
      const resolvedUrl = await resolveFileAccessUrl(file, bucket, true);
      await triggerAuthorizedFileDownload(resolvedUrl, file.name);
    } catch (err) {
      showError(err);
    } finally {
      setBusyFileAction(null);
    }
  };

  const downloadAdminDeliverable = async (file: DeliverableFile) => {
    await downloadAuthorizedFile(file, STORAGE_BUCKET_DELIVERABLES);
  };

  const isReferenceFileAccessible = (file: {
    url: string;
    storagePath?: string;
  }) =>
    isSafeExternalUrl(file.url) ||
    isSafeDataPreviewUrl(file.url) ||
    isValidReferenceStoragePath(file.storagePath) ||
    Boolean(extractSupabaseStorageLocation(file.url));

  const handleDownloadAllReferences = async () => {
    const validFiles = (order.referenceFiles || []).filter(isReferenceFileAccessible);
    if (validFiles.length === 0) {
      showError('No valid reference attachments found to download.');
      return;
    }
    setDownloadingAllRefs(true);
    setFeedbackError(null);
    try {
      for (let idx = 0; idx < validFiles.length; idx++) {
        await downloadAuthorizedFile(validFiles[idx], STORAGE_BUCKET_BRIEF_REFERENCES);
        if (idx < validFiles.length - 1) {
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      showSuccess(`Initiated download for ${validFiles.length} reference attachment(s).`);
    } catch (err) {
      showError(err);
    } finally {
      setDownloadingAllRefs(false);
    }
  };

  const isCompleted = order.status === 'Completed';
  const isPaymentVerified = order.paymentStatus === 'Paid';
  const isDeliveryPaymentCleared = isPaymentCleared(order.paymentStatus);
  const isRevisionRequested =
    order.status === 'In Revision' || (order.status as string) === 'Revision Requested';
  const latestRevisionNote = (() => {
    if (order.revisionNotes?.trim()) return order.revisionNotes.trim();
    const history = order.revisionHistory || [];
    const openRev = [...history].reverse().find((r) => r.status === 'open');
    if (openRev?.feedback?.trim()) return openRev.feedback.trim();
    const lastRev = history[history.length - 1];
    if (lastRev?.feedback?.trim()) return lastRev.feedback.trim();
    return 'Client requested adjustments on deliverables. Review details and deliver updated files.';
  })();
  const canReopenDeliveryRevisions = adminRole === 'superadmin' || adminRole === 'admin';
  const isDeliveryRevisionsLocked = canEditDeliveryAndRevisions(order).allowed === false;
  const hasDeliveryRevisionsChanges =
    deliveryTime.trim() !== (order.turnaroundUrgency || '').trim() ||
    revisionsCount.trim() !==
      (order.numberOfRevisions !== undefined ? String(order.numberOfRevisions) : '');
  const statusMeta = STATUS_CONFIG[order.status] || STATUS_CONFIG['Under Review'];
  const paymentMeta = PAYMENT_STATUS_CONFIG[order.paymentStatus] || PAYMENT_STATUS_CONFIG['Unquoted'];
  const currSymbol = CURRENCY_SYMBOLS[order.currency || 'USD'] || '$';
  const deleteEligibility = canDeleteBriefOrder(order);

  // Detect the first queued image so admin sees which file will populate proofUrl
  const firstQueuedImageKey = (() => {
    for (let i = 0; i < queuedFiles.length; i++) {
      if (isImageFile(queuedFiles[i].name, queuedFiles[i].type)) {
        return `file:${i}`;
      }
    }
    for (let i = 0; i < queuedLinks.length; i++) {
      const url = queuedLinks[i];
      const inferredName = inferDeliverableFileNameFromUrl(url, `file_${i + 1}`);
      if (isImageFile(inferredName, inferDeliverableFileType(url))) {
        return `link:${i}`;
      }
    }
    return null;
  })();

  const showSuccess = (msg: string) => {
    setFeedbackError(null);
    setFeedbackSuccess(msg);
  };

  const showError = (err: unknown) => {
    setFeedbackSuccess(null);
    if (err instanceof Error) {
      setFeedbackError(err.message);
    } else if (err && typeof err === 'object') {
      const rec = err as Record<string, unknown>;
      const parts = [rec.message, rec.error, rec.code, rec.details, rec.hint].filter(
        (v): v is string => typeof v === 'string' && Boolean(v.trim())
      );
      setFeedbackError(parts.length > 0 ? parts.join(' · ') : JSON.stringify(err));
    } else {
      setFeedbackError(String(err));
    }
  };

  const copyToClipboard = (text: string, field: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const handleRequestPaymentClick = (e: React.FormEvent) => {
    e.preventDefault();
    const numericFee = parseFloat(projectFee);
    const check = validatePaymentRequestInput({
      amount: numericFee,
      currency,
      paymentLink,
      orderStatus: order.status,
      deliveryTime: isDeliveryRevisionsLocked ? undefined : deliveryTime,
      numberOfRevisions: isDeliveryRevisionsLocked ? undefined : revisionsCount,
    });
    if (check.valid === false) {
      showError(check.error);
      return;
    }
    setFeedbackError(null);
    setConfirmAction({ type: 'send_payment' });
  };

  const handleSaveDeliveryAndRevisions = async () => {
    const dtCheck = validateDeliveryTime(deliveryTime, false);
    if (dtCheck.valid === false) {
      showError(dtCheck.error);
      return;
    }
    const revCheck = validateNumberOfRevisions(revisionsCount);
    if (revCheck.valid === false) {
      showError(revCheck.error);
      return;
    }
    setActionBusy(true);
    setFeedbackError(null);
    try {
      await updateDeliveryAndRevisions(order.id, {
        deliveryTime: dtCheck.value,
        numberOfRevisions: revisionsCount,
        relockAfterSave: true,
      });
      showSuccess('Delivery Time and Number of Revisions saved and synchronized.');
    } catch (err) {
      showError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const handleVerifyPaymentClick = () => {
    const check = validatePaymentVerification({
      status: order.status,
      paymentStatus: order.paymentStatus,
      quoteAmount: order.quoteAmount,
    });
    if (check.valid === false) {
      showError(check.error);
      return;
    }
    setFeedbackError(null);
    setConfirmAction({ type: 'verify_payment' });
  };

  const executeConfirmedAction = async () => {
    if (!confirmAction) return;
    setActionBusy(true);
    setFeedbackError(null);
    try {
      if (confirmAction.type === 'send_payment') {
        const numericFee = parseFloat(projectFee);
        await sendPaymentRequest(order.id, {
          amount: numericFee,
          currency,
          paymentLink: paymentLink.trim(),
          paymentInstructions: paymentInstructions.trim(),
          quoteBreakdown: quoteBreakdown.trim(),
          reviewNotes: reviewNotes.trim(),
          ...(isDeliveryRevisionsLocked
            ? {}
            : {
                deliveryTime: deliveryTime.trim(),
                numberOfRevisions: revisionsCount,
              }),
        });
        showSuccess(
          `Payment request (${formatCurrency(numericFee, currency)}) saved and order updated to Payment Pending.`
        );
      } else if (confirmAction.type === 'verify_payment') {
        await verifyPaymentManually(order.id, paymentReference);
        showSuccess(
          `Payment manually verified! Order ${order.orderNumber} moved to In Progress and Delivery & Revisions locked.`
        );
      } else if (confirmAction.type === 'reopen_delivery_revisions') {
        await setDeliveryRevisionsUnlocked(order.id, true);
        showSuccess(
          'Editing reopened for Delivery Time and Number of Revisions. Save changes when ready.'
        );
      } else if (confirmAction.type === 'remove_deliverable') {
        await removeDeliverable(order.id, confirmAction.deliverable.id);
        showSuccess(`Removed deliverable "${confirmAction.deliverable.name}".`);
      } else if (confirmAction.type === 'delete_order') {
        await deleteOrder(order.id);
        setConfirmAction(null);
        onClose();
        return;
      }
      setConfirmAction(null);
    } catch (err) {
      showError(err);
      setConfirmAction(null);
    } finally {
      setActionBusy(false);
    }
  };

  const handleAddDeliveryFiles = (files: FileList | File[]) => {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;
    setQueuedFiles((prev) => {
      const next = [...prev];
      for (const file of incoming) {
        const duplicate = next.some(
          (f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified
        );
        if (!duplicate) {
          next.push(file);
        }
      }
      return next;
    });
    setFeedbackError(null);
  };

  const handleAddDeliveryLink = () => {
    const trimmed = linkInput.trim();
    if (!trimmed) return;
    if (!isValidHttpsUrl(trimmed)) {
      showError('Please enter a valid HTTPS file URL (https://...).');
      return;
    }
    setQueuedLinks((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]));
    setLinkInput('');
    setShowLinkInput(false);
    setFeedbackError(null);
  };

  const handleDeliverSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCompleted) return;

    const uploadCheck = validateDeliverableUpload(order);
    if (uploadCheck.valid === false) {
      showError(uploadCheck.error);
      return;
    }
    if (queuedLinks.length > 0) {
      showError('For secure client delivery, upload the actual file instead of adding an external URL. External links cannot be protected by payment and acceptance checks.');
      return;
    }
    if (queuedFiles.length === 0) {
      showError('Please upload at least one private print-ready file before delivering.');
      return;
    }

    setIsDelivering(true);
    setFeedbackError(null);
    setDeliveryUploadProgress({});

    const uploadedStoragePaths: string[] = [];

    try {
      const now = new Date().toISOString();
      const cleanMessage = deliveryMessage.trim();
      type BatchItem = {
        file: File;
        name: string;
        storagePath: string;
        sizeBytes: number;
        contentType: string;
        fileType: string;
        fileSize: string;
        isImage: boolean;
      };
      const batchItems: BatchItem[] = [];

      for (let i = 0; i < queuedFiles.length; i++) {
        const file = queuedFiles[i];
        const uploaded = await uploadOrderStorageObject(
          order.id,
          'deliverables',
          file,
          (pct) => setDeliveryUploadProgress((prev) => ({ ...prev, [i]: pct })),
          STORAGE_BUCKET_DELIVERABLES
        );
        uploadedStoragePaths.push(uploaded.storagePath);
        const fileType = inferDeliverableFileType(file.name);
        batchItems.push({
          file,
          name: file.name,
          storagePath: uploaded.storagePath,
          sizeBytes: uploaded.sizeBytes,
          contentType: file.type || 'application/octet-stream',
          fileType,
          fileSize: formatFileSize(uploaded.sizeBytes),
          isImage: isImageFile(file.name, file.type),
        });
      }

      // Keep the existing convenience of using the first uploaded image as a
      // watermarked-review preview, but store it in the dedicated proofs path.
      const firstImage = batchItems.find((item) => item.isImage);
      let previewUpload:
        | { storagePath: string; sizeBytes: number; contentType: string }
        | undefined;
      if (firstImage) {
        const uploadedPreview = await uploadOrderStorageObject(
          order.id,
          'proofs',
          firstImage.file,
          undefined,
          STORAGE_BUCKET_DELIVERABLES
        );
        uploadedStoragePaths.push(uploadedPreview.storagePath);
        previewUpload = {
          storagePath: uploadedPreview.storagePath,
          sizeBytes: uploadedPreview.sizeBytes,
          contentType: firstImage.contentType,
        };
      }

      const newDeliverables: DeliverableFile[] = batchItems.map((item) => ({
        id: `pending_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name: item.name,
        url: '',
        storagePath: item.storagePath,
        version: 1,
        fileType: item.fileType,
        fileSize: item.fileSize,
        uploadedAt: now,
        uploadedBy: adminEmail || 'Admin',
        notes: cleanMessage || undefined,
        sizeBytes: item.sizeBytes,
        contentType: item.contentType,
      } as DeliverableFile));

      await saveDeliverablesAndProof(order.id, {
        watermarkedProofUrl: '',
        watermarkedProofStoragePath: previewUpload?.storagePath,
        watermarkedProofSizeBytes: previewUpload?.sizeBytes,
        watermarkedProofContentType: previewUpload?.contentType,
        proofUrl: '',
        finalFilesUrl: '',
        finalPrintReadyUrls: [],
        finalFileMetaByUrl: {},
        deliverables: newDeliverables,
        deliveryMessage: cleanMessage || undefined,
        setReadyForReview: true,
      });

      setQueuedFiles([]);
      setQueuedLinks([]);
      setLinkInput('');
      setShowLinkInput(false);
      setDeliveryMessage('');
      setDeliveryUploadProgress({});
      if (deliveryFilesInputRef.current) {
        deliveryFilesInputRef.current.value = '';
      }

      showSuccess(
        isRevisionRequested
          ? `Revision delivered to ${order.clientName} (${order.orderNumber}).`
          : `Project delivered to ${order.clientName} (${order.orderNumber}).`
      );
    } catch (err) {
      await Promise.all(
        uploadedStoragePaths.map((storagePath) =>
          removePrivateFile(STORAGE_BUCKET_DELIVERABLES, storagePath).catch(() => {})
        )
      );
      showError(err);
    } finally {
      setIsDelivering(false);
    }
  };

  const handleReplaceDeliverableFile = async (deliverableId: string, file: File) => {
    if (isCompleted) return;
    setReplacingDeliverableId(deliverableId);
    setFeedbackError(null);
    try {
      const updated = await replaceDeliverable(order.id, deliverableId, file);
      showSuccess(`Replaced deliverable with "${updated.name}" (v${updated.version}).`);
    } catch (err) {
      showError(err);
    } finally {
      setReplacingDeliverableId(null);
    }
  };

  const latestDeliverable = selectLastDeliveredFiles<DeliverableFile>(
    order.deliverables || []
  )[0];

  const handleDownloadAllDeliverables = async () => {
    const validFiles = (order.deliverables || []).filter(
      (d) => isValidOrderStoragePath(d.storagePath) || isSafeExternalUrl(d.url)
    );
    if (validFiles.length === 0) {
      showError('No valid deliverable download links found.');
      return;
    }
    const targetFiles = selectLastDeliveredFiles<DeliverableFile>(validFiles);
    for (let idx = 0; idx < targetFiles.length; idx++) {
      await downloadAdminDeliverable(targetFiles[idx]);
      if (idx < targetFiles.length - 1) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    showSuccess(
      `Initiated download for last delivered file (${targetFiles[0].name}).`
    );
  };

  const handleSaveNotes = async () => {
    setIsSavingNotes(true);
    setFeedbackError(null);
    try {
      await updateOrderNotes(order.id, undefined, adminNotes);
      showSuccess('Internal admin notes saved.');
    } catch (err) {
      showError(err);
    } finally {
      setIsSavingNotes(false);
    }
  };

  const handleSendChatMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || sendingMsg) return;
    setSendingMsg(true);
    try {
      await sendMessage(chatInput);
      setChatInput('');
    } catch (err) {
      showError(err);
    } finally {
      setSendingMsg(false);
    }
  };

  const handleStatusChange = async (newStatus: OrderStatus) => {
    setFeedbackError(null);
    try {
      await updateOrderStatus(order.id, newStatus);
      showSuccess(`Status updated to ${newStatus}.`);
    } catch (err) {
      showError(err);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/40 backdrop-blur-md overflow-y-auto">
      <div className="relative w-full max-w-5xl bg-[#F5F5F7] border border-black/[0.08] rounded-3xl shadow-2xl flex flex-col max-h-[94vh] overflow-hidden">
        {/* Modal Top Bar */}
        <div className="px-6 py-4 border-b border-black/[0.05] bg-white flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span className="font-mono font-semibold text-slate-900 tracking-wide">
                {order.orderNumber}
              </span>
              <span className="text-slate-300">·</span>
              <span className="font-medium text-slate-600 truncate">{order.clientName}</span>
              <span className="text-slate-300 hidden sm:inline">·</span>
              <span className="text-slate-400 hidden sm:inline font-mono truncate">{order.clientEmail}</span>
            </div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight truncate mt-0.5">
              {order.designName}
            </h2>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="inline-flex items-center gap-2 bg-black/[0.04] px-3 py-1.5 rounded-xl border border-black/[0.04] transition-colors">
              <span className={`w-2 h-2 rounded-full shrink-0 ${statusMeta.dotColor}`} />
              <select
                value={order.status}
                disabled={isCompleted}
                onChange={(e) => handleStatusChange(e.target.value as OrderStatus)}
                aria-label="Order status"
                className="bg-transparent text-xs font-semibold text-slate-800 focus:outline-none cursor-pointer disabled:cursor-not-allowed"
              >
                {ORDER_STATUS_STEPS.map((s) => (
                  <option key={s} value={s} className="bg-white text-slate-900 font-medium">
                    {STATUS_CONFIG[s]?.displayLabel || s}
                  </option>
                ))}
              </select>
            </div>

            {deleteEligibility.allowed && (
              <button
                type="button"
                disabled={actionBusy || isDelivering}
                onClick={() => setConfirmAction({ type: 'delete_order' })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200/80 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
                title={
                  deleteEligibility.reason === 'completed'
                    ? 'Permanently delete completed task'
                    : 'Permanently delete unverified brief'
                }
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">
                  {deleteEligibility.reason === 'completed' ? 'Delete Task' : 'Delete Brief'}
                </span>
              </button>
            )}

            <button
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-700 bg-black/[0.04] hover:bg-black/[0.08] rounded-full transition-colors cursor-pointer"
              aria-label="Close order modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Apple-style Segmented Pill Tabs Navigation */}
        <div className="px-6 py-2.5 bg-white border-b border-black/[0.05]">
          <div className="p-1 bg-black/[0.04] rounded-2xl flex items-center gap-1 overflow-x-auto scrollbar-none max-w-full">
            <button
              onClick={() => setActiveTab('brief')}
              className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all whitespace-nowrap flex items-center gap-2 cursor-pointer ${
                activeTab === 'brief'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText className="w-4 h-4" />
              <span>Brief &amp; Specs</span>
            </button>

            <button
              onClick={() => setActiveTab('payment')}
              className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all whitespace-nowrap flex items-center gap-2 cursor-pointer ${
                activeTab === 'payment'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CreditCard className="w-4 h-4" />
              <span>Payment</span>
              <span className={`text-[11px] font-mono ${order.paymentStatus === 'Paid' ? 'text-emerald-700 font-semibold' : 'text-slate-400'}`}>
                {currSymbol}{(order.quoteAmount || 0).toFixed(0)} · {order.paymentStatus}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('deliverables')}
              className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all whitespace-nowrap flex items-center gap-2 cursor-pointer ${
                activeTab === 'deliverables'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Upload className="w-4 h-4" />
              <span>Deliverables &amp; Proof</span>
              <span className="text-[11px] font-mono text-slate-400">
                {Math.max(order.deliverables?.length || 0, order.finalPrintReadyUrls?.length || 0) +
                  (order.watermarkedProofUrl ? 1 : 0)}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('chat')}
              className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all whitespace-nowrap flex items-center gap-2 cursor-pointer ${
                activeTab === 'chat'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <MessageSquare className="w-4 h-4" />
              <span>Chat</span>
              {messages.length > 0 && (
                <span className="text-[11px] font-mono text-emerald-700 font-semibold">
                  {messages.length}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Prominent Persistent Revision Banner (Visible on non-Deliverables tabs; Deliverables tab renders it inline above the form) */}
        {isRevisionRequested && activeTab !== 'deliverables' && (
          <div className="mx-6 mt-4 p-3.5 bg-rose-50 border border-rose-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-xs font-bold text-rose-900 flex flex-wrap items-center gap-2">
                  <span>Revision Requested by Client</span>
                  {order.revisionRequestedAt && (
                    <span className="font-mono font-medium text-rose-700">
                      · {new Date(order.revisionRequestedAt).toLocaleString()}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-800 mt-0.5 break-words">{latestRevisionNote}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('deliverables')}
              className="px-3.5 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Go to Deliverables &amp; Proof
            </button>
          </div>
        )}

        {/* Feedback Banners */}
        {(feedbackError || feedbackSuccess || isCompleted) && (
          <div className="px-6 pt-4 space-y-2">
            {isCompleted && (
              <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl flex flex-wrap items-center justify-between gap-3 text-sm text-emerald-900">
                <div className="flex items-center gap-2.5">
                  <Lock className="w-4.5 h-4.5 text-emerald-700 shrink-0" />
                  <span>
                    <strong>Completed:</strong> Client accepted final delivery
                    {order.acceptedAt
                      ? ` on ${new Date(order.acceptedAt).toLocaleString()}`
                      : ''}
                    . Further revisions and edits are locked.
                  </span>
                </div>
                {latestDeliverable && (
                  <button
                    type="button"
                    onClick={handleDownloadAllDeliverables}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-2xs cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Last Deliverable</span>
                  </button>
                )}
              </div>
            )}

            {feedbackSuccess && (
              <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between gap-3 text-sm text-emerald-800 font-medium">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4.5 h-4.5 text-emerald-600 shrink-0" />
                  <span>{feedbackSuccess}</span>
                </div>
                <button
                  onClick={() => setFeedbackSuccess(null)}
                  className="text-xs font-bold text-emerald-700 hover:underline cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            {feedbackError && (
              <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl flex items-center justify-between gap-3 text-sm text-rose-800 font-medium">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4.5 h-4.5 text-rose-600 shrink-0" />
                  <span>{feedbackError}</span>
                </div>
                <button
                  onClick={() => setFeedbackError(null)}
                  className="text-xs font-bold text-rose-700 hover:underline cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
        )}

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* TAB 1: BRIEF & SPECS (Apple Minimalist Pure White Cards) */}
          {activeTab === 'brief' && (
            <div className="space-y-6">
              {/* Card 1: Client & Artwork Specs */}
              <div className="bg-white rounded-2xl border border-black/[0.06] p-6 shadow-xs space-y-6">
                {/* Client Summary Strip */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pb-5 border-b border-black/[0.05]">
                  <div>
                    <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Client Name</div>
                    <div className="text-sm font-semibold text-slate-900 mt-1 truncate">
                      {order.clientName}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Client Email</div>
                    <div className="flex items-center gap-1.5 text-sm font-mono text-slate-700 mt-1">
                      <span className="truncate">{order.clientEmail}</span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(order.clientEmail, 'email')}
                        className="p-1 text-slate-400 hover:text-slate-700 rounded transition-colors shrink-0 cursor-pointer"
                        title="Copy email"
                        aria-label="Copy client email"
                      >
                        {copiedField === 'email' ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Brief Title & Description */}
                <div className="space-y-4">
                  <div>
                    <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Brief Title</div>
                    <div className="text-base font-bold text-slate-900 mt-1">{order.designName}</div>
                  </div>

                  <div>
                    <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Brief Description</div>
                    <div className="text-sm text-slate-800 mt-1.5 whitespace-pre-wrap leading-relaxed bg-black/[0.02] p-4 rounded-xl border border-black/[0.04]">
                      {order.briefInstructions || 'No instructions provided.'}
                    </div>
                  </div>

                  <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-2">
                    <div>
                      <dt className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Number of Items</dt>
                      <dd className="text-sm font-mono font-semibold text-slate-900 mt-1">
                        {order.numberOfItems !== undefined ? order.numberOfItems : 'Not specified'}
                      </dd>
                    </div>

                    <div>
                      <dt className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Artwork Complexity</dt>
                      <dd className="text-sm font-semibold text-slate-900 mt-1">
                        {order.artworkComplexity || 'Not specified'}
                      </dd>
                    </div>

                    <div>
                      <dt className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Delivery Time</dt>
                      <dd className="text-sm font-medium text-slate-900 mt-1">
                        {order.turnaroundUrgency || 'Not specified'}
                      </dd>
                    </div>

                    <div>
                      <dt className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Number of Revisions</dt>
                      <dd className="text-sm font-mono font-medium text-slate-900 mt-1">
                        {order.numberOfRevisions !== undefined
                          ? order.numberOfRevisions
                          : 'Not specified'}
                      </dd>
                    </div>

                    <div>
                      <dt className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Payment Amount</dt>
                      <dd className="text-sm font-mono font-bold text-emerald-700 mt-1">
                        ${(order.quoteAmount || 0).toFixed(2)} USD
                      </dd>
                    </div>

                    <div className="sm:col-span-2 lg:col-span-3">
                      <dt className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Payment Link</dt>
                      <dd className="text-sm font-mono text-slate-800 mt-1 truncate">
                        {order.paymentLink && isSafeExternalUrl(order.paymentLink) ? (
                          <a
                            href={order.paymentLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-emerald-700 hover:underline inline-flex items-center gap-1"
                          >
                            <span className="truncate">{order.paymentLink}</span>
                            <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                          </a>
                        ) : order.paymentLink ? (
                          <span className="text-rose-600 text-xs">Invalid payment URL</span>
                        ) : (
                          'Not provided'
                        )}
                      </dd>
                    </div>
                  </dl>
                </div>
              </div>

              {/* Card 2: Reference Files */}
              <div className="bg-white rounded-2xl border border-black/[0.06] p-6 shadow-xs space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Reference Artwork ({order.referenceFiles?.length || 0})
                  </h3>
                  {(order.referenceFiles || []).filter(isReferenceFileAccessible).length > 1 && (
                    <button
                      type="button"
                      onClick={handleDownloadAllReferences}
                      disabled={downloadingAllRefs}
                      className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                    >
                      {downloadingAllRefs ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>Download All</span>
                    </button>
                  )}
                </div>

                {!order.referenceFiles || order.referenceFiles.length === 0 ? (
                  <p className="text-sm text-slate-400">
                    No reference files attached to this brief.
                  </p>
                ) : (
                  <div className="divide-y divide-black/[0.05] border border-black/[0.06] rounded-xl bg-white overflow-hidden">
                    {order.referenceFiles.map((file) => {
                      const safeUrl = isSafeExternalUrl(file.url);
                      const isSupabaseUrl = Boolean(extractSupabaseStorageLocation(file.url));
                      const canAccess = isReferenceFileAccessible(file);
                      const canPreview =
                        canAccess &&
                        (isImageFile(file.name, file.fileType) ||
                          isPdfFile(file.name, file.fileType));
                      const actionKey = file.id || file.storagePath || file.url || file.name;
                      const isPreviewLoading =
                        busyFileAction?.key === actionKey && busyFileAction.type === 'preview';
                      const isDownloadLoading =
                        busyFileAction?.key === actionKey && busyFileAction.type === 'download';

                      return (
                        <div
                          key={file.id}
                          className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 px-4 py-3 hover:bg-black/[0.02] transition-colors"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <FileText className="w-4 h-4 text-emerald-700 shrink-0" />
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-slate-900 truncate">
                                {file.name}
                              </div>
                              <div className="text-xs text-slate-400">
                                {file.fileSize || 'File'} · {file.fileType || 'Artwork'}
                              </div>
                            </div>
                          </div>

                          {canAccess ? (
                            <div className="flex items-center gap-2 shrink-0">
                              {canPreview && (
                                <button
                                  type="button"
                                  disabled={Boolean(busyFileAction)}
                                  onClick={() =>
                                    openAuthorizedPreview(file, STORAGE_BUCKET_BRIEF_REFERENCES)
                                  }
                                  className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                                >
                                  {isPreviewLoading ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Eye className="w-3.5 h-3.5" />
                                  )}
                                  <span>Preview</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={Boolean(busyFileAction)}
                                onClick={() =>
                                  downloadAuthorizedFile(file, STORAGE_BUCKET_BRIEF_REFERENCES)
                                }
                                className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                              >
                                {isDownloadLoading ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Download className="w-3.5 h-3.5" />
                                )}
                                <span>Download</span>
                              </button>
                              {safeUrl && !isSupabaseUrl && (
                                <a
                                  href={file.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title="Open external link in new tab"
                                  className="inline-flex items-center justify-center p-1.5 text-slate-500 hover:text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </a>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-rose-600 font-medium">Invalid URL</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {previewFile && (previewFile.isBlobUrl || isSafePreviewUrl(previewFile.url)) && (
                  <div className="mt-3 p-4 bg-black/[0.02] border border-black/[0.06] rounded-xl space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-mono font-semibold text-slate-800 truncate">
                        Preview: {previewFile.name}
                      </span>
                      <div className="flex items-center gap-3 shrink-0">
                        {previewFile.sourceFile && (
                          <button
                            type="button"
                            onClick={() =>
                              downloadAuthorizedFile(
                                previewFile.sourceFile!,
                                previewFile.sourceBucket || STORAGE_BUCKET_BRIEF_REFERENCES
                              )
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={closePreview}
                          className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                        >
                          Close
                        </button>
                      </div>
                    </div>
                    {previewFile.loadError ? (
                      <div className="bg-white border border-black/[0.06] rounded-lg p-6 text-center space-y-2">
                        <p className="text-xs text-slate-500">
                          Inline preview could not be rendered for this file format.
                        </p>
                        {previewFile.sourceFile && (
                          <button
                            type="button"
                            onClick={() =>
                              downloadAuthorizedFile(
                                previewFile.sourceFile!,
                                previewFile.sourceBucket || STORAGE_BUCKET_BRIEF_REFERENCES
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-black rounded-lg transition-colors cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download {previewFile.name}</span>
                          </button>
                        )}
                      </div>
                    ) : isPdfFile(previewFile.name, previewFile.fileType) ? (
                      <iframe
                        src={previewFile.url}
                        title={previewFile.name}
                        className="w-full h-80 rounded-lg border border-black/[0.08] bg-white"
                      />
                    ) : (
                      <div className="bg-white border border-black/[0.06] rounded-lg p-3 flex justify-center">
                        <img
                          src={previewFile.url}
                          alt={previewFile.name}
                          onError={() =>
                            setPreviewFile((prev) => (prev ? { ...prev, loadError: true } : prev))
                          }
                          className="max-h-80 object-contain rounded"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Card 3: Deliverables & Proof Quick Summary */}
              <div className="bg-white rounded-2xl border border-black/[0.06] p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-slate-900">Deliverables &amp; Proof</h3>
                  <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-2">
                    <span>
                      Watermarked Proof: {order.watermarkedProofUrl ? 'Attached' : 'Not set'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      Final Print-Ready URLs: {order.finalPrintReadyUrls?.length || 0}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Status: {order.status === 'Delivered' ? 'Ready for Review (Delivered)' : order.status}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('deliverables')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FileCheck className="w-3.5 h-3.5" />
                  <span>Manage Deliverables &amp; Proof</span>
                </button>
              </div>

              {/* Card 4: Internal Production Notes */}
              <div className="bg-white rounded-2xl border border-black/[0.06] p-6 shadow-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor={`admin-notes-${order.id}`}
                    className="text-xs font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5"
                  >
                    <Edit3 className="w-3.5 h-3.5 text-slate-400" />
                    <span>Internal Production Notes</span>
                  </label>
                  <span className="text-[11px] text-slate-400">
                    Private pre-press notes — never shown to clients
                  </span>
                </div>
                <textarea
                  id={`admin-notes-${order.id}`}
                  value={adminNotes}
                  onChange={(e) => setAdminNotes(e.target.value)}
                  rows={2}
                  placeholder="e.g. Underbase choked 1pt. Yellow mesh 230, White 156..."
                  className="w-full px-4 py-3 text-sm bg-black/[0.02] border border-black/[0.06] rounded-xl text-slate-900 focus:bg-white focus:outline-none focus:ring-4 focus:ring-black/[0.04] font-mono transition-all"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleSaveNotes}
                    disabled={isSavingNotes}
                    className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl transition-all disabled:opacity-50 cursor-pointer shadow-xs"
                  >
                    {isSavingNotes ? 'Saving...' : 'Save Notes'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: DEDICATED PAYMENT MANAGEMENT (Apple-style Minimalist UI) */}
          {activeTab === 'payment' && (
            <div className="max-w-3xl mx-auto space-y-6">
              <div className="bg-white/90 backdrop-blur-md border border-slate-200/80 rounded-3xl p-8 shadow-sm space-y-8">
                {/* Header & Status */}
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-6">
                  <div>
                    <h3 className="text-xl font-semibold tracking-tight text-slate-900">Payment Management</h3>
                    <p className="text-sm text-slate-500 mt-1">
                      Configure fee, verified HTTPS link, and manual verification for{' '}
                      <span className="font-mono font-semibold text-slate-800">{order.orderNumber}</span>.
                    </p>
                  </div>
                  <span
                    className={`text-xs px-3.5 py-1.5 rounded-full font-semibold border ${paymentMeta.textColor} ${paymentMeta.bgColor} ${paymentMeta.borderColor}`}
                  >
                    {paymentMeta.label}
                  </span>
                </div>

                {/* Top Compact Status Strip */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="p-4 bg-slate-50/70 border border-slate-200/60 rounded-2xl">
                    <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                      Payment Status
                    </div>
                    <div className="text-sm font-semibold text-slate-900 mt-1">{paymentMeta.label}</div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      Fee: {formatCurrency(order.quoteAmount, order.currency || 'USD')}
                    </div>
                  </div>

                  <div className="p-4 bg-slate-50/70 border border-slate-200/60 rounded-2xl">
                    <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                      Request Date
                    </div>
                    <div className="text-sm font-semibold text-slate-900 mt-1 truncate">
                      {order.paymentRequestedAt
                        ? new Date(order.paymentRequestedAt).toLocaleString()
                        : 'Not requested'}
                    </div>
                    {order.paymentRequestedBy && (
                      <div className="text-xs text-slate-400 mt-0.5 truncate">
                        By {order.paymentRequestedBy}
                      </div>
                    )}
                  </div>

                  <div className="p-4 bg-slate-50/70 border border-slate-200/60 rounded-2xl">
                    <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                      Verification Date
                    </div>
                    <div className="text-sm font-semibold text-slate-900 mt-1 truncate">
                      {order.paymentVerifiedAt
                        ? new Date(order.paymentVerifiedAt).toLocaleString()
                        : 'Awaiting verification'}
                    </div>
                    {order.paymentVerifiedBy && (
                      <div className="text-xs text-emerald-700 font-medium mt-0.5 truncate">
                        Verified by {order.paymentVerifiedBy}
                      </div>
                    )}
                  </div>
                </div>

                {/* Client Payment Confirmation Notice */}
                {order.clientPaymentConfirmedAt &&
                  order.paymentStatus !== 'Paid' &&
                  order.paymentStatus !== 'Waived' && (
                    <div className="p-5 bg-amber-50/80 border border-amber-200/80 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                        <div className="text-xs text-amber-950">
                          <div className="font-bold text-sm">Client Payment Confirmation Submitted</div>
                          <p className="mt-0.5 leading-relaxed text-amber-900">
                            Submitted on{' '}
                            <span className="font-mono font-semibold">
                              {new Date(order.clientPaymentConfirmedAt).toLocaleString()}
                            </span>
                            {order.clientPaymentReference
                              ? ` · Ref: ${order.clientPaymentReference}`
                              : ''}
                            . Confirm receipt before verifying.
                          </p>
                        </div>
                      </div>
                      {!isCompleted && order.quoteAmount > 0 && (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={handleVerifyPaymentClick}
                          className="px-4 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
                        >
                          Verify Payment Now
                        </button>
                      )}
                    </div>
                  )}

                {/* Payment Request Form */}
                <form onSubmit={handleRequestPaymentClick} className="space-y-6">
                  {/* Clean 2-Column Grid for Project Fee & Currency */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
                        Project Fee *
                      </label>
                      <div className="relative">
                        <DollarSign className="absolute left-4 top-1/2 -translate-y-1/2 w-4.5 h-4.5 text-slate-400" />
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          required
                          disabled={isCompleted}
                          value={projectFee}
                          onChange={(e) => setProjectFee(e.target.value)}
                          className="w-full pl-10 pr-4 py-3 text-base font-mono font-bold bg-slate-50/50 border border-slate-200 rounded-2xl text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-500/10 transition-all disabled:bg-slate-100"
                          placeholder="0.00"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
                        Currency *
                      </label>
                      <select
                        value={currency}
                        disabled={isCompleted}
                        onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                        className="w-full px-4 py-3 text-sm font-semibold bg-slate-50/50 border border-slate-200 rounded-2xl text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-500/10 transition-all disabled:bg-slate-100"
                      >
                        {SUPPORTED_CURRENCIES.map((c) => (
                          <option key={c} value={c}>
                            {c} ({CURRENCY_SYMBOLS[c]})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* External Payment Link */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
                      External Payment Link (HTTPS URL)
                    </label>
                    <div className="flex gap-2.5">
                      <input
                        type="url"
                        disabled={isCompleted}
                        value={paymentLink}
                        onChange={(e) => setPaymentLink(e.target.value)}
                        placeholder="https://buy.stripe.com/..."
                        className="flex-1 px-4 py-3 text-sm font-mono bg-slate-50/50 border border-slate-200 rounded-2xl text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-500/10 transition-all disabled:bg-slate-100"
                      />
                      {isValidHttpsUrl(paymentLink) && (
                        <a
                          href={paymentLink.trim()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-4 py-3 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-2xl transition-colors shrink-0"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Test Link</span>
                        </a>
                      )}
                    </div>
                    {paymentLink.trim() && !isValidHttpsUrl(paymentLink) && (
                      <p className="text-xs text-rose-600 font-medium mt-1.5">
                        Payment link must start with https:// and have a valid domain.
                      </p>
                    )}
                  </div>

                  {/* Combined Client Note & Payment Instructions */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
                      Client Note &amp; Payment Instructions
                    </label>
                    <textarea
                      value={reviewNotes}
                      disabled={isCompleted}
                      onChange={(e) => {
                        setReviewNotes(e.target.value);
                        setPaymentInstructions(e.target.value);
                      }}
                      rows={3}
                      placeholder="e.g. Brief reviewed and approved for production. Please complete checkout via the payment link above."
                      className="w-full p-4 text-sm bg-slate-50/50 border border-slate-200 rounded-2xl text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-500/10 transition-all disabled:bg-slate-100 leading-relaxed"
                    />
                  </div>

                  {/* Delivery Time & Number of Revisions Row */}
                  <div className="p-5 bg-slate-50/60 border border-slate-200/70 rounded-2xl space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-2">
                          <span>Delivery &amp; Revisions Allowance</span>
                          {isPaymentVerified && !order.deliveryRevisionsUnlocked && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 bg-white border border-slate-200 px-2 py-0.5 rounded">
                              <Lock className="w-3 h-3 text-slate-400" />
                              <span>Locked</span>
                            </span>
                          )}
                          {isPaymentVerified && order.deliveryRevisionsUnlocked && !isCompleted && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                              <Unlock className="w-3 h-3 text-amber-600" />
                              <span>Unlocked</span>
                            </span>
                          )}
                        </h4>
                      </div>

                      <div className="flex items-center gap-2">
                        {!isDeliveryRevisionsLocked &&
                          (hasDeliveryRevisionsChanges ||
                            (isPaymentVerified && order.deliveryRevisionsUnlocked)) && (
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={handleSaveDeliveryAndRevisions}
                              className="px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl transition-colors cursor-pointer"
                            >
                              {isPaymentVerified ? 'Save & Lock' : 'Save Changes'}
                            </button>
                        )}
                        {isPaymentVerified && !isCompleted && !order.deliveryRevisionsUnlocked && canReopenDeliveryRevisions && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => setConfirmAction({ type: 'reopen_delivery_revisions' })}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-xl transition-colors cursor-pointer"
                          >
                            <Unlock className="w-3.5 h-3.5" />
                            <span>Reopen</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                          Delivery Time
                        </label>
                        <input
                          type="text"
                          maxLength={64}
                          list={`payment-delivery-presets-${order.id}`}
                          disabled={isDeliveryRevisionsLocked || actionBusy}
                          value={deliveryTime}
                          onChange={(e) => setDeliveryTime(e.target.value)}
                          placeholder="e.g. Standard (24-48h)"
                          className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-400"
                        />
                        <datalist id={`payment-delivery-presets-${order.id}`}>
                          {TURNAROUND_OPTIONS.map((opt) => (
                            <option key={opt} value={opt} />
                          ))}
                        </datalist>
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                          Number of Revisions
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="1"
                          disabled={isDeliveryRevisionsLocked || actionBusy}
                          value={revisionsCount}
                          onChange={(e) => setRevisionsCount(e.target.value)}
                          placeholder="2"
                          className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-400"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Primary Actions */}
                  <div className="pt-2 flex flex-wrap items-center justify-between gap-4">
                    <button
                      type="submit"
                      disabled={actionBusy || isCompleted}
                      className="flex items-center gap-2 px-6 py-3 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-2xl transition-all shadow-sm hover:shadow disabled:opacity-50 cursor-pointer"
                    >
                      <Send className="w-4 h-4" />
                      <span>Update &amp; Move to Payment Pending</span>
                    </button>

                    {order.paymentStatus !== 'Paid' && !isCompleted && (
                      <button
                        type="button"
                        disabled={actionBusy || order.quoteAmount <= 0}
                        onClick={handleVerifyPaymentClick}
                        className="flex items-center gap-2 px-6 py-3 text-sm font-bold text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded-2xl transition-all shadow-2xs disabled:opacity-50 cursor-pointer"
                      >
                        <ShieldCheck className="w-4.5 h-4.5 text-emerald-700" />
                        <span>Verify Payment</span>
                      </button>
                    )}
                  </div>
                </form>

                {/* Verified Status Banner (if paid) */}
                {order.paymentStatus === 'Paid' && (
                  <div className="p-4 bg-emerald-50 border border-emerald-200/80 rounded-2xl flex items-start gap-3">
                    <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                    <div className="text-sm text-emerald-900">
                      <div className="font-bold">Payment Verified Manually by Admin</div>
                      <p className="text-xs text-emerald-800 mt-0.5">
                        Confirmed {formatCurrency(order.quoteAmount, order.currency || 'USD')}
                        {order.paymentReference ? ` · Ref: ${order.paymentReference}` : ''}
                        {order.paymentVerifiedAt
                          ? ` · Verified ${new Date(order.paymentVerifiedAt).toLocaleString()}`
                          : ''}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: FIVERR-STYLE UNIFIED DELIVERABLES & PROOF */}
          {activeTab === 'deliverables' && (
            <div className="max-w-3xl mx-auto space-y-6">
              {/* Client Revision Note (Shown directly above delivery form when revision requested) */}
              {isRevisionRequested && (
                <div className="p-5 bg-rose-50/90 border border-rose-200/80 rounded-2xl space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-rose-900 uppercase tracking-wider flex items-center gap-2">
                      <RefreshCw className="w-3.5 h-3.5 text-rose-600" />
                      <span>Latest Revision Request</span>
                    </div>
                    {order.revisionRequestedAt && (
                      <span className="text-[11px] font-mono text-rose-700">
                        {new Date(order.revisionRequestedAt).toLocaleString()}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-rose-950 leading-relaxed whitespace-pre-wrap">
                    {latestRevisionNote}
                  </p>
                </div>
              )}

              {/* Unified Delivery Box */}
              {!isCompleted && (
                <form
                  onSubmit={handleDeliverSubmit}
                  className="bg-white rounded-2xl border border-black/[0.06] p-6 shadow-xs space-y-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-black/[0.05]">
                    <div>
                      <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                        <FileCheck className="w-4.5 h-4.5 text-emerald-600" />
                        <span>{isRevisionRequested ? 'Deliver Revised Work' : 'Deliver Work'}</span>
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Upload or attach project files together. The 1st image automatically becomes the client preview.
                      </p>
                    </div>
                    <span className="text-xs font-medium text-slate-500">
                      {STATUS_CONFIG[order.status]?.displayLabel || order.status}
                    </span>
                  </div>

                  {!isDeliveryPaymentCleared && (
                    <div className="p-4 bg-amber-50/90 border border-amber-200/80 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-2.5 text-xs text-amber-950">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <span>
                          Verify or waive payment before delivering final artwork files.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveTab('payment')}
                        className="px-3.5 py-1.5 text-xs font-semibold text-amber-950 bg-white hover:bg-amber-100 border border-amber-300 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Go to Payment Tab
                      </button>
                    </div>
                  )}

                  {/* Single Multi-File Upload & Link Dropzone */}
                  <div className="space-y-3">
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (!isDelivering && isDeliveryPaymentCleared) setIsDraggingFiles(true);
                      }}
                      onDragLeave={() => setIsDraggingFiles(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setIsDraggingFiles(false);
                        if (!isDelivering && isDeliveryPaymentCleared && e.dataTransfer.files?.length) {
                          handleAddDeliveryFiles(e.dataTransfer.files);
                        }
                      }}
                      onClick={() => {
                        if (!isDelivering && isDeliveryPaymentCleared) {
                          deliveryFilesInputRef.current?.click();
                        }
                      }}
                      className={`flex flex-col items-center justify-center gap-2.5 p-7 rounded-2xl border border-dashed transition-all select-none ${
                        !isDeliveryPaymentCleared
                          ? 'border-black/[0.08] bg-slate-100/70 opacity-60 cursor-not-allowed'
                          : isDraggingFiles
                          ? 'border-emerald-500 bg-emerald-50/60 cursor-pointer'
                          : 'border-black/[0.14] bg-[#F5F5F7]/60 hover:bg-[#F5F5F7] hover:border-black/25 cursor-pointer'
                      }`}
                    >
                      <div className="w-10 h-10 rounded-full bg-white border border-black/[0.06] shadow-2xs flex items-center justify-center">
                        <Upload className="w-4.5 h-4.5 text-slate-700" />
                      </div>
                      <div className="text-center space-y-1">
                        <div className="text-sm font-semibold text-slate-900">
                          Drop project files here or click to browse
                        </div>
                        <div className="text-xs text-slate-500">
                          AI, EPS, PDF, PNG, JPG, SVG, DST, ZIP · Multiple files supported
                        </div>
                      </div>
                      <input
                        ref={deliveryFilesInputRef}
                        type="file"
                        multiple
                        accept=".ai,.eps,.pdf,.png,.jpg,.jpeg,.svg,.dst,.zip,image/*,application/pdf"
                        disabled={isDelivering || !isDeliveryPaymentCleared}
                        className="hidden"
                        onChange={(e) => {
                          if (e.target.files?.length) {
                            handleAddDeliveryFiles(e.target.files);
                          }
                          e.target.value = '';
                        }}
                      />
                    </div>

                    {/* Compact External Link Attachment Toggle */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={isDelivering || !isDeliveryPaymentCleared}
                        onClick={() => setShowLinkInput((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>{showLinkInput ? 'Hide HTTPS link input' : '+ Attach HTTPS file link'}</span>
                      </button>
                      {(queuedFiles.length > 0 || queuedLinks.length > 0) && (
                        <span className="text-xs text-slate-400 font-mono">
                          {queuedFiles.length + queuedLinks.length} ready to deliver
                        </span>
                      )}
                    </div>

                    {showLinkInput && (
                      <div className="flex gap-2">
                        <input
                          type="url"
                          disabled={isDelivering}
                          value={linkInput}
                          onChange={(e) => setLinkInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddDeliveryLink();
                            }
                          }}
                          placeholder="https://..."
                          className="flex-1 px-3.5 py-2 text-xs font-mono bg-[#F5F5F7]/70 border border-black/[0.08] rounded-xl text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-black/10 transition-all"
                        />
                        <button
                          type="button"
                          disabled={isDelivering || !linkInput.trim()}
                          onClick={handleAddDeliveryLink}
                          className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-black rounded-xl transition-colors disabled:opacity-40 cursor-pointer"
                        >
                          Attach
                        </button>
                      </div>
                    )}

                    {/* Queued Files & Links Preview */}
                    {(queuedFiles.length > 0 || queuedLinks.length > 0) && (
                      <div className="divide-y divide-black/[0.04] border border-black/[0.06] rounded-xl bg-[#F5F5F7]/40 overflow-hidden">
                        {queuedFiles.map((file, idx) => {
                          const isPrimaryPreview = firstQueuedImageKey === `file:${idx}`;
                          const pct = deliveryUploadProgress[idx];
                          return (
                            <div
                              key={`${file.name}-${file.size}-${idx}`}
                              className="px-3.5 py-2.5 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-3">
                                <div className="min-w-0 flex items-center gap-2.5">
                                  <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="text-xs font-semibold text-slate-900 font-mono truncate">
                                        {file.name}
                                      </span>
                                      {isPrimaryPreview && (
                                        <span className="text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200/80 px-2 py-0.5 rounded-full">
                                          Client Preview
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-slate-500">
                                      {inferDeliverableFileType(file.name)} · {formatFileSize(file.size)}
                                    </div>
                                  </div>
                                </div>
                                {!isDelivering ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setQueuedFiles((prev) => prev.filter((_, i) => i !== idx))
                                    }
                                    className="p-1 text-slate-400 hover:text-rose-600 rounded-lg transition-colors cursor-pointer shrink-0"
                                    aria-label={`Remove ${file.name}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                ) : (
                                  <span className="text-xs font-mono text-slate-600 tabular-nums shrink-0">
                                    {pct ?? 0}%
                                  </span>
                                )}
                              </div>
                              {isDelivering && pct !== undefined && (
                                <div className="h-1 bg-black/[0.06] rounded-full overflow-hidden">
                                  <div
                                    className="h-full bg-emerald-600 transition-all rounded-full"
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}

                        {queuedLinks.map((url, idx) => {
                          const inferredName = inferDeliverableFileNameFromUrl(
                            url,
                            `deliverable_${idx + 1}`
                          );
                          const isPrimaryPreview = firstQueuedImageKey === `link:${idx}`;
                          return (
                            <div
                              key={`${url}-${idx}`}
                              className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                            >
                              <div className="min-w-0 flex items-center gap-2.5">
                                <Link2 className="w-4 h-4 text-slate-500 shrink-0" />
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-xs font-semibold text-slate-900 font-mono truncate">
                                      {inferredName}
                                    </span>
                                    {isPrimaryPreview && (
                                      <span className="text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200/80 px-2 py-0.5 rounded-full">
                                        Client Preview
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-slate-500 font-mono truncate">
                                    {url}
                                  </div>
                                </div>
                              </div>
                              {!isDelivering && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setQueuedLinks((prev) => prev.filter((_, i) => i !== idx))
                                  }
                                  className="p-1 text-slate-400 hover:text-rose-600 rounded-lg transition-colors cursor-pointer shrink-0"
                                  aria-label={`Remove ${inferredName}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Concise Delivery Message */}
                  <div>
                    <label
                      htmlFor={`delivery-message-${order.id}`}
                      className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2"
                    >
                      Delivery Message
                    </label>
                    <textarea
                      id={`delivery-message-${order.id}`}
                      rows={3}
                      disabled={isDelivering}
                      value={deliveryMessage}
                      onChange={(e) => setDeliveryMessage(e.target.value)}
                      placeholder={
                        isRevisionRequested
                          ? 'Summarize the updates made for this revision...'
                          : 'Add a short note for the client about the delivered files...'
                      }
                      className="w-full px-4 py-3 text-sm bg-[#F5F5F7]/60 border border-black/[0.08] rounded-2xl text-slate-900 focus:bg-white focus:outline-none focus:ring-4 focus:ring-black/[0.04] transition-all leading-relaxed disabled:bg-slate-100"
                    />
                  </div>

                  {/* Dynamic Primary Delivery CTA */}
                  <div className="pt-1 flex justify-end">
                    <button
                      type="submit"
                      disabled={isDelivering || !isDeliveryPaymentCleared}
                      className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-2xl transition-all shadow-xs disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Send className="w-4 h-4" />
                      <span>
                        {isDelivering
                          ? 'Delivering...'
                          : isRevisionRequested
                          ? 'Deliver Again'
                          : 'Deliver Now'}
                      </span>
                    </button>
                  </div>
                </form>
              )}

              {/* Minimal Past Deliveries List */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                      Past Deliveries ({order.deliverables?.length || 0})
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Only the last delivered file is unlocked for client download after order acceptance.
                    </p>
                  </div>
                  {latestDeliverable && (
                    <button
                      type="button"
                      onClick={handleDownloadAllDeliverables}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-black/[0.06] rounded-xl transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Latest</span>
                    </button>
                  )}
                </div>

                {(!order.deliverables || order.deliverables.length === 0) ? (
                  <div className="p-8 text-center text-xs text-slate-400 bg-white rounded-2xl border border-black/[0.06]">
                    No deliveries yet.
                  </div>
                ) : (
                  <div className="bg-white border border-black/[0.06] rounded-2xl divide-y divide-black/[0.05] overflow-hidden shadow-xs">
                    {[...order.deliverables].reverse().map((deliv) => {
                      const validUrl = isSafeExternalUrl(deliv.url);
                      const canAccessDeliv =
                        validUrl ||
                        isValidOrderStoragePath(deliv.storagePath) ||
                        Boolean(extractSupabaseStorageLocation(deliv.url));
                      const canPreview =
                        canAccessDeliv &&
                        (isImageFile(deliv.name, deliv.fileType) ||
                          isPdfFile(deliv.name, deliv.fileType));
                      const isProofMatch =
                        validUrl &&
                        (deliv.url === order.proofUrl || deliv.url === order.watermarkedProofUrl);
                      const isLatestClientDownload = latestDeliverable?.id === deliv.id;
                      return (
                        <div
                          key={deliv.id}
                          className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-black/[0.015] transition-colors"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-8 h-8 rounded-xl bg-black/[0.04] flex items-center justify-center text-slate-800 font-semibold text-xs shrink-0 font-mono">
                              v{deliv.version}
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-semibold text-slate-900 truncate font-mono">
                                  {deliv.name}
                                </span>
                                {isLatestClientDownload ? (
                                  <span className="text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200/70 px-2 py-0.5 rounded-full">
                                    Client Download (Last Delivered)
                                  </span>
                                ) : (
                                  <span className="text-[11px] font-medium text-slate-500 bg-slate-100 border border-slate-200/70 px-2 py-0.5 rounded-full">
                                    Superseded
                                  </span>
                                )}
                                {isProofMatch && (
                                  <span className="text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200/70 px-2 py-0.5 rounded-full">
                                    Preview
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                                <span>{deliv.fileType}</span>
                                <span>·</span>
                                <span className="font-mono">{deliv.fileSize}</span>
                                <span>·</span>
                                <span>{new Date(deliv.uploadedAt).toLocaleDateString()}</span>
                              </div>
                              {deliv.notes && (
                                <p className="text-xs text-slate-600 mt-1 line-clamp-2">
                                  {deliv.notes}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {canPreview && (
                              <button
                                type="button"
                                onClick={() => openAuthorizedPreview(deliv)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-black/[0.04] hover:bg-black/[0.08] rounded-xl transition-colors cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Preview</span>
                              </button>
                            )}
                            {(validUrl || isValidOrderStoragePath(deliv.storagePath)) && (
                              <button
                                type="button"
                                onClick={() => downloadAdminDeliverable(deliv)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-black rounded-xl transition-colors cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>Download</span>
                              </button>
                            )}
                            {!isCompleted && (
                              <label
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-xl border border-black/[0.08] transition-colors cursor-pointer ${
                                  replacingDeliverableId === deliv.id
                                    ? 'text-emerald-700 bg-emerald-50 opacity-70'
                                    : 'text-slate-700 bg-white hover:bg-slate-50'
                                }`}
                                title="Replace deliverable file"
                              >
                                <RefreshCw
                                  className={`w-3.5 h-3.5 ${
                                    replacingDeliverableId === deliv.id ? 'animate-spin' : ''
                                  }`}
                                />
                                <span>
                                  {replacingDeliverableId === deliv.id ? 'Replacing...' : 'Replace'}
                                </span>
                                <input
                                  type="file"
                                  disabled={replacingDeliverableId !== null}
                                  className="hidden"
                                  onChange={(e) => {
                                    const picked = e.target.files?.[0];
                                    if (picked) {
                                      void handleReplaceDeliverableFile(deliv.id, picked);
                                    }
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                            )}
                            {!isCompleted && (
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmAction({ type: 'remove_deliverable', deliverable: deliv })
                                }
                                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                                title="Remove deliverable"
                                aria-label={`Remove ${deliv.name}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Inline File Preview Drawer */}
              {previewFile && (previewFile.isBlobUrl || isSafePreviewUrl(previewFile.url)) && (
                <div className="p-5 bg-white border border-black/[0.06] rounded-2xl shadow-xs space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs font-semibold text-slate-900 font-mono truncate">
                      Preview: {previewFile.name}
                    </span>
                    <div className="flex items-center gap-3 shrink-0">
                      {previewFile.sourceFile && (
                        <button
                          type="button"
                          onClick={() =>
                            downloadAuthorizedFile(
                              previewFile.sourceFile!,
                              previewFile.sourceBucket || STORAGE_BUCKET_DELIVERABLES
                            )
                          }
                          className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-800 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={closePreview}
                        className="text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer transition-colors"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                  {previewFile.loadError ? (
                    <div className="bg-[#F5F5F7]/40 border border-black/[0.06] rounded-xl p-6 text-center space-y-2">
                      <p className="text-xs text-slate-500">
                        Inline preview could not be rendered for this file format.
                      </p>
                      {previewFile.sourceFile && (
                        <button
                          type="button"
                          onClick={() =>
                            downloadAuthorizedFile(
                              previewFile.sourceFile!,
                              previewFile.sourceBucket || STORAGE_BUCKET_DELIVERABLES
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-black rounded-lg transition-colors cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download {previewFile.name}</span>
                        </button>
                      )}
                    </div>
                  ) : isPdfFile(previewFile.name, previewFile.fileType) ? (
                    <iframe
                      src={previewFile.url}
                      title={previewFile.name}
                      className="w-full h-96 rounded-xl border border-black/[0.06] bg-white"
                    />
                  ) : (
                    <div className="bg-[#F5F5F7]/40 border border-black/[0.06] rounded-xl p-4 flex justify-center">
                      <img
                        src={previewFile.url}
                        alt={previewFile.name}
                        onError={() =>
                          setPreviewFile((prev) => (prev ? { ...prev, loadError: true } : prev))
                        }
                        className="max-h-96 object-contain rounded-lg"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 5: CLIENT CHAT */}
          {activeTab === 'chat' && (
            <div className="flex flex-col h-[520px] bg-white border border-black/[0.06] rounded-2xl overflow-hidden shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
              <div className="px-5 py-3.5 bg-white border-b border-black/[0.06] flex items-center justify-between text-xs">
                <div className="flex items-center gap-2.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                  <span className="font-semibold text-[#1D1D1F]">Order Chat: {order.clientName}</span>
                  <span className="text-[#86868B]">({order.clientEmail})</span>
                </div>
                <div className="text-[11px] text-[#86868B] font-medium">Real-time Supabase</div>
              </div>

              <div className="flex-1 p-5 overflow-y-auto space-y-3 bg-[#F5F5F7]/40">
                {messagesError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{messagesError}</span>
                  </div>
                )}
                {messagesLoading ? (
                  <div className="py-12 text-center text-xs text-[#86868B]">Loading chat thread...</div>
                ) : messages.length === 0 ? (
                  <div className="py-16 text-center text-xs text-[#86868B] space-y-2">
                    <MessageSquare className="w-7 h-7 mx-auto text-black/20" />
                    <p className="font-medium text-[#1D1D1F]">No messages in this order thread yet.</p>
                    <p className="text-[11px] text-[#86868B]">
                      Send an artwork update or specification question below.
                    </p>
                  </div>
                ) : (
                  messages.map((m) => {
                    const isAdminMsg = m.senderRole === 'admin';
                    const parsedDate = new Date(m.createdAt);
                    const formattedTime = Number.isNaN(parsedDate.getTime())
                      ? ''
                      : parsedDate.toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        });
                    const hasAttachments = Array.isArray(m.attachments) && m.attachments.length > 0;
                    return (
                      <div
                        key={m.id}
                        className={`flex flex-col max-w-[80%] ${
                          isAdminMsg ? 'ml-auto items-end' : 'mr-auto items-start'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-[11px] text-[#86868B] mb-1 font-medium">
                          <span className={isAdminMsg ? 'text-[#1D1D1F]' : 'text-[#86868B]'}>
                            {isAdminMsg ? 'Studio Admin' : m.senderName}
                          </span>
                          {formattedTime && (
                            <>
                              <span>·</span>
                              <span>{formattedTime}</span>
                            </>
                          )}
                        </div>
                        <div
                          className={`p-3.5 rounded-2xl text-xs leading-relaxed whitespace-pre-wrap shadow-xs space-y-2 ${
                            isAdminMsg
                              ? 'bg-[#1D1D1F] text-white rounded-tr-xs'
                              : 'bg-white text-[#1D1D1F] border border-black/[0.06] rounded-tl-xs'
                          }`}
                        >
                          {m.content ? (
                            <div>{m.content}</div>
                          ) : !hasAttachments ? (
                            <div className={isAdminMsg ? 'text-white/60 italic text-xs' : 'text-[#86868B] italic text-xs'}>
                              (Empty message)
                            </div>
                          ) : null}
                          {hasAttachments && (
                            <div className="space-y-1 pt-1">
                              {m.attachments!.map((att, idx) => {
                                const canDownloadAtt =
                                  (att.url &&
                                    (isSafeExternalUrl(att.url) ||
                                      isSafeDataPreviewUrl(att.url) ||
                                      Boolean(extractSupabaseStorageLocation(att.url)))) ||
                                  isValidReferenceStoragePath(att.storagePath);
                                return canDownloadAtt ? (
                                  <button
                                    key={`${m.id}_att_${idx}`}
                                    type="button"
                                    onClick={() =>
                                      downloadAuthorizedFile(
                                        {
                                          id: `${m.id}_att_${idx}`,
                                          name: att.name,
                                          url: att.url || '',
                                          storagePath: att.storagePath,
                                        },
                                        STORAGE_BUCKET_BRIEF_REFERENCES
                                      )
                                    }
                                    className={`flex items-center gap-1.5 text-xs underline cursor-pointer text-left ${
                                      isAdminMsg
                                        ? 'text-emerald-300 hover:text-emerald-200'
                                        : 'text-emerald-700 hover:text-emerald-800'
                                    }`}
                                  >
                                    <Paperclip className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{att.name}</span>
                                    <Download className="w-3 h-3 shrink-0" />
                                  </button>
                                ) : (
                                  <div
                                    key={`${m.id}_att_${idx}`}
                                    className="flex items-center gap-1.5 text-xs opacity-90"
                                  >
                                    <Paperclip className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{att.name}</span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="px-4 py-2 bg-white border-t border-black/[0.06] flex items-center gap-2 overflow-x-auto scrollbar-none text-xs">
                <span className="text-[#86868B] shrink-0 font-medium text-[11px]">Quick Replies:</span>
                <button
                  type="button"
                  onClick={() =>
                    setChatInput(
                      'Brief received! Reviewing design feasibility and Pantone requirements now.'
                    )
                  }
                  className="px-3 py-1 rounded-full bg-black/[0.04] text-[#1D1D1F] hover:bg-black/[0.08] whitespace-nowrap font-medium text-xs cursor-pointer transition-colors"
                >
                  Brief Received
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setChatInput(
                      'We need a higher-resolution logo file (minimum 300 DPI or original vector) to ensure clean film output.'
                    )
                  }
                  className="px-3 py-1 rounded-full bg-black/[0.04] text-[#1D1D1F] hover:bg-black/[0.08] whitespace-nowrap font-medium text-xs cursor-pointer transition-colors"
                >
                  Need Higher-Res
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setChatInput(
                      'Deliverable files have been uploaded! Please preview them and accept delivery or request a revision.'
                    )
                  }
                  className="px-3 py-1 rounded-full bg-black/[0.04] text-[#1D1D1F] hover:bg-black/[0.08] whitespace-nowrap font-medium text-xs cursor-pointer transition-colors"
                >
                  Proof Uploaded
                </button>
              </div>

              <form onSubmit={handleSendChatMessage} className="p-3 bg-white border-t border-black/[0.06] flex items-center gap-2">
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Type an artwork update or message to client..."
                  className="flex-1 px-4 py-2 text-xs bg-[#F5F5F7] border border-black/[0.08] rounded-full text-[#1D1D1F] placeholder-[#86868B] focus:outline-none focus:bg-white focus:ring-2 focus:ring-black/10 transition-all"
                />
                <button
                  type="submit"
                  disabled={sendingMsg || !chatInput.trim()}
                  className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#1D1D1F] hover:bg-black rounded-full transition-all disabled:opacity-50 cursor-pointer shadow-xs"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Send</span>
                </button>
              </form>
            </div>
          )}
        </div>
      </div>

      {/* Confirmation Modals for Critical Actions */}
      <ConfirmDialog
        open={confirmAction?.type === 'send_payment'}
        title={`Update Quote & Move ${order.orderNumber} to Payment Pending?`}
        description={`This saves ${formatCurrency(
          parseFloat(projectFee) || 0,
          currency
        )} project fee${
          paymentLink.trim() ? ' and the custom payment link' : ''
        } to ${order.orderNumber}, notifies the client, and updates status to Payment Pending.`}
        confirmLabel="Confirm & Move to Payment Pending"
        variant="emerald"
        busy={actionBusy}
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      >
        <div className="text-xs text-slate-700 space-y-1 font-mono break-all">
          <div>
            <strong>Order:</strong> {order.orderNumber} ({order.clientEmail})
          </div>
          <div>
            <strong>Amount:</strong> {formatCurrency(parseFloat(projectFee) || 0, currency)}
          </div>
          <div>
            <strong>Delivery Time:</strong> {deliveryTime.trim() || 'Not specified'}
          </div>
          <div>
            <strong>Revisions:</strong> {revisionsCount.trim() || 'Not specified'}
          </div>
          <div>
            <strong>HTTPS Link:</strong>{' '}
            {paymentLink.trim() || 'Not provided (manual invoicing/offline)'}
          </div>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmAction?.type === 'reopen_delivery_revisions'}
        title={`Reopen Delivery & Revisions for ${order.orderNumber}?`}
        description="Payment has already been manually verified for this order. Reopening allows an authorized Admin to modify Delivery Time and Number of Revisions and synchronize the changes."
        confirmLabel="Reopen Editing"
        variant="amber"
        busy={actionBusy}
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmDialog
        open={confirmAction?.type === 'verify_payment'}
        title={`Verify Payment for ${order.orderNumber}?`}
        description={`Confirm only after manually checking your payment provider account that ${formatCurrency(
          order.quoteAmount,
          order.currency || 'USD'
        )} has been received. Status will move to In Progress.`}
        confirmLabel="Verify Payment & Start Order"
        variant="amber"
        busy={actionBusy}
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      >
        <div>
          <label className="block text-xs font-semibold text-[#86868B] uppercase tracking-wider mb-1.5">
            Provider Transaction Reference
          </label>
          <input
            type="text"
            value={paymentReference}
            onChange={(e) => setPaymentReference(e.target.value)}
            placeholder="e.g. Stripe ch_3Q..., PayPal ID, Wise Ref"
            className="w-full px-3.5 py-2.5 text-xs bg-[#F5F5F7]/50 border border-black/[0.08] rounded-xl text-[#1D1D1F] font-mono focus:outline-none focus:bg-white focus:ring-2 focus:ring-black/10 transition-all"
          />
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmAction?.type === 'remove_deliverable'}
        title="Remove Deliverable File?"
        description={`Delete "${
          confirmAction?.type === 'remove_deliverable' ? confirmAction.deliverable.name : ''
        }" from Supabase Database and Storage?`}
        confirmLabel="Delete Deliverable"
        variant="danger"
        busy={actionBusy}
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmDialog
        open={confirmAction?.type === 'delete_order'}
        title={`Permanently Delete ${order.orderNumber}?`}
        description="This permanently removes the brief and all related backend records, chat messages, notifications, payment proofs, reference artwork, and deliverable files. This action cannot be undone."
        confirmLabel="Delete Permanently"
        variant="danger"
        busy={actionBusy}
        onConfirm={executeConfirmedAction}
        onCancel={() => {
          if (!actionBusy) setConfirmAction(null);
        }}
      >
        <div className="text-xs text-slate-700 space-y-1 font-mono break-all">
          <div>
            <strong>Order:</strong> {order.orderNumber} · {order.designName}
          </div>
          <div>
            <strong>Client:</strong> {order.clientName} ({order.clientEmail})
          </div>
          <div>
            <strong>Status / Payment:</strong> {order.status} · {order.paymentStatus} (
            {formatCurrency(order.quoteAmount, order.currency || 'USD')})
          </div>
        </div>
      </ConfirmDialog>
    </div>
  );
};
