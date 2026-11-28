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
  History,
  Eye,
  Lock,
  Unlock,
  RefreshCw,
  CreditCard,
  FileCheck,
  Link2,
  Clock,
  Paperclip,
} from 'lucide-react';
import { CurrencyCode, DeliverableFile, Order, OrderStatus } from '../types';
import { ORDER_STATUS_STEPS, STATUS_CONFIG, PAYMENT_STATUS_CONFIG } from '../lib/statusConfig';
import {
  ARTWORK_COMPLEXITY_OPTIONS,
  CURRENCY_SYMBOLS,
  SUPPORTED_CURRENCIES,
  TURNAROUND_OPTIONS,
  canEditDeliveryAndRevisions,
  formatCurrency,
  formatFileSize,
  getRemainingRevisions,
  inferDeliverableFileNameFromUrl,
  inferDeliverableFileType,
  isDownloadUnlocked,
  isImageFile,
  isPaymentCleared,
  isPdfFile,
  isSafeExternalUrl,
  isValidHttpsUrl,
  isValidOrderStoragePath,
  parseUrlListInput,
  validateBriefSpecsInput,
  validateDeliverableUpload,
  validateDeliverablesAndProofInput,
  validateDeliveryTime,
  validateNumberOfRevisions,
  validatePaymentRequestInput,
  validatePaymentVerification,
  validateQuoteAmount,
  validateReviewNote,
  validateRevisionRequestInput,
  validateRevisionResubmit,
} from '../lib/validation';
import { auth, getAuthorizedOrderFileBlobUrl, uploadOrderFile } from '../lib/firebase';
import { useAuth } from '../context/AuthContext';
import { useOrders } from '../context/OrderContext';
import { useOrderMessages } from '../hooks/useOrderMessages';
import { ConfirmDialog } from './ConfirmDialog';

interface OrderDetailModalProps {
  order: Order;
  onClose: () => void;
  initialTab?: 'brief' | 'payment' | 'deliverables' | 'history' | 'chat';
}

export const OrderDetailModal: React.FC<OrderDetailModalProps> = ({
  order,
  onClose,
  initialTab = 'brief',
}) => {
  const { adminRole } = useAuth();
  const {
    markBriefReviewed,
    sendPaymentRequest,
    updateDeliveryAndRevisions,
    setDeliveryRevisionsUnlocked,
    verifyPaymentManually,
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
    resolveOrderCollection,
  } = useOrders();

  const [activeTab, setActiveTab] = useState<'brief' | 'payment' | 'deliverables' | 'history' | 'chat'>(
    initialTab
  );

  // Client-visible review update / notes
  const [reviewNotes, setReviewNotes] = useState<string>(
    order.reviewNotes || order.clientReviewUpdate || ''
  );
  const [clientActionFeedback, setClientActionFeedback] = useState<string>('');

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

  // Deliverables & Proof state
  const proofFileInputRef = useRef<HTMLInputElement | null>(null);
  const finalFilesInputRef = useRef<HTMLInputElement | null>(null);
  const [proofUrlInput, setProofUrlInput] = useState<string>(order.proofUrl || '');
  const [finalFilesUrlInput, setFinalFilesUrlInput] = useState<string>(order.finalFilesUrl || '');
  const [watermarkedProofUrlInput, setWatermarkedProofUrlInput] = useState<string>(
    order.watermarkedProofUrl || ''
  );
  const [watermarkedProofStoragePath, setWatermarkedProofStoragePath] = useState<string>(
    order.watermarkedProofStoragePath || ''
  );
  const [finalPrintReadyUrlsText, setFinalPrintReadyUrlsText] = useState<string>(
    (order.finalPrintReadyUrls || []).join('\n')
  );
  const [finalFileMetaByUrl, setFinalFileMetaByUrl] = useState<
    Record<string, { name: string; storagePath?: string; fileSize?: string; fileType?: string }>
  >({});
  const [isUploadingProofFile, setIsUploadingProofFile] = useState(false);
  const [proofUploadProgress, setProofUploadProgress] = useState(0);
  const [isUploadingFinalFiles, setIsUploadingFinalFiles] = useState(false);
  const [finalFilesUploadProgress, setFinalFilesUploadProgress] = useState<Record<number, number>>({});
  const [isSavingProofDeliverables, setIsSavingProofDeliverables] = useState(false);

  // Deliverables state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [delivVersion, setDelivVersion] = useState<number>((order.deliverables?.length || 0) + 1);
  const [delivType, setDelivType] = useState<string>('Vector AI / EPS / SVG');
  const [delivNotes, setDelivNotes] = useState<string>('');
  const [uploadProgressMap, setUploadProgressMap] = useState<Record<number, number>>({});
  const [isUploadingDeliv, setIsUploadingDeliv] = useState(false);
  const [replacingDeliverableId, setReplacingDeliverableId] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<{
    name: string;
    url: string;
    fileType?: string;
    isBlobUrl?: boolean;
  } | null>(null);
  const activePreviewBlobUrlRef = useRef<string | null>(null);

  // Revision resubmit notes
  const [revisionResolutionNotes, setRevisionResolutionNotes] = useState('');

  // Internal notes
  const [adminNotes, setAdminNotes] = useState<string>(order.internalAdminNotes || '');
  const [isSavingNotes, setIsSavingNotes] = useState(false);

  // Brief specs inline edit
  const [isEditingSpecs, setIsEditingSpecs] = useState(false);
  const [editDesignName, setEditDesignName] = useState(order.designName || '');
  const [editBriefInstructions, setEditBriefInstructions] = useState(order.briefInstructions || '');
  const [editNumberOfItems, setEditNumberOfItems] = useState<string>(
    order.numberOfItems !== undefined ? String(order.numberOfItems) : ''
  );
  const [editArtworkComplexity, setEditArtworkComplexity] = useState<string>(
    order.artworkComplexity || ''
  );
  const [editTurnaroundUrgency, setEditTurnaroundUrgency] = useState<string>(
    order.turnaroundUrgency || ''
  );
  const [editNumberOfRevisions, setEditNumberOfRevisions] = useState<string>(
    order.numberOfRevisions !== undefined ? String(order.numberOfRevisions) : ''
  );
  const [editQuoteAmount, setEditQuoteAmount] = useState<string>(
    order.quoteAmount !== undefined ? String(order.quoteAmount) : ''
  );
  const [editPaymentLink, setEditPaymentLink] = useState<string>(
    order.paymentLink || ''
  );
  const [isSavingSpecs, setIsSavingSpecs] = useState(false);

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
    | { type: 'resubmit_revision' }
    | { type: 'remove_deliverable'; deliverable: DeliverableFile }
    | { type: 'client_accept' }
    | { type: 'client_revision' }
  >(null);

  // Live order chat
  const parentCol = resolveOrderCollection(order.id);
  const { messages, loading: messagesLoading, sendMessage, markAllAsRead } = useOrderMessages(
    order.id,
    parentCol,
    order.sourceBriefId
  );
  const [chatInput, setChatInput] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);

  // Strictly reset ALL local form fields whenever switching to a different brief/order
  // so no payment link, fee, or note from one brief can ever leak into another brief.
  useEffect(() => {
    setReviewNotes(order.reviewNotes || order.clientReviewUpdate || '');
    setClientActionFeedback('');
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
    setIsEditingSpecs(false);
    setEditDesignName(order.designName || '');
    setEditBriefInstructions(order.briefInstructions || '');
    setEditNumberOfItems(
      order.numberOfItems !== undefined ? String(order.numberOfItems) : ''
    );
    setEditArtworkComplexity(order.artworkComplexity || '');
    setEditTurnaroundUrgency(order.turnaroundUrgency || '');
    setEditNumberOfRevisions(
      order.numberOfRevisions !== undefined ? String(order.numberOfRevisions) : ''
    );
    setEditQuoteAmount(
      order.quoteAmount !== undefined ? String(order.quoteAmount) : ''
    );
    setEditPaymentLink(order.paymentLink || '');
    setDelivVersion((order.deliverables?.length || 0) + 1);
    setProofUrlInput(order.proofUrl || '');
    setFinalFilesUrlInput(order.finalFilesUrl || '');
    setWatermarkedProofUrlInput(order.watermarkedProofUrl || '');
    setWatermarkedProofStoragePath(order.watermarkedProofStoragePath || '');
    setFinalPrintReadyUrlsText((order.finalPrintReadyUrls || []).join('\n'));
    setFinalFileMetaByUrl({});
    setSelectedFiles([]);
    setDelivNotes('');
    setRevisionResolutionNotes('');
    setPreviewFile(null);
    setFeedbackError(null);
    setFeedbackSuccess(null);
    setConfirmAction(null);
  }, [order.id]);

  // Keep payment inputs synced when Firestore payment fields update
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

  // Keep Delivery Time & Revisions synced when Firestore updates
  useEffect(() => {
    setDeliveryTime(order.turnaroundUrgency || '');
    setRevisionsCount(
      order.numberOfRevisions !== undefined ? String(order.numberOfRevisions) : ''
    );
  }, [order.turnaroundUrgency, order.numberOfRevisions]);

  // Keep Deliverables & Proof URL fields synced when Firestore updates
  useEffect(() => {
    if (!isSavingProofDeliverables && !isUploadingProofFile && !isUploadingFinalFiles) {
      setProofUrlInput(order.proofUrl || '');
      setFinalFilesUrlInput(order.finalFilesUrl || '');
      setWatermarkedProofUrlInput(order.watermarkedProofUrl || '');
      setWatermarkedProofStoragePath(order.watermarkedProofStoragePath || '');
      setFinalPrintReadyUrlsText((order.finalPrintReadyUrls || []).join('\n'));
    }
  }, [
    order.proofUrl,
    order.finalFilesUrl,
    order.watermarkedProofUrl,
    order.watermarkedProofStoragePath,
    order.finalPrintReadyUrls,
    isSavingProofDeliverables,
    isUploadingProofFile,
    isUploadingFinalFiles,
  ]);

  // Keep notes, deliverable version, and Brief & Specs edit fields synced
  useEffect(() => {
    setAdminNotes(order.internalAdminNotes || '');
    setDelivVersion((order.deliverables?.length || 0) + 1);
    if (!isEditingSpecs) {
      setEditDesignName(order.designName || '');
      setEditBriefInstructions(order.briefInstructions || '');
      setEditNumberOfItems(
        order.numberOfItems !== undefined ? String(order.numberOfItems) : ''
      );
      setEditArtworkComplexity(order.artworkComplexity || '');
      setEditTurnaroundUrgency(order.turnaroundUrgency || '');
      setEditNumberOfRevisions(
        order.numberOfRevisions !== undefined ? String(order.numberOfRevisions) : ''
      );
      setEditQuoteAmount(
        order.quoteAmount !== undefined ? String(order.quoteAmount) : ''
      );
      setEditPaymentLink(order.paymentLink || '');
    }
  }, [
    order.internalAdminNotes,
    order.deliverables?.length,
    order.designName,
    order.briefInstructions,
    order.numberOfItems,
    order.artworkComplexity,
    order.turnaroundUrgency,
    order.numberOfRevisions,
    order.quoteAmount,
    order.paymentLink,
    isEditingSpecs,
  ]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmAction && !actionBusy && !isUploadingDeliv) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, confirmAction, actionBusy, isUploadingDeliv]);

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

  const openAuthorizedPreview = async (file: {
    name: string;
    url: string;
    fileType?: string;
    storagePath?: string;
  }) => {
    if (activePreviewBlobUrlRef.current) {
      URL.revokeObjectURL(activePreviewBlobUrlRef.current);
      activePreviewBlobUrlRef.current = null;
    }

    if (isValidOrderStoragePath(file.storagePath)) {
      try {
        const blobUrl = await getAuthorizedOrderFileBlobUrl(file.storagePath!);
        activePreviewBlobUrlRef.current = blobUrl;
        setPreviewFile({
          name: file.name,
          url: blobUrl,
          fileType: file.fileType,
          isBlobUrl: true,
        });
        return;
      } catch {
        // Fall back to verified HTTPS URL if Storage SDK CORS/bucket check fails
      }
    }

    if (isSafeExternalUrl(file.url)) {
      setPreviewFile({ name: file.name, url: file.url, fileType: file.fileType });
    } else {
      showError('No valid authorized URL found for this file.');
    }
  };

  const closePreview = () => {
    if (activePreviewBlobUrlRef.current) {
      URL.revokeObjectURL(activePreviewBlobUrlRef.current);
      activePreviewBlobUrlRef.current = null;
    }
    setPreviewFile(null);
  };

  const downloadAuthorizedDeliverable = async (file: DeliverableFile) => {
    if (!isDownloadUnlocked(order)) {
      showError(
        'Print-ready deliverable download locked: Final unwatermarked files are accessible only after manual payment verification AND client acceptance.'
      );
      return;
    }

    // Attempt server-verified download gate first
    try {
      const currentUser = auth.currentUser;
      if (currentUser) {
        const token = await currentUser.getIdToken();
        const resp = await fetch(
          `/api/orders/${encodeURIComponent(order.id)}/deliverables/${encodeURIComponent(file.id)}/download`,
          {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
            },
          }
        );
        if (resp.ok) {
          const payload = (await resp.json()) as { downloadUrl?: string; fileName?: string; filename?: string };
          if (payload.downloadUrl && isSafeExternalUrl(payload.downloadUrl)) {
            const a = document.createElement('a');
            a.href = payload.downloadUrl;
            a.download = payload.fileName || payload.filename || file.name;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            return;
          }
        } else if (resp.status === 403 || resp.status === 401 || resp.status === 404) {
          const errPayload = (await resp.json().catch(() => ({}))) as { error?: string };
          if (errPayload.error) {
            showError(errPayload.error);
            return;
          }
        }
      }
    } catch {
      // Fall through to Storage SDK / HTTPS URL in preview when server IAM is unavailable
    }

    if (isValidOrderStoragePath(file.storagePath)) {
      try {
        const blobUrl = await getAuthorizedOrderFileBlobUrl(file.storagePath!);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
        return;
      } catch {
        // Fall back to external URL if CORS prevents XHR blob read
      }
    }
    if (isSafeExternalUrl(file.url)) {
      const a = document.createElement('a');
      a.href = file.url;
      a.download = file.name;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  };

  const isCompleted = order.status === 'Completed';
  const isPaymentVerified = order.paymentStatus === 'Paid';
  const deliverableUploadGate = validateDeliverableUpload(order);
  const canReopenDeliveryRevisions = adminRole === 'superadmin' || adminRole === 'admin';
  const isDeliveryRevisionsLocked = canEditDeliveryAndRevisions(order).allowed === false;
  const hasDeliveryRevisionsChanges =
    deliveryTime.trim() !== (order.turnaroundUrgency || '').trim() ||
    revisionsCount.trim() !==
      (order.numberOfRevisions !== undefined ? String(order.numberOfRevisions) : '');
  const statusMeta = STATUS_CONFIG[order.status] || STATUS_CONFIG['Under Review'];
  const paymentMeta = PAYMENT_STATUS_CONFIG[order.paymentStatus] || PAYMENT_STATUS_CONFIG['Unquoted'];
  const currSymbol = CURRENCY_SYMBOLS[order.currency || 'USD'] || '$';

  const showSuccess = (msg: string) => {
    setFeedbackError(null);
    setFeedbackSuccess(msg);
  };

  const showError = (err: unknown) => {
    setFeedbackSuccess(null);
    setFeedbackError(err instanceof Error ? err.message : String(err));
  };

  const copyToClipboard = (text: string, field: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const handleMarkReviewed = async () => {
    const noteCheck = validateReviewNote(reviewNotes);
    if (!noteCheck.valid) {
      showError(noteCheck.error);
      return;
    }
    setActionBusy(true);
    setFeedbackError(null);
    try {
      await markBriefReviewed(order.id, reviewNotes.trim());
      showSuccess(`Brief ${order.orderNumber} review recorded. Client-visible review update saved.`);
    } catch (err) {
      showError(err);
    } finally {
      setActionBusy(false);
    }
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

  const handleLockDeliveryAndRevisions = async () => {
    setActionBusy(true);
    setFeedbackError(null);
    try {
      await setDeliveryRevisionsUnlocked(order.id, false);
      showSuccess('Delivery & Revisions fields re-locked.');
    } catch (err) {
      showError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const handleVerifyPaymentClick = () => {
    // Also check if user entered fee in form that hasn't been requested yet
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

  const handleResubmitRevisionClick = () => {
    const check = validateRevisionResubmit(order);
    if (check.valid === false) {
      showError(check.error);
      return;
    }
    setFeedbackError(null);
    setConfirmAction({ type: 'resubmit_revision' });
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
      } else if (confirmAction.type === 'resubmit_revision') {
        await resubmitRevision(order.id, revisionResolutionNotes.trim());
        setRevisionResolutionNotes('');
        showSuccess(
          `Revision completed and deliverables resubmitted! Client can now preview files and accept delivery or request another revision.`
        );
      } else if (confirmAction.type === 'remove_deliverable') {
        await removeDeliverable(order.id, confirmAction.deliverable.id);
        showSuccess(`Removed deliverable "${confirmAction.deliverable.name}".`);
      } else if (confirmAction.type === 'client_accept') {
        await clientAcceptDelivery(order.id, clientActionFeedback.trim());
        setClientActionFeedback('');
        showSuccess(
          `Delivery accepted! Order ${order.orderNumber} marked Completed and print-ready files unlocked.`
        );
      } else if (confirmAction.type === 'client_revision') {
        const revCheck = validateRevisionRequestInput({
          feedback: clientActionFeedback.trim(),
          numberOfRevisions: order.numberOfRevisions,
          revisionHistory: order.revisionHistory,
          orderStatus: order.status,
        });
        if (!revCheck.valid) {
          showError(revCheck.error);
          return;
        }
        await clientRequestRevision(order.id, clientActionFeedback.trim());
        setClientActionFeedback('');
        showSuccess(
          `Revision request recorded for ${order.orderNumber}. Order moved to In Revision and studio alert triggered.`
        );
      }
      setConfirmAction(null);
    } catch (err) {
      showError(err);
      setConfirmAction(null);
    } finally {
      setActionBusy(false);
    }
  };

  const handleUploadDeliverables = async (e: React.FormEvent) => {
    e.preventDefault();
    const uploadCheck = validateDeliverableUpload(order);
    if (uploadCheck.valid === false) {
      showError(uploadCheck.error);
      return;
    }
    if (selectedFiles.length === 0) {
      showError('Please choose one or more files to upload to Firebase Storage.');
      return;
    }
    setIsUploadingDeliv(true);
    setFeedbackError(null);
    setUploadProgressMap({});
    try {
      const uploaded = await uploadDeliverables(
        order.id,
        selectedFiles,
        {
          version: Number(delivVersion) || 1,
          notes: delivNotes.trim(),
          fileTypeLabel: delivType,
          markAsDelivered: order.status !== 'In Revision',
          resubmitRevision: false,
        },
        (fileIdx, pct) => {
          setUploadProgressMap((prev) => ({ ...prev, [fileIdx]: pct }));
        }
      );
      setSelectedFiles([]);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      setDelivNotes('');
      setUploadProgressMap({});
      showSuccess(
        `Uploaded ${uploaded.length} deliverable file(s) to Firebase Storage and synced metadata in Firestore.`
      );
    } catch (err) {
      showError(err);
    } finally {
      setIsUploadingDeliv(false);
    }
  };

  const handleUploadWatermarkedProofFile = async (file: File) => {
    if (isCompleted) return;
    setIsUploadingProofFile(true);
    setProofUploadProgress(0);
    setFeedbackError(null);
    try {
      if (order.watermarkedProofUrl || order.watermarkedProofStoragePath) {
        const result = await replaceWatermarkedProof(order.id, file, setProofUploadProgress);
        setWatermarkedProofUrlInput(result.url);
        setWatermarkedProofStoragePath(result.storagePath);
        showSuccess(
          `Replaced watermarked proof with "${file.name}" and updated Firestore.`
        );
      } else {
        const result = await uploadOrderFile(order.id, 'proofs', file, setProofUploadProgress);
        setWatermarkedProofUrlInput(result.url);
        setWatermarkedProofStoragePath(result.storagePath);
        showSuccess(
          `Uploaded watermarked proof "${file.name}". Save to update the Firestore order document.`
        );
      }
    } catch (err) {
      showError(err);
    } finally {
      setIsUploadingProofFile(false);
      setProofUploadProgress(0);
      if (proofFileInputRef.current) {
        proofFileInputRef.current.value = '';
      }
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

  const handleUploadFinalPrintReadyFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const uploadCheck = validateDeliverableUpload(order);
    if (uploadCheck.valid === false) {
      showError(uploadCheck.error);
      if (finalFilesInputRef.current) {
        finalFilesInputRef.current.value = '';
      }
      return;
    }

    setIsUploadingFinalFiles(true);
    setFinalFilesUploadProgress({});
    setFeedbackError(null);
    try {
      const existingList = parseUrlListInput(finalPrintReadyUrlsText);
      const addedUrls: string[] = [];
      const nextMeta = { ...finalFileMetaByUrl };

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const result = await uploadOrderFile(order.id, 'deliverables', file, (pct) => {
          setFinalFilesUploadProgress((prev) => ({ ...prev, [i]: pct }));
        });
        addedUrls.push(result.url);
        nextMeta[result.url] = {
          name: file.name,
          storagePath: result.storagePath,
          fileSize: formatFileSize(result.sizeBytes),
          fileType: inferDeliverableFileType(file.name),
        };
      }

      const mergedUrls = parseUrlListInput([...existingList, ...addedUrls]);
      setFinalPrintReadyUrlsText(mergedUrls.join('\n'));
      setFinalFileMetaByUrl(nextMeta);
      showSuccess(
        `Uploaded ${addedUrls.length} print-ready file(s). Click Save or Save & Set Status to Ready for Review.`
      );
    } catch (err) {
      showError(err);
    } finally {
      setIsUploadingFinalFiles(false);
      setFinalFilesUploadProgress({});
      if (finalFilesInputRef.current) {
        finalFilesInputRef.current.value = '';
      }
    }
  };

  const handleRemoveFinalPrintReadyUrl = (targetUrl: string) => {
    const remaining = parseUrlListInput(finalPrintReadyUrlsText).filter((u) => u !== targetUrl);
    setFinalPrintReadyUrlsText(remaining.join('\n'));
  };

  const handleSaveDeliverablesAndProof = async (setReadyForReview: boolean) => {
    const check = validateDeliverablesAndProofInput({
      order,
      watermarkedProofUrl: watermarkedProofUrlInput,
      finalPrintReadyUrls: finalPrintReadyUrlsText,
      proofUrl: proofUrlInput,
      finalFilesUrl: finalFilesUrlInput,
      setReadyForReview,
    });
    if (check.valid === false) {
      showError(check.error);
      return;
    }

    setIsSavingProofDeliverables(true);
    setFeedbackError(null);
    try {
      await saveDeliverablesAndProof(order.id, {
        watermarkedProofUrl: check.watermarkedProofUrl,
        watermarkedProofStoragePath:
          check.watermarkedProofUrl === (order.watermarkedProofUrl || '')
            ? watermarkedProofStoragePath || order.watermarkedProofStoragePath
            : watermarkedProofStoragePath,
        finalPrintReadyUrls: check.finalPrintReadyUrls,
        proofUrl: check.proofUrl ?? '',
        finalFilesUrl: check.finalFilesUrl ?? '',
        finalFileMetaByUrl,
        setReadyForReview,
      });
      showSuccess(
        setReadyForReview
          ? `Deliverables & Proof saved and status updated to Ready for Review (Delivered) so ${order.clientName} can review the proof.`
          : 'Deliverables & Proof URLs saved to the Firestore order document.'
      );
    } catch (err) {
      showError(err);
    } finally {
      setIsSavingProofDeliverables(false);
    }
  };

  const handleDownloadAllDeliverables = async () => {
    if (!isDownloadUnlocked(order)) {
      showError(
        'Downloads locked: Final print-ready deliverables are unlocked only after manual payment verification AND client acceptance.'
      );
      return;
    }
    const validFiles = (order.deliverables || []).filter(
      (d) => isValidOrderStoragePath(d.storagePath) || isSafeExternalUrl(d.url)
    );
    if (validFiles.length === 0) {
      showError('No valid deliverable download links found.');
      return;
    }
    for (let idx = 0; idx < validFiles.length; idx++) {
      await downloadAuthorizedDeliverable(validFiles[idx]);
      if (idx < validFiles.length - 1) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    showSuccess(`Initiated download for ${validFiles.length} deliverable file(s).`);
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

  const handleSaveSpecs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editDesignName.trim() || !editBriefInstructions.trim()) {
      showError('Brief Title and Brief Description are required.');
      return;
    }
    const check = validateBriefSpecsInput({
      numberOfItems: editNumberOfItems,
      artworkComplexity: editArtworkComplexity,
      orderStatus: order.status,
    });
    if (check.valid === false) {
      showError(check.error);
      return;
    }

    const revCheck = validateNumberOfRevisions(editNumberOfRevisions);
    if (revCheck.valid === false) {
      showError(revCheck.error);
      return;
    }

    const quoteCheck = validateQuoteAmount(editQuoteAmount);
    if (quoteCheck.valid === false) {
      showError(quoteCheck.error);
      return;
    }

    if (editPaymentLink.trim() && !isValidHttpsUrl(editPaymentLink)) {
      showError('Custom Payment Link must be a valid verified HTTPS URL.');
      return;
    }

    setIsSavingSpecs(true);
    setFeedbackError(null);
    try {
      await updateOrderSpecs(order.id, {
        numberOfItems: check.numberOfItems,
        artworkComplexity: check.artworkComplexity,
        turnaroundUrgency: editTurnaroundUrgency,
        numberOfRevisions: revCheck.value,
        quoteAmount: quoteCheck.value,
        paymentLink: editPaymentLink,
        designName: editDesignName,
        briefInstructions: editBriefInstructions,
      });
      setIsEditingSpecs(false);
      showSuccess('Updated brief specifications and order details.');
    } catch (err) {
      showError(err);
    } finally {
      setIsSavingSpecs(false);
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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/50 backdrop-blur-xs overflow-y-auto">
      <div className="relative w-full max-w-5xl bg-white border border-slate-200 rounded-2xl shadow-2xl flex flex-col max-h-[94vh] overflow-hidden">
        {/* Modal Top Bar */}
        <div className="px-6 py-4 border-b border-slate-100 bg-white flex items-start sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span className="font-mono font-semibold text-emerald-700 tracking-wide">
                {order.orderNumber}
              </span>
              <span className="text-slate-300">·</span>
              <span className="font-medium text-slate-600 truncate">{order.clientName}</span>
              <span className="text-slate-300 hidden sm:inline">·</span>
              <span className="text-slate-500 hidden sm:inline font-mono truncate">{order.clientEmail}</span>
            </div>
            <h2 className="text-lg sm:text-xl font-semibold text-slate-900 tracking-tight truncate mt-0.5">
              {order.designName}
            </h2>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="inline-flex items-center gap-2 bg-slate-50 hover:bg-slate-100/80 border border-slate-200/80 px-3 py-1.5 rounded-lg transition-colors">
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

            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
              aria-label="Close order modal"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>



        {/* Simplified Tab Navigation */}
        <div className="flex flex-wrap items-center gap-x-5 px-6 border-b border-slate-200 bg-white text-sm">
          <button
            onClick={() => setActiveTab('brief')}
            className={`py-3 border-b-2 flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'brief'
                ? 'border-emerald-600 text-emerald-800 font-semibold'
                : 'border-transparent text-slate-500 hover:text-slate-800 font-medium'
            }`}
          >
            <FileText className="w-4 h-4" />
            <span>Brief &amp; Specs</span>
          </button>

          <button
            onClick={() => setActiveTab('payment')}
            className={`py-3 border-b-2 flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'payment'
                ? 'border-emerald-600 text-emerald-800 font-semibold'
                : 'border-transparent text-slate-500 hover:text-slate-800 font-medium'
            }`}
          >
            <CreditCard className="w-4 h-4" />
            <span>Payment</span>
            <span className={`text-xs font-mono ${order.paymentStatus === 'Paid' ? 'text-emerald-700' : 'text-slate-400'}`}>
              {currSymbol}
              {order.quoteAmount.toFixed(0)} · {order.paymentStatus}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('deliverables')}
            className={`py-3 border-b-2 flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'deliverables'
                ? 'border-emerald-600 text-emerald-800 font-semibold'
                : 'border-transparent text-slate-500 hover:text-slate-800 font-medium'
            }`}
          >
            <Upload className="w-4 h-4" />
            <span>Deliverables &amp; Proof</span>
            <span className="text-xs font-mono text-slate-400">
              {Math.max(order.deliverables?.length || 0, order.finalPrintReadyUrls?.length || 0) +
                (order.watermarkedProofUrl ? 1 : 0)}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('history')}
            className={`py-3 border-b-2 flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'history'
                ? 'border-emerald-600 text-emerald-800 font-semibold'
                : 'border-transparent text-slate-500 hover:text-slate-800 font-medium'
            }`}
          >
            <History className="w-4 h-4" />
            <span>Activity</span>
            <span className="text-xs font-mono text-slate-400">
              {(order.activityHistory?.length || 0) + (order.revisionHistory?.length || 0)}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('chat')}
            className={`py-3 border-b-2 flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'chat'
                ? 'border-emerald-600 text-emerald-800 font-semibold'
                : 'border-transparent text-slate-500 hover:text-slate-800 font-medium'
            }`}
          >
            <MessageSquare className="w-4 h-4" />
            <span>Chat</span>
            {messages.length > 0 && (
              <span className="text-xs font-mono text-emerald-700">
                {messages.length}
              </span>
            )}
          </button>
        </div>

        {/* Prominent Persistent Revision Banner (Visible across all tabs) */}
        {order.status === 'In Revision' && (
          <div className="mx-6 mt-4 p-3.5 bg-rose-50 border border-rose-300 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4.5 h-4.5 text-rose-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-xs font-extrabold uppercase tracking-wider text-rose-900 flex flex-wrap items-center gap-2">
                  <span>Revision Requested by Client</span>
                  {order.revisionRequestedAt && (
                    <span className="font-mono font-semibold text-rose-700">
                      · {new Date(order.revisionRequestedAt).toLocaleString()}
                    </span>
                  )}
                </div>
                <p className="text-sm font-medium text-slate-900 mt-0.5 break-words">
                  {order.revisionNotes || 'Client requested adjustments on deliverables. Review details and upload revised proof.'}
                </p>
              </div>
            </div>
            {activeTab !== 'deliverables' && (
              <button
                type="button"
                onClick={() => setActiveTab('deliverables')}
                className="px-3.5 py-1.5 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Go to Deliverables &amp; Proof
              </button>
            )}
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
                {(order.deliverables?.length || 0) > 0 && (
                  <button
                    type="button"
                    onClick={handleDownloadAllDeliverables}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-2xs cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download All Files ({order.deliverables.length})</span>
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
          {/* TAB 1: BRIEF & SPECS */}
          {activeTab === 'brief' && (
            <div className="space-y-5">
              {/* Step 2 Quick Review Banner */}
              {order.status === 'Under Review' && (
                <div className="p-4 bg-amber-50/80 border border-amber-200/90 rounded-2xl space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-amber-950 flex items-center gap-1.5">
                        <Clock className="w-4 h-4 text-amber-600" />
                        <span>Brief Review Pending</span>
                      </div>
                      <p className="text-xs text-amber-900 mt-0.5">
                        Inspect artwork specs and attached files below, record an immediate client-visible review update, then proceed to set quote &amp; payment link.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={handleMarkReviewed}
                        className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors shadow-2xs disabled:opacity-50 cursor-pointer"
                      >
                        {actionBusy ? 'Saving...' : 'Record Review Update & Mark Reviewed'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveTab('payment')}
                        className="px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-white hover:bg-emerald-50 border border-emerald-300 rounded-xl transition-colors cursor-pointer"
                      >
                        Go to Payment &amp; Quote
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-amber-900 uppercase tracking-wider mb-1">
                      Client-Visible Review Update Note
                    </label>
                    <textarea
                      rows={2}
                      value={reviewNotes}
                      onChange={(e) => setReviewNotes(e.target.value)}
                      placeholder="e.g. Brief received and reviewed. Artwork is clean and ready for pre-press color separation. Estimated turnaround: 24h."
                      className="w-full px-3.5 py-2 text-xs bg-white border border-amber-200 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>
              )}

              {/* Display existing review notes if already recorded */}
              {order.status !== 'Under Review' && (order.reviewNotes || order.clientReviewUpdate) && (
                <div className="px-4 py-3 bg-emerald-50/70 border border-emerald-200/80 rounded-xl flex items-start gap-2.5 text-xs text-emerald-950">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <span className="font-bold">Studio Review Update for Client:</span>{' '}
                    <span>{order.reviewNotes || order.clientReviewUpdate}</span>
                    {order.reviewRecordedAt && (
                      <span className="text-emerald-700 font-mono ml-2">
                        · {new Date(order.reviewRecordedAt).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Revision Alert on Brief Tab */}
              {order.status === 'In Revision' && (
                <div className="px-4 py-3 bg-rose-50/70 border border-rose-200/80 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-rose-800 flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                      <span>Active revision requested</span>
                    </div>
                    <p className="text-sm text-slate-800 mt-1">
                      {order.revisionNotes || 'See Activity tab for revision details.'}
                    </p>
                    {order.revisionRequestedAt && (
                      <div className="text-xs text-rose-700 mt-0.5">
                        Requested {new Date(order.revisionRequestedAt).toLocaleString()}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('deliverables')}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg transition-colors shrink-0 cursor-pointer"
                  >
                    Upload Revised Files
                  </button>
                </div>
              )}

              {/* Client Details Summary Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 px-4 py-3.5 bg-slate-50/70 border border-slate-200/70 rounded-xl">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-500">Client Name</div>
                  <div className="text-sm font-semibold text-slate-900 mt-0.5 truncate">
                    {order.clientName}
                  </div>
                </div>

                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-500">Client Email</div>
                  <div className="flex items-center gap-1.5 text-sm font-mono text-slate-800 mt-0.5">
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

              {/* Artwork & Pre-Press Specifications */}
              <div className="pb-5 border-b border-slate-100 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Artwork &amp; Specification Details
                  </h3>
                  {!isCompleted && !isEditingSpecs && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditDesignName(order.designName || '');
                        setEditBriefInstructions(order.briefInstructions || '');
                        setEditNumberOfItems(
                          order.numberOfItems !== undefined ? String(order.numberOfItems) : ''
                        );
                        setEditArtworkComplexity(order.artworkComplexity || '');
                        setEditTurnaroundUrgency(order.turnaroundUrgency || '');
                        setEditNumberOfRevisions(
                          order.numberOfRevisions !== undefined ? String(order.numberOfRevisions) : ''
                        );
                        setEditQuoteAmount(
                          order.quoteAmount !== undefined ? String(order.quoteAmount) : ''
                        );
                        setEditPaymentLink(order.paymentLink || '');
                        setIsEditingSpecs(true);
                      }}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit Brief Specs</span>
                    </button>
                  )}
                </div>

                {!isEditingSpecs ? (
                  <div className="space-y-4">
                    <div>
                      <div className="text-xs font-medium text-slate-500">Brief Title</div>
                      <div className="text-sm font-bold text-slate-900 mt-0.5">{order.designName}</div>
                    </div>

                    <div>
                      <div className="text-xs font-medium text-slate-500">Brief Description</div>
                      <div className="text-sm text-slate-800 mt-0.5 whitespace-pre-wrap leading-relaxed bg-slate-50/70 p-3 rounded-xl border border-slate-200/60">
                        {order.briefInstructions || 'No instructions provided.'}
                      </div>
                    </div>

                    <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-1">
                      <div>
                        <dt className="text-xs font-medium text-slate-500">Number of Items</dt>
                        <dd className="text-sm font-mono font-semibold text-slate-900 mt-0.5">
                          {order.numberOfItems !== undefined ? order.numberOfItems : 'Not specified'}
                        </dd>
                      </div>

                      <div>
                        <dt className="text-xs font-medium text-slate-500">Artwork Complexity</dt>
                        <dd className="text-sm font-semibold text-slate-900 mt-0.5">
                          {order.artworkComplexity || 'Not specified'}
                        </dd>
                      </div>

                      <div>
                        <dt className="text-xs font-medium text-slate-500">Delivery Time</dt>
                        <dd className="text-sm font-medium text-slate-900 mt-0.5">
                          {order.turnaroundUrgency || 'Not specified'}
                        </dd>
                      </div>

                      <div>
                        <dt className="text-xs font-medium text-slate-500">Number of Revisions</dt>
                        <dd className="text-sm font-mono font-medium text-slate-900 mt-0.5">
                          {order.numberOfRevisions !== undefined
                            ? order.numberOfRevisions
                            : 'Not specified'}
                        </dd>
                      </div>

                      <div>
                        <dt className="text-xs font-medium text-slate-500">Payment Amount (USD)</dt>
                        <dd className="text-sm font-mono font-bold text-emerald-700 mt-0.5">
                          ${(order.quoteAmount || 0).toFixed(2)} USD
                        </dd>
                      </div>

                      <div className="sm:col-span-2 lg:col-span-3">
                        <dt className="text-xs font-medium text-slate-500">Custom Payment Link</dt>
                        <dd className="text-sm font-mono text-slate-800 mt-0.5 truncate">
                          {order.paymentLink && isSafeExternalUrl(order.paymentLink) ? (
                            <a
                              href={order.paymentLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-emerald-600 hover:underline inline-flex items-center gap-1"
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
                ) : (
                  <form
                    onSubmit={handleSaveSpecs}
                    className="mt-4 p-5 bg-slate-50 border border-slate-200 rounded-2xl space-y-4 text-xs"
                  >
                    <div className="space-y-3">
                      <div>
                        <label className="block font-semibold text-slate-600 uppercase tracking-wider mb-1">
                          Brief Title *
                        </label>
                        <input
                          type="text"
                          required
                          value={editDesignName}
                          onChange={(e) => setEditDesignName(e.target.value)}
                          className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold text-slate-600 uppercase tracking-wider mb-1">
                          Brief Description *
                        </label>
                        <textarea
                          required
                          rows={3}
                          value={editBriefInstructions}
                          onChange={(e) => setEditBriefInstructions(e.target.value)}
                          className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                        <div>
                          <label className="block font-semibold text-slate-600 uppercase tracking-wider mb-1">
                            Number of Items *
                          </label>
                          <input
                            type="number"
                            min="1"
                            step="1"
                            required
                            value={editNumberOfItems}
                            onChange={(e) => setEditNumberOfItems(e.target.value)}
                            className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 font-mono focus:outline-none focus:border-emerald-600"
                          />
                        </div>

                        <div>
                          <label className="block font-semibold text-slate-600 uppercase tracking-wider mb-1">
                            Artwork Complexity *
                          </label>
                          <select
                            required
                            value={editArtworkComplexity}
                            onChange={(e) => setEditArtworkComplexity(e.target.value)}
                            className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 cursor-pointer"
                          >
                            <option value="">Select...</option>
                            {ARTWORK_COMPLEXITY_OPTIONS.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                            {editArtworkComplexity &&
                              !(ARTWORK_COMPLEXITY_OPTIONS as readonly string[]).includes(editArtworkComplexity) && (
                                <option value={editArtworkComplexity}>{editArtworkComplexity}</option>
                              )}
                          </select>
                        </div>

                        <div>
                          <label className="block font-semibold text-slate-600 uppercase tracking-wider mb-1">
                            Delivery Time *
                          </label>
                          <input
                            type="text"
                            required
                            maxLength={64}
                            disabled={isDeliveryRevisionsLocked}
                            list={`brief-delivery-presets-${order.id}`}
                            value={editTurnaroundUrgency}
                            onChange={(e) => setEditTurnaroundUrgency(e.target.value)}
                            placeholder="Select or enter delivery time..."
                            className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-500"
                          />
                          <datalist id={`brief-delivery-presets-${order.id}`}>
                            {TURNAROUND_OPTIONS.map((opt) => (
                              <option key={opt} value={opt} />
                            ))}
                          </datalist>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        <div>
                          <label className="block font-semibold text-slate-600 uppercase tracking-wider mb-1">
                            Number of Revisions
                          </label>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="1"
                            disabled={isDeliveryRevisionsLocked}
                            value={editNumberOfRevisions}
                            onChange={(e) => setEditNumberOfRevisions(e.target.value)}
                            className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 font-mono focus:outline-none focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-500"
                          />
                        </div>

                        <div>
                          <label className="block font-semibold text-slate-600 uppercase tracking-wider mb-1">
                            Payment Amount (USD) *
                          </label>
                          <div className="relative">
                            <span className="absolute left-3.5 top-2 text-slate-400 font-mono font-semibold">$</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              required
                              value={editQuoteAmount}
                              onChange={(e) => setEditQuoteAmount(e.target.value)}
                              className="w-full pl-8 pr-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 font-mono focus:outline-none focus:border-emerald-600"
                            />
                          </div>
                        </div>
                      </div>

                      <div>
                        <label className="block font-semibold text-slate-600 uppercase tracking-wider mb-1">
                          Custom Payment Link (HTTPS URL)
                        </label>
                        <input
                          type="url"
                          value={editPaymentLink}
                          onChange={(e) => setEditPaymentLink(e.target.value)}
                          className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 font-mono focus:outline-none focus:border-emerald-600"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => setIsEditingSpecs(false)}
                        className="px-3.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={isSavingSpecs}
                        className="px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        {isSavingSpecs ? 'Saving...' : 'Save Specs & Details'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Reference Files */}
              <div className="pb-5 border-b border-slate-100">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-medium text-slate-500">
                    Reference artwork ({order.referenceFiles?.length || 0})
                  </h3>
                </div>

                {order.referenceFiles?.length === 0 ? (
                  <p className="mt-1.5 text-sm text-slate-400">
                    No reference files attached to this brief.
                  </p>
                ) : (
                  <div className="mt-2.5 divide-y divide-slate-100 border border-slate-200/80 rounded-xl bg-white overflow-hidden">
                    {order.referenceFiles.map((file) => {
                      const safeUrl = isSafeExternalUrl(file.url);
                      return (
                        <div
                          key={file.id}
                          className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-slate-50/70 transition-colors"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <FileText className="w-4 h-4 text-emerald-700 shrink-0" />
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-slate-900 truncate">
                                {file.name}
                              </div>
                              <div className="text-xs text-slate-500">
                                {file.fileSize || 'File'} · {file.fileType || 'Artwork'}
                              </div>
                            </div>
                          </div>

                          {safeUrl ? (
                            <div className="flex items-center gap-2 shrink-0">
                              {(isImageFile(file.name, file.fileType) ||
                                isPdfFile(file.name, file.fileType)) && (
                                <button
                                  type="button"
                                  onClick={() => openAuthorizedPreview(file)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 rounded-md transition-colors cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>Preview</span>
                                </button>
                              )}
                              <a
                                href={file.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md transition-colors"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>Open</span>
                              </a>
                            </div>
                          ) : (
                            <span className="text-xs text-rose-600 font-medium">Invalid URL</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {previewFile && (previewFile.isBlobUrl || isSafeExternalUrl(previewFile.url)) && (
                  <div className="mt-3 p-3.5 bg-slate-50/70 border border-slate-200/80 rounded-xl space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-mono font-semibold text-slate-800 truncate">
                        Preview: {previewFile.name}
                      </span>
                      <button
                        type="button"
                        onClick={closePreview}
                        className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer shrink-0"
                      >
                        Close
                      </button>
                    </div>
                    {isPdfFile(previewFile.name, previewFile.fileType) ? (
                      <iframe
                        src={previewFile.url}
                        title={previewFile.name}
                        className="w-full h-80 rounded-lg border border-slate-200 bg-white"
                      />
                    ) : (
                      <div className="bg-white border border-slate-200/80 rounded-lg p-3 flex justify-center">
                        <img
                          src={previewFile.url}
                          alt={previewFile.name}
                          className="max-h-80 object-contain rounded"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Deliverables & Proof Quick Summary */}
              <div className="pb-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-slate-900">Deliverables &amp; Proof</h3>
                  <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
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
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FileCheck className="w-3.5 h-3.5" />
                  <span>Manage Deliverables &amp; Proof</span>
                </button>
              </div>

              {/* Internal Admin Notes */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor={`admin-notes-${order.id}`}
                    className="text-xs font-medium text-slate-500 flex items-center gap-1.5"
                  >
                    <Edit3 className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Internal production notes</span>
                  </label>
                  <span className="text-xs text-slate-400">
                    Private pre-press notes — never shown to clients
                  </span>
                </div>
                <textarea
                  id={`admin-notes-${order.id}`}
                  value={adminNotes}
                  onChange={(e) => setAdminNotes(e.target.value)}
                  rows={2}
                  placeholder="e.g. Underbase choked 1pt. Yellow mesh 230, White 156..."
                  className="w-full px-3.5 py-2.5 text-sm bg-slate-50/60 border border-slate-200 rounded-xl text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/15 font-mono transition-colors"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleSaveNotes}
                    disabled={isSavingNotes}
                    className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    {isSavingNotes ? 'Saving...' : 'Save Notes'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: DEDICATED PAYMENT MANAGEMENT (Independent per brief) */}
          {activeTab === 'payment' && (
            <div className="max-w-3xl mx-auto space-y-6">
              <div className="p-6 bg-white border border-slate-200 rounded-2xl shadow-2xs space-y-6">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">Payment Management</h3>
                    <p className="text-sm text-slate-500 mt-0.5">
                      Independent fee, verified HTTPS payment link, and manual admin verification for{' '}
                      <span className="font-mono font-bold text-slate-800">{order.orderNumber}</span>.
                    </p>
                  </div>
                  <span
                    className={`text-xs px-3 py-1.5 rounded-full font-bold border ${paymentMeta.textColor} ${paymentMeta.bgColor} ${paymentMeta.borderColor}`}
                  >
                    {paymentMeta.label}
                  </span>
                </div>

                {/* Live Saved Payment Summary Strip */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                    <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                      Payment Status
                    </div>
                    <div className="text-sm font-bold text-slate-900 mt-1">{paymentMeta.label}</div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      Fee: {formatCurrency(order.quoteAmount, order.currency || 'USD')}
                    </div>
                  </div>

                  <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                    <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                      Payment Request Date
                    </div>
                    <div className="text-sm font-bold text-slate-900 mt-1">
                      {order.paymentRequestedAt
                        ? new Date(order.paymentRequestedAt).toLocaleString()
                        : 'Not requested yet'}
                    </div>
                    {order.paymentRequestedBy && (
                      <div className="text-xs text-slate-500 mt-0.5 truncate">
                        By: {order.paymentRequestedBy}
                      </div>
                    )}
                  </div>

                  <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                    <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                      Payment Verification Date
                    </div>
                    <div className="text-sm font-bold text-slate-900 mt-1">
                      {order.paymentVerifiedAt
                        ? new Date(order.paymentVerifiedAt).toLocaleString()
                        : 'Awaiting manual verification'}
                    </div>
                    {order.paymentVerifiedBy && (
                      <div className="text-xs text-emerald-700 font-medium mt-0.5 truncate">
                        Verified by {order.paymentVerifiedBy}
                      </div>
                    )}
                  </div>
                </div>

                {/* Client Payment Confirmation Notice (Requires Manual Admin Verification) */}
                {order.clientPaymentConfirmedAt &&
                  order.paymentStatus !== 'Paid' &&
                  order.paymentStatus !== 'Waived' && (
                    <div className="p-4 bg-orange-50 border border-orange-300 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-4.5 h-4.5 text-orange-600 shrink-0 mt-0.5" />
                        <div className="text-xs text-orange-950">
                          <div className="font-bold text-sm">
                            Client Payment Confirmation Submitted
                          </div>
                          <p className="mt-0.5 leading-relaxed">
                            Submitted on{' '}
                            <span className="font-mono font-semibold">
                              {new Date(order.clientPaymentConfirmedAt).toLocaleString()}
                            </span>
                            {order.clientPaymentReference
                              ? ` · Client Reference: ${order.clientPaymentReference}`
                              : ''}
                            . Confirm receipt in your payment provider account before verifying.
                          </p>
                        </div>
                      </div>
                      {!isCompleted && order.quoteAmount > 0 && (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={handleVerifyPaymentClick}
                          className="px-4 py-2 text-xs font-bold text-white bg-orange-600 hover:bg-orange-700 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Verify Payment Now
                        </button>
                      )}
                    </div>
                  )}

                {/* Payment Request Form */}
                <form onSubmit={handleRequestPaymentClick} className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
                        Project Fee *
                      </label>
                      <div className="relative">
                        <DollarSign className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4.5 h-4.5 text-slate-400" />
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          required
                          disabled={isCompleted}
                          value={projectFee}
                          onChange={(e) => setProjectFee(e.target.value)}
                          className="w-full pl-9 pr-4 py-2.5 text-base font-mono font-bold bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 shadow-2xs disabled:bg-slate-100"
                          placeholder="0.00"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
                        Currency *
                      </label>
                      <select
                        value={currency}
                        disabled={isCompleted}
                        onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                        className="w-full px-3.5 py-2.5 text-sm font-bold bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-slate-100"
                      >
                        {SUPPORTED_CURRENCIES.map((c) => (
                          <option key={c} value={c}>
                            {c} ({CURRENCY_SYMBOLS[c]})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
                      Custom External Payment Link (Optional HTTPS URL)
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="url"
                        disabled={isCompleted}
                        value={paymentLink}
                        onChange={(e) => setPaymentLink(e.target.value)}
                        placeholder="https://buy.stripe.com/... (leave blank for manual invoicing)"
                        className="flex-1 px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 shadow-2xs disabled:bg-slate-100"
                      />
                      {isValidHttpsUrl(paymentLink) && (
                        <a
                          href={paymentLink.trim()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors shrink-0"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Test Link</span>
                        </a>
                      )}
                    </div>
                    {paymentLink.trim() && !isValidHttpsUrl(paymentLink) && (
                      <p className="text-xs text-rose-600 font-medium mt-1">
                        Payment Link must start with https:// and include a valid domain when provided.
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
                      Client-Visible Review Update Note
                    </label>
                    <textarea
                      value={reviewNotes}
                      disabled={isCompleted}
                      onChange={(e) => setReviewNotes(e.target.value)}
                      rows={2}
                      placeholder="e.g. Brief reviewed! Colors separated and proofing underway. Please complete payment below to approve start."
                      className="w-full p-3 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-slate-100"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
                      Payment Instructions (Optional)
                    </label>
                    <textarea
                      value={paymentInstructions}
                      disabled={isCompleted}
                      onChange={(e) => setPaymentInstructions(e.target.value)}
                      rows={2}
                      placeholder="e.g. Please complete checkout via the Stripe link above and include Order # in reference."
                      className="w-full p-3 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-slate-100"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
                      Quote Itemized Breakdown (Optional)
                    </label>
                    <input
                      type="text"
                      value={quoteBreakdown}
                      disabled={isCompleted}
                      onChange={(e) => setQuoteBreakdown(e.target.value)}
                      placeholder="e.g. 4-Color Spot Separation ($40) + Rush Turnaround ($15)"
                      className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-slate-100"
                    />
                  </div>

                  {/* Delivery & Revisions Section */}
                  <div className="p-4 bg-slate-50/80 border border-slate-200 rounded-xl space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div>
                        <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                          <span>Delivery &amp; Revisions</span>
                          {isPaymentVerified && !order.deliveryRevisionsUnlocked && (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 bg-white border border-slate-200 px-2 py-0.5 rounded-md">
                              <Lock className="w-3 h-3 text-slate-500" />
                              <span>Locked after verification</span>
                            </span>
                          )}
                          {isPaymentVerified && order.deliveryRevisionsUnlocked && !isCompleted && (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
                              <Unlock className="w-3 h-3 text-amber-600" />
                              <span>Unlocked by Admin</span>
                            </span>
                          )}
                        </h4>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Updates sync immediately to the brief details and buyer view.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {!isDeliveryRevisionsLocked &&
                          (hasDeliveryRevisionsChanges ||
                            (isPaymentVerified && order.deliveryRevisionsUnlocked)) && (
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={handleSaveDeliveryAndRevisions}
                              className="px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
                            >
                              {isPaymentVerified ? 'Save & Lock' : 'Save Delivery & Revisions'}
                            </button>
                          )}

                        {isPaymentVerified && !isCompleted && !order.deliveryRevisionsUnlocked && canReopenDeliveryRevisions && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => setConfirmAction({ type: 'reopen_delivery_revisions' })}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            <Unlock className="w-3.5 h-3.5" />
                            <span>Reopen Editing</span>
                          </button>
                        )}

                        {isPaymentVerified && !isCompleted && order.deliveryRevisionsUnlocked && canReopenDeliveryRevisions && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={handleLockDeliveryAndRevisions}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            <Lock className="w-3.5 h-3.5" />
                            <span>Lock</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label
                          htmlFor={`payment-delivery-time-${order.id}`}
                          className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5"
                        >
                          Delivery Time
                        </label>
                        <input
                          id={`payment-delivery-time-${order.id}`}
                          type="text"
                          maxLength={64}
                          list={`payment-delivery-presets-${order.id}`}
                          disabled={isDeliveryRevisionsLocked || actionBusy}
                          value={deliveryTime}
                          onChange={(e) => setDeliveryTime(e.target.value)}
                          placeholder="e.g. Standard (24-48h) or custom"
                          className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-slate-100 disabled:text-slate-500"
                        />
                        <datalist id={`payment-delivery-presets-${order.id}`}>
                          {TURNAROUND_OPTIONS.map((opt) => (
                            <option key={opt} value={opt} />
                          ))}
                        </datalist>
                      </div>

                      <div>
                        <label
                          htmlFor={`payment-revisions-${order.id}`}
                          className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5"
                        >
                          Number of Revisions
                        </label>
                        <input
                          id={`payment-revisions-${order.id}`}
                          type="number"
                          min="0"
                          max="100"
                          step="1"
                          disabled={isDeliveryRevisionsLocked || actionBusy}
                          value={revisionsCount}
                          onChange={(e) => setRevisionsCount(e.target.value)}
                          placeholder="Enter revision allowance"
                          className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-slate-100 disabled:text-slate-500"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="submit"
                      disabled={actionBusy || isCompleted}
                      className="flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
                    >
                      <Send className="w-4 h-4" />
                      <span>Update &amp; Move to Payment Pending</span>
                    </button>

                    {order.paymentStatus !== 'Paid' && !isCompleted && (
                      <button
                        type="button"
                        disabled={actionBusy || order.quoteAmount <= 0}
                        onClick={handleVerifyPaymentClick}
                        className="flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded-xl transition-colors shadow-2xs disabled:opacity-50 cursor-pointer"
                      >
                        <ShieldCheck className="w-4.5 h-4.5 text-emerald-700" />
                        <span>Verify Payment</span>
                      </button>
                    )}
                  </div>
                </form>

                {/* Manual Payment Verification Audit Box */}
                {order.paymentStatus === 'Paid' ? (
                  <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-start gap-3">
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
                ) : (
                  <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl text-xs text-slate-600 leading-relaxed">
                    <strong>Manual Verification Policy:</strong> Clients pay externally using the brief&apos;s unique HTTPS Payment Link. After confirming the funds in your payment provider account, click <strong>Verify Payment</strong> to record the verification timestamp and move the order into <strong>In Progress</strong>. Clients can never verify their own payments.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: DELIVERABLES, PREVIEWS & REVISIONS */}
          {activeTab === 'deliverables' && (
            <div className="space-y-6">
              {/* Step 6: Revision Resubmission Banner */}
              {order.status === 'In Revision' && (
                <div className="p-5 bg-rose-50 border border-rose-200 rounded-2xl space-y-4">
                  <div>
                    <h4 className="text-sm font-bold text-rose-900 flex items-center gap-2">
                      <RefreshCw className="w-4.5 h-4.5 text-rose-600" />
                      <span>In Revision — Resubmit Revised Deliverables</span>
                    </h4>
                    <p className="text-sm text-rose-800 mt-1">
                      <strong>Client Feedback:</strong> {order.revisionNotes || 'Client requested changes.'}
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-3">
                    <input
                      type="text"
                      value={revisionResolutionNotes}
                      onChange={(e) => setRevisionResolutionNotes(e.target.value)}
                      placeholder="Optional revision resolution summary for client..."
                      className="flex-1 px-3.5 py-2 text-sm bg-white border border-rose-200 rounded-xl text-slate-900 focus:outline-none focus:border-rose-500"
                    />
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={handleResubmitRevisionClick}
                      className="px-5 py-2 text-sm font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl transition-colors shadow-xs whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      Revision Completed / Resubmit
                    </button>
                  </div>
                </div>
              )}

              {/* Deliverables & Proof URL / Upload Section */}
              <div className="p-5 bg-white border border-slate-200 rounded-2xl space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                  <div>
                    <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                      <FileCheck className="w-4.5 h-4.5 text-emerald-600" />
                      <span>Deliverables &amp; Proof</span>
                    </h3>
                    <p className="text-xs text-slate-500 mt-1">
                      Upload or paste the watermarked proof preview URL and final print-ready file URLs (AI, EPS, PDF, 300 DPI PNG). Saving with Ready for Review updates Firestore for client review.
                    </p>
                  </div>
                  <div className="text-xs text-slate-500 font-medium whitespace-nowrap">
                    {order.status === 'Delivered'
                      ? 'Ready for Review (Delivered)'
                      : order.status}
                    {order.proofReadyAt ? ` · ${new Date(order.proofReadyAt).toLocaleDateString()}` : ''}
                  </div>
                </div>

                {!isCompleted && !isPaymentCleared(order.paymentStatus) && (
                  <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950">
                    <div className="flex items-start gap-2.5">
                      <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <span>
                        Payment is not yet verified ({order.paymentStatus}). You can draft a Watermarked Proof Preview URL now; verifying payment unlocks Final Print-Ready Files URLs and setting status to Ready for Review.
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('payment')}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Go to Payment Tab
                    </button>
                  </div>
                )}

                <div className="space-y-4">
                  {/* Direct Firestore proofUrl and finalFilesUrl inputs */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 bg-slate-50/70 border border-slate-200 rounded-xl">
                    <div className="space-y-1.5">
                      <label
                        htmlFor={`proofUrl-${order.id}`}
                        className="block text-xs font-semibold text-slate-700"
                      >
                        proofUrl
                      </label>
                      <div className="relative">
                        <Link2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          id={`proofUrl-${order.id}`}
                          name="proofUrl"
                          type="url"
                          disabled={isCompleted || isSavingProofDeliverables}
                          value={proofUrlInput}
                          onChange={(e) => setProofUrlInput(e.target.value)}
                          placeholder="https://... (proofUrl)"
                          className="w-full pl-9 pr-3.5 py-2 text-sm font-mono bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 disabled:bg-slate-100"
                        />
                      </div>
                      {proofUrlInput.trim() && !isValidHttpsUrl(proofUrlInput) && (
                        <p className="text-xs text-rose-600 font-medium">
                          proofUrl must be a verified HTTPS URL.
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor={`finalFilesUrl-${order.id}`}
                        className="block text-xs font-semibold text-slate-700"
                      >
                        finalFilesUrl
                      </label>
                      <div className="relative">
                        <Link2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          id={`finalFilesUrl-${order.id}`}
                          name="finalFilesUrl"
                          type="url"
                          disabled={isCompleted || isSavingProofDeliverables}
                          value={finalFilesUrlInput}
                          onChange={(e) => setFinalFilesUrlInput(e.target.value)}
                          placeholder="https://... (finalFilesUrl)"
                          className="w-full pl-9 pr-3.5 py-2 text-sm font-mono bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 disabled:bg-slate-100"
                        />
                      </div>
                      {finalFilesUrlInput.trim() && !isValidHttpsUrl(finalFilesUrlInput) && (
                        <p className="text-xs text-rose-600 font-medium">
                          finalFilesUrl must be a verified HTTPS URL.
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Field 1: Watermarked Proof Preview URL */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`watermarked-proof-url-${order.id}`}
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Watermarked Proof Preview URL
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <div className="relative flex-1">
                        <Link2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          id={`watermarked-proof-url-${order.id}`}
                          type="url"
                          disabled={isCompleted || isUploadingProofFile || isSavingProofDeliverables}
                          value={watermarkedProofUrlInput}
                          onChange={(e) => {
                            setWatermarkedProofUrlInput(e.target.value);
                            setWatermarkedProofStoragePath('');
                          }}
                          placeholder="https://... (Watermarked proof image or PDF)"
                          className="w-full pl-9 pr-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 disabled:bg-slate-100"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {!isCompleted && (
                          <label className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-xl transition-colors whitespace-nowrap cursor-pointer">
                            <Upload className="w-3.5 h-3.5" />
                            <span>
                              {isUploadingProofFile
                                ? `Uploading ${proofUploadProgress}%`
                                : watermarkedProofUrlInput.trim()
                                ? 'Replace Proof'
                                : 'Upload Proof'}
                            </span>
                            <input
                              ref={proofFileInputRef}
                              type="file"
                              accept="image/*,.pdf"
                              disabled={isUploadingProofFile || isSavingProofDeliverables}
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) {
                                  void handleUploadWatermarkedProofFile(file);
                                }
                              }}
                            />
                          </label>
                        )}

                        {isSafeExternalUrl(watermarkedProofUrlInput) && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                openAuthorizedPreview({
                                  name: inferDeliverableFileNameFromUrl(
                                    watermarkedProofUrlInput,
                                    'watermarked_proof'
                                  ),
                                  url: watermarkedProofUrlInput.trim(),
                                  fileType: inferDeliverableFileType(watermarkedProofUrlInput),
                                  storagePath: watermarkedProofStoragePath || undefined,
                                })
                              }
                              className="inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Preview</span>
                            </button>
                            <a
                              href={watermarkedProofUrlInput.trim()}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl transition-colors whitespace-nowrap"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              <span>Open</span>
                            </a>
                          </>
                        )}
                      </div>
                    </div>
                    {watermarkedProofUrlInput.trim() &&
                      !isValidHttpsUrl(watermarkedProofUrlInput) && (
                        <p className="text-xs text-rose-600 font-medium">
                          Watermarked Proof Preview URL must be a verified HTTPS URL.
                        </p>
                      )}
                  </div>

                  {/* Field 2: Final Print-Ready Files URLs (AI, EPS, PDF, 300 DPI PNG) */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor={`final-print-ready-urls-${order.id}`}
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Final Print-Ready Files URLs (AI, EPS, PDF, 300 DPI PNG)
                      </label>
                      {!isCompleted && (
                        <label
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                            isPaymentCleared(order.paymentStatus)
                              ? 'text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border-emerald-200 cursor-pointer'
                              : 'text-slate-400 bg-slate-100 border-slate-200 cursor-not-allowed'
                          }`}
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>
                            {isUploadingFinalFiles
                              ? 'Uploading Print-Ready Files...'
                              : 'Upload Print-Ready Files'}
                          </span>
                          <input
                            ref={finalFilesInputRef}
                            type="file"
                            multiple
                            accept=".ai,.eps,.pdf,.png,.svg,.dst,image/png,application/pdf"
                            disabled={
                              isCompleted ||
                              !isPaymentCleared(order.paymentStatus) ||
                              isUploadingFinalFiles ||
                              isSavingProofDeliverables
                            }
                            className="hidden"
                            onChange={(e) => {
                              const picked = Array.from(e.target.files || []);
                              if (picked.length > 0) {
                                void handleUploadFinalPrintReadyFiles(picked);
                              }
                            }}
                          />
                        </label>
                      )}
                    </div>

                    <textarea
                      id={`final-print-ready-urls-${order.id}`}
                      rows={3}
                      disabled={isCompleted || isUploadingFinalFiles || isSavingProofDeliverables}
                      value={finalPrintReadyUrlsText}
                      onChange={(e) => setFinalPrintReadyUrlsText(e.target.value)}
                      placeholder={'Paste one verified HTTPS URL per line:\nhttps://.../artwork-final.ai\nhttps://.../artwork-final.eps\nhttps://.../artwork-print-ready.pdf\nhttps://.../artwork-300dpi.png'}
                      className="w-full px-3.5 py-2.5 text-xs font-mono bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 disabled:bg-slate-100"
                    />

                    {isUploadingFinalFiles &&
                      Object.keys(finalFilesUploadProgress).length > 0 && (
                        <div className="space-y-1.5">
                          {Object.entries(finalFilesUploadProgress).map(([idx, pct]) => (
                            <div key={idx} className="space-y-1">
                              <div className="flex justify-between text-xs font-mono text-slate-600">
                                <span>File #{Number(idx) + 1}</span>
                                <span className="tabular-nums">{pct}%</span>
                              </div>
                              <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                                <div
                                  className="h-full bg-emerald-600 transition-all"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                    {parseUrlListInput(finalPrintReadyUrlsText).length > 0 && (
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-slate-50/60 overflow-hidden">
                        {parseUrlListInput(finalPrintReadyUrlsText).map((url, idx) => {
                          const meta = finalFileMetaByUrl[url];
                          const valid = isValidHttpsUrl(url);
                          const fileName =
                            meta?.name ||
                            inferDeliverableFileNameFromUrl(url, `print_ready_${idx + 1}`);
                          const formatLabel =
                            meta?.fileType || inferDeliverableFileType(fileName || url);
                          return (
                            <div
                              key={`${url}-${idx}`}
                              className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="font-mono font-semibold text-slate-900 truncate">
                                  {fileName}
                                </div>
                                <div className="text-slate-500 flex items-center gap-2">
                                  <span>{formatLabel}</span>
                                  {!valid && (
                                    <span className="text-rose-600 font-semibold">
                                      Invalid HTTPS URL
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                {valid && isDownloadUnlocked(order) ? (
                                  <a
                                    href={url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-50 rounded-md transition-colors"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    <span>Open</span>
                                  </a>
                                ) : valid ? (
                                  <span
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-400 bg-slate-100 rounded-md"
                                    title="Locked until payment verified and delivery accepted"
                                  >
                                    <Lock className="w-3 h-3 text-slate-400" />
                                    <span>Locked</span>
                                  </span>
                                ) : null}
                                {!isCompleted && (
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveFinalPrintReadyUrl(url)}
                                    className="p-1 text-slate-400 hover:text-rose-600 rounded transition-colors cursor-pointer"
                                    title="Remove URL"
                                    aria-label={`Remove ${fileName}`}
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
                </div>

                {!isCompleted && (
                  <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-end gap-2.5">
                    <button
                      type="button"
                      disabled={
                        isSavingProofDeliverables ||
                        isUploadingProofFile ||
                        isUploadingFinalFiles
                      }
                      onClick={() => handleSaveDeliverablesAndProof(false)}
                      className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-xl transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
                    >
                      {isSavingProofDeliverables ? 'Saving...' : 'Save Deliverables & Proof'}
                    </button>
                    <button
                      type="button"
                      disabled={
                        isSavingProofDeliverables ||
                        isUploadingProofFile ||
                        isUploadingFinalFiles
                      }
                      onClick={() => handleSaveDeliverablesAndProof(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors shadow-xs whitespace-nowrap disabled:opacity-50 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>
                        {isSavingProofDeliverables
                          ? 'Updating Firestore...'
                          : 'Save & Mark Delivered'}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              {/* Upload Deliverables via Firebase Storage */}
              {!isCompleted && deliverableUploadGate.valid === false && (
                <div className="p-5 bg-amber-50 border border-amber-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <Lock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <h3 className="text-sm font-bold text-amber-950">
                        Deliverable Upload Locked Until Payment Verification
                      </h3>
                      <p className="text-xs text-amber-900 mt-1 leading-relaxed">
                        {deliverableUploadGate.error}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('payment')}
                    className="px-4 py-2 text-xs font-bold text-white bg-amber-700 hover:bg-amber-800 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Go to Payment Tab
                  </button>
                </div>
              )}

              {!isCompleted && deliverableUploadGate.valid && (
                <div className="p-5 bg-slate-50 border border-slate-200 rounded-2xl shadow-2xs">
                  <h3 className="text-sm font-bold text-slate-900 mb-1 flex items-center gap-2">
                    <Upload className="w-4.5 h-4.5 text-emerald-600" />
                    <span>Upload Deliverables to Firebase Storage</span>
                  </h3>
                  <p className="text-xs text-slate-500 mb-4">
                    Select one or multiple completed files (.AI, .EPS, .SVG, .PDF, .DST, .PNG). Files are uploaded directly to Firebase Storage and linked in Firestore.
                  </p>

                  <form onSubmit={handleUploadDeliverables} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="sm:col-span-2">
                      <label className="flex flex-col items-center justify-center gap-2 p-5 border-2 border-dashed border-slate-300 hover:border-emerald-500 rounded-2xl bg-white cursor-pointer transition-colors">
                        <Upload className="w-6 h-6 text-emerald-600" />
                        <span className="text-sm font-semibold text-slate-800">
                          {selectedFiles.length > 0
                            ? `${selectedFiles.length} file(s) selected for upload`
                            : 'Click to select deliverable files (multi-file supported)'}
                        </span>
                        {selectedFiles.length > 0 && (
                          <span className="text-xs text-slate-500 font-mono text-center">
                            {selectedFiles.map((f) => f.name).join(', ')}
                          </span>
                        )}
                        <input
                          ref={fileInputRef}
                          type="file"
                          multiple
                          className="hidden"
                          onChange={(e) => setSelectedFiles(Array.from(e.target.files || []))}
                        />
                      </label>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                        File Format / Artifact
                      </label>
                      <select
                        value={delivType}
                        onChange={(e) => setDelivType(e.target.value)}
                        className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 shadow-2xs"
                      >
                        <option value="Vector AI / EPS / SVG">Vector AI / EPS / SVG</option>
                        <option value="Color Separation Film PDF">Color Separation Film PDF</option>
                        <option value="Embroidery DST File">Embroidery DST File</option>
                        <option value="Transparent 300DPI PNG Proof">Transparent 300DPI PNG Proof</option>
                        <option value="Production Spec Sheet">Production Spec Sheet</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                        Version Number
                      </label>
                      <input
                        type="number"
                        min="1"
                        value={delivVersion}
                        onChange={(e) => setDelivVersion(parseInt(e.target.value, 10) || 1)}
                        className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 font-mono shadow-2xs"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                        Production Notes for Client
                      </label>
                      <input
                        type="text"
                        value={delivNotes}
                        onChange={(e) => setDelivNotes(e.target.value)}
                        placeholder="e.g. Spot channels labeled by Pantone. Includes 0.5pt underbase choke."
                        className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600 shadow-2xs"
                      />
                    </div>

                    {isUploadingDeliv && selectedFiles.length > 0 && (
                      <div className="sm:col-span-2 space-y-2">
                        {selectedFiles.map((file, idx) => (
                          <div key={`${file.name}-${idx}`} className="space-y-1">
                            <div className="flex justify-between text-xs font-mono text-slate-700">
                              <span className="truncate">{file.name}</span>
                              <span>{uploadProgressMap[idx] ?? 0}%</span>
                            </div>
                            <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-emerald-600 transition-all"
                                style={{ width: `${uploadProgressMap[idx] ?? 0}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="sm:col-span-2 flex justify-end">
                      <button
                        type="submit"
                        disabled={isUploadingDeliv || selectedFiles.length === 0}
                        className="flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
                      >
                        <Upload className="w-4 h-4" />
                        <span>
                          {isUploadingDeliv
                            ? 'Uploading to Firebase Storage...'
                            : 'Upload & Publish Deliverables'}
                        </span>
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* Client Delivery Acceptance & Revisions Management */}
              <div className="p-5 bg-slate-50 border border-slate-200 rounded-2xl space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <ShieldCheck className="w-4.5 h-4.5 text-emerald-600" />
                      <span>Client Delivery Acceptance &amp; Revision Allowance</span>
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Final unwatermarked print-ready files unlock only after manual payment verification AND client delivery acceptance.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs px-2.5 py-1 rounded-full font-semibold bg-white border border-slate-200 text-slate-700">
                      Remaining Revisions:{' '}
                      <strong className="font-mono text-emerald-700">
                        {(() => {
                          const revInfo = getRemainingRevisions(order.numberOfRevisions, order.revisionHistory);
                          return revInfo.remaining !== null
                            ? `${revInfo.remaining} of ${order.numberOfRevisions ?? 0}`
                            : 'Unlimited';
                        })()}
                      </strong>
                    </span>
                    <span
                      className={`text-xs px-2.5 py-1 rounded-full font-bold border ${
                        isDownloadUnlocked(order)
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {isDownloadUnlocked(order) ? 'Final Downloads Unlocked' : 'Final Downloads Locked'}
                    </span>
                  </div>
                </div>

                {order.acceptedAt ? (
                  <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center gap-2.5 text-xs text-emerald-950 font-medium">
                    <CheckCircle2 className="w-4.5 h-4.5 text-emerald-600 shrink-0" />
                    <span>
                      <strong>Client Accepted Delivery:</strong> Confirmed on{' '}
                      {new Date(order.acceptedAt).toLocaleString()}
                      {(order.clientAcceptanceNotes || order.clientFeedback)
                        ? ` — "${order.clientAcceptanceNotes || order.clientFeedback}"`
                        : ''}
                      .
                    </span>
                  </div>
                ) : (
                  <div className="p-4 bg-white border border-slate-200 rounded-xl space-y-3">
                    <div className="text-xs text-slate-600 leading-relaxed">
                      Clients preview the watermarked proof and can either Accept Delivery (unlocking full unwatermarked files) or Request a Revision. You can also record client response or telephone approval directly here:
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2.5">
                      <input
                        type="text"
                        value={clientActionFeedback}
                        onChange={(e) => setClientActionFeedback(e.target.value)}
                        placeholder="Client feedback notes (required for revisions, optional for acceptance)..."
                        className="flex-1 px-3.5 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600"
                      />
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => setConfirmAction({ type: 'client_accept' })}
                          className="px-3.5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors shadow-2xs disabled:opacity-50 cursor-pointer"
                        >
                          Record Client Acceptance
                        </button>
                        <button
                          type="button"
                          disabled={
                            actionBusy ||
                            getRemainingRevisions(order.numberOfRevisions, order.revisionHistory).isExhausted
                          }
                          onClick={() => {
                            if (!clientActionFeedback.trim() || clientActionFeedback.trim().length < 5) {
                              showError('Please enter at least 5 characters of revision feedback before submitting revision.');
                              return;
                            }
                            setConfirmAction({ type: 'client_revision' });
                          }}
                          className="px-3.5 py-2 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          Record Revision Request
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Deliverables List */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-bold text-slate-900">
                    Published Deliverables & Proof History ({order.deliverables?.length || 0})
                  </h3>
                  {(order.deliverables?.length || 0) > 0 && isDownloadUnlocked(order) && (
                    <button
                      type="button"
                      onClick={handleDownloadAllDeliverables}
                      className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download All Files</span>
                    </button>
                  )}
                </div>

                {order.deliverables?.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                    No deliverables have been uploaded yet for this order.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {order.deliverables.map((deliv) => {
                      const validUrl = isSafeExternalUrl(deliv.url);
                      const canPreview =
                        validUrl &&
                        (isImageFile(deliv.name, deliv.fileType) ||
                          isPdfFile(deliv.name, deliv.fileType));
                      return (
                        <div
                          key={deliv.id}
                          className="p-4 bg-white border border-slate-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-2xs"
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-800 font-extrabold text-sm shrink-0 font-mono">
                              v{deliv.version}
                            </div>
                            <div className="min-w-0">
                              <div className="text-sm font-bold text-slate-900 truncate font-mono">
                                {deliv.name}
                              </div>
                              <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2 mt-0.5">
                                <span>{deliv.fileType}</span>
                                <span>·</span>
                                <span className="font-mono">{deliv.fileSize}</span>
                                <span>·</span>
                                <span>{new Date(deliv.uploadedAt).toLocaleDateString()}</span>
                              </div>
                              {deliv.notes && (
                                <div className="text-xs text-slate-600 mt-1 italic">
                                  &ldquo;{deliv.notes}&rdquo;
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {canPreview && (
                              <button
                                type="button"
                                onClick={() => openAuthorizedPreview(deliv)}
                                className="flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-xl transition-colors cursor-pointer"
                              >
                                <Eye className="w-4 h-4" />
                                <span>Preview</span>
                              </button>
                            )}
                            {validUrl || isValidOrderStoragePath(deliv.storagePath) ? (
                              isDownloadUnlocked(order) ? (
                                <button
                                  type="button"
                                  onClick={() => downloadAuthorizedDeliverable(deliv)}
                                  className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
                                >
                                  <Download className="w-4 h-4" />
                                  <span>Download</span>
                                </button>
                              ) : (
                                <span
                                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-500 bg-slate-100 rounded-xl border border-slate-200"
                                  title="Unlocks when payment is cleared and delivery is accepted by client"
                                >
                                  <Lock className="w-3.5 h-3.5 text-slate-400" />
                                  <span>Download Locked</span>
                                </span>
                              )
                            ) : (
                              <span className="text-xs text-rose-600">Invalid link</span>
                            )}
                            {!isCompleted && (
                              <label
                                className={`inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold rounded-xl border transition-colors cursor-pointer ${
                                  replacingDeliverableId === deliv.id
                                    ? 'text-emerald-700 bg-emerald-50 border-emerald-200 opacity-70'
                                    : 'text-slate-700 bg-white hover:bg-slate-50 border-slate-200'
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
                                className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                                title="Remove Deliverable"
                              >
                                <Trash2 className="w-4 h-4" />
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
              {previewFile && (previewFile.isBlobUrl || isSafeExternalUrl(previewFile.url)) && (
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-slate-900 font-mono truncate">
                      Preview: {previewFile.name}
                    </span>
                    <button
                      type="button"
                      onClick={closePreview}
                      className="text-xs font-bold text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      Close Preview
                    </button>
                  </div>
                  {isPdfFile(previewFile.name, previewFile.fileType) ? (
                    <iframe
                      src={previewFile.url}
                      title={previewFile.name}
                      className="w-full h-96 rounded-xl border border-slate-200 bg-white"
                    />
                  ) : (
                    <div className="bg-white border border-slate-200 rounded-xl p-4 flex justify-center">
                      <img
                        src={previewFile.url}
                        alt={previewFile.name}
                        className="max-h-96 object-contain rounded-lg"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: REVISION HISTORY & ORDER ACTIVITY LOG */}
          {activeTab === 'history' && (
            <div className="space-y-6">
              {/* Revision History */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <RefreshCw className="w-4 h-4 text-rose-600" />
                  <span>Revision History ({order.revisionHistory?.length || 0})</span>
                </h3>
                {(!order.revisionHistory || order.revisionHistory.length === 0) ? (
                  <div className="p-6 text-center text-sm text-slate-500 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                    No client revision rounds recorded for this order.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {order.revisionHistory.map((rev) => (
                      <div
                        key={rev.id}
                        className="p-4 bg-white border border-slate-200 rounded-2xl space-y-2 shadow-2xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-mono font-bold text-slate-900">
                            Revision Round #{rev.round}
                          </span>
                          <span
                            className={`text-xs px-2.5 py-0.5 rounded-full font-bold ${
                              rev.status === 'resolved'
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                : 'bg-rose-50 text-rose-800 border border-rose-200'
                            }`}
                          >
                            {rev.status === 'resolved' ? 'Resolved & Resubmitted' : 'Open'}
                          </span>
                        </div>
                        <p className="text-sm text-slate-800">{rev.feedback}</p>
                        <div className="text-xs text-slate-500 flex flex-wrap gap-3">
                          <span>Requested: {new Date(rev.requestedAt).toLocaleString()}</span>
                          {rev.resolvedAt && (
                            <span>Resolved: {new Date(rev.resolvedAt).toLocaleString()}</span>
                          )}
                        </div>
                        {rev.resolutionNotes && (
                          <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-1.5">
                            <strong>Admin Resolution:</strong> {rev.resolutionNotes}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Full Order Activity History */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <History className="w-4 h-4 text-emerald-600" />
                  <span>Order Activity History ({order.activityHistory?.length || 0})</span>
                </h3>
                {(!order.activityHistory || order.activityHistory.length === 0) ? (
                  <div className="p-6 text-center text-sm text-slate-500 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                    Activity events will appear here automatically as status, payment, and deliverable actions occur.
                  </div>
                ) : (
                  <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100 overflow-hidden shadow-2xs">
                    {[...order.activityHistory].reverse().map((act) => (
                      <div key={act.id} className="p-4 flex items-start justify-between gap-4">
                        <div>
                          <div className="text-sm font-bold text-slate-900">{act.action}</div>
                          <div className="text-xs text-slate-600 mt-0.5">{act.details}</div>
                          {act.actorEmail && (
                            <div className="text-xs text-slate-400 font-mono mt-1">
                              Actor ({act.actorRole}): {act.actorEmail}
                            </div>
                          )}
                        </div>
                        <span className="text-xs text-slate-500 whitespace-nowrap font-mono">
                          {new Date(act.timestamp).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: CLIENT CHAT */}
          {activeTab === 'chat' && (
            <div className="flex flex-col h-[520px] bg-slate-50 border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
              <div className="px-5 py-3.5 bg-white border-b border-slate-200 flex items-center justify-between text-sm">
                <div className="flex items-center gap-2.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500"></span>
                  <span className="font-bold text-slate-900">Order Chat: {order.clientName}</span>
                  <span className="text-xs text-slate-500">({order.clientEmail})</span>
                </div>
                <div className="text-xs text-slate-500 font-medium">Real-time Firestore</div>
              </div>

              <div className="flex-1 p-5 overflow-y-auto space-y-3.5 bg-slate-50">
                {messagesLoading ? (
                  <div className="py-12 text-center text-sm text-slate-500">Loading chat thread...</div>
                ) : messages.length === 0 ? (
                  <div className="py-16 text-center text-sm text-slate-500 space-y-2">
                    <MessageSquare className="w-8 h-8 mx-auto text-slate-300" />
                    <p className="font-medium text-slate-700">No messages in this order thread yet.</p>
                    <p className="text-xs text-slate-500">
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
                        <div className="flex items-center gap-1.5 text-xs text-slate-500 mb-1">
                          <span className={`font-bold ${isAdminMsg ? 'text-emerald-800' : 'text-slate-700'}`}>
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
                          className={`p-3.5 rounded-2xl text-sm leading-relaxed whitespace-pre-wrap shadow-2xs space-y-2 ${
                            isAdminMsg
                              ? 'bg-emerald-600 text-white rounded-tr-xs'
                              : 'bg-white text-slate-900 border border-slate-200 rounded-tl-xs'
                          }`}
                        >
                          {m.content ? (
                            <div>{m.content}</div>
                          ) : !hasAttachments ? (
                            <div className={isAdminMsg ? 'text-emerald-100 italic text-xs' : 'text-slate-400 italic text-xs'}>
                              (Empty message)
                            </div>
                          ) : null}
                          {hasAttachments && (
                            <div className="space-y-1 pt-1">
                              {m.attachments!.map((att, idx) =>
                                att.url && isSafeExternalUrl(att.url) ? (
                                  <a
                                    key={`${m.id}_att_${idx}`}
                                    href={att.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={`flex items-center gap-1.5 text-xs underline ${
                                      isAdminMsg ? 'text-emerald-50 hover:text-white' : 'text-emerald-700 hover:text-emerald-800'
                                    }`}
                                  >
                                    <Paperclip className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{att.name}</span>
                                  </a>
                                ) : (
                                  <div
                                    key={`${m.id}_att_${idx}`}
                                    className="flex items-center gap-1.5 text-xs opacity-90"
                                  >
                                    <Paperclip className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{att.name}</span>
                                  </div>
                                )
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="px-4 py-2.5 bg-white border-t border-slate-200 flex items-center gap-2 overflow-x-auto scrollbar-none text-xs">
                <span className="text-slate-500 shrink-0 font-semibold">Quick Replies:</span>
                <button
                  type="button"
                  onClick={() =>
                    setChatInput(
                      'Brief received! Reviewing design feasibility and Pantone requirements now.'
                    )
                  }
                  className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 whitespace-nowrap font-medium cursor-pointer"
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
                  className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 whitespace-nowrap font-medium cursor-pointer"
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
                  className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 whitespace-nowrap font-medium cursor-pointer"
                >
                  Proof Uploaded
                </button>
              </div>

              <form onSubmit={handleSendChatMessage} className="p-3 bg-white border-t border-slate-200 flex items-center gap-2.5">
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Type an artwork update or message to client..."
                  className="flex-1 px-4 py-2.5 text-sm bg-slate-50 border border-slate-300 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-emerald-600 focus:bg-white focus:ring-2 focus:ring-emerald-500/20"
                />
                <button
                  type="submit"
                  disabled={sendingMsg || !chatInput.trim()}
                  className="flex items-center gap-1.5 px-5 py-2.5 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors disabled:opacity-50 cursor-pointer shadow-xs"
                >
                  <Send className="w-4 h-4" />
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
          <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
            Provider Transaction Reference (Optional)
          </label>
          <input
            type="text"
            value={paymentReference}
            onChange={(e) => setPaymentReference(e.target.value)}
            placeholder="e.g. Stripe ch_3Q..., PayPal ID, Wise Ref"
            className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 font-mono focus:outline-none focus:border-emerald-600"
          />
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmAction?.type === 'resubmit_revision'}
        title={`Complete Revision & Resubmit ${order.orderNumber}?`}
        description="This marks the active client revision as resolved, updates order status back to Delivered, and notifies the client to preview and accept or request another revision."
        confirmLabel="Confirm Revision Completed / Resubmit"
        variant="emerald"
        busy={actionBusy}
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmDialog
        open={confirmAction?.type === 'remove_deliverable'}
        title="Remove Deliverable File?"
        description={`Delete "${
          confirmAction?.type === 'remove_deliverable' ? confirmAction.deliverable.name : ''
        }" from Firestore and Firebase Storage?`}
        confirmLabel="Delete Deliverable"
        variant="danger"
        busy={actionBusy}
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmDialog
        open={confirmAction?.type === 'client_accept'}
        title={`Confirm Client Acceptance for ${order.orderNumber}?`}
        description="This records client acceptance of the delivered proof, moves the order status to Completed, sets acceptedAt, and unlocks the unwatermarked final print-ready files."
        confirmLabel="Record Client Acceptance"
        variant="emerald"
        busy={actionBusy}
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      >
        <div>
          <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
            Client Feedback / Confirmation Note (Optional)
          </label>
          <input
            type="text"
            value={clientActionFeedback}
            onChange={(e) => setClientActionFeedback(e.target.value)}
            placeholder="e.g. Approved via email, looks great!"
            className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-emerald-600"
          />
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmAction?.type === 'client_revision'}
        title={`Record Client Revision Request for ${order.orderNumber}?`}
        description="This records client change requests, updates the order status to In Revision, logs the revision round, and alerts the studio team."
        confirmLabel="Submit Revision Request"
        variant="danger"
        busy={actionBusy}
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      >
        <div>
          <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
            Revision Feedback (Required, 5-2000 chars) *
          </label>
          <textarea
            required
            rows={3}
            value={clientActionFeedback}
            onChange={(e) => setClientActionFeedback(e.target.value)}
            placeholder="e.g. Please increase stroke on underbase and change PMS 186 to PMS 185."
            className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-rose-500"
          />
        </div>
      </ConfirmDialog>
    </div>
  );
};
