import { Order, OrderStatus, PaymentStatus } from '../types';
import {
  appendActivityEvent,
  formatCurrency,
  generateNextOrderNumber,
  isPaymentCleared,
  isValidEmail,
  isValidHttpsUrl,
  normalizeArtworkComplexity,
  normalizeCurrency,
  normalizeOrderStatus,
  parseNumberOfItems,
  validateBriefSpecsInput,
  validateNumberOfRevisions,
  validateQuoteAmount,
  validateStatusTransition,
} from './validation';

export function parseIsoTimestamp(value: unknown, fallback?: string): string {
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const seconds =
      typeof record._seconds === 'number'
        ? record._seconds
        : typeof record.seconds === 'number'
        ? record.seconds
        : null;
    if (seconds !== null && Number.isFinite(seconds)) {
      return new Date(seconds * 1000).toISOString();
    }
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
    return value;
  }
  return fallback || new Date().toISOString();
}

export function mapFirestoreDocToOrder(docSnap: {
  id: string;
  data: () => Record<string, unknown>;
}): Order {
  const data = docSnap.data();
  const createdAt = parseIsoTimestamp(
    data.createdAt ?? data.submittedAt ?? data.created_at ?? data.timestamp
  );
  const rawFilesInput = Array.isArray(data.referenceFiles)
    ? data.referenceFiles
    : Array.isArray(data.files)
    ? data.files
    : Array.isArray(data.attachments)
    ? data.attachments
    : [];
  const rawFiles = rawFilesInput
    .map((item: unknown, idx: number) => {
      if (typeof item === 'string' && item.trim()) {
        const url = item.trim();
        const tail = url.split('?')[0].split('/').pop() || `reference_${idx + 1}`;
        return {
          id: `ref_${idx + 1}`,
          name: decodeURIComponent(tail).slice(0, 128) || `reference_${idx + 1}`,
          url,
          fileType: 'Reference File',
          fileSize: '',
          uploadedAt: createdAt,
        };
      }
      if (item && typeof item === 'object') {
        const f = item as Record<string, unknown>;
        const url =
          typeof f.url === 'string'
            ? f.url
            : typeof f.downloadUrl === 'string'
            ? f.downloadUrl
            : typeof f.fileUrl === 'string'
            ? f.fileUrl
            : '';
        if (!url.trim()) return null;
        const name =
          typeof f.name === 'string'
            ? f.name
            : typeof f.fileName === 'string'
            ? f.fileName
            : typeof f.title === 'string'
            ? f.title
            : `reference_${idx + 1}`;
        return {
          id: typeof f.id === 'string' && f.id.trim() ? f.id : `ref_${idx + 1}`,
          name,
          url: url.trim(),
          fileType:
            typeof f.fileType === 'string'
              ? f.fileType
              : typeof f.contentType === 'string'
              ? f.contentType
              : 'Reference File',
          fileSize: typeof f.fileSize === 'string' ? f.fileSize : '',
          uploadedAt: f.uploadedAt ? parseIsoTimestamp(f.uploadedAt, createdAt) : createdAt,
        };
      }
      return null;
    })
    .filter((f): f is NonNullable<typeof f> => f !== null);

  const clientAcceptanceNotes =
    typeof data.clientAcceptanceNotes === 'string' && data.clientAcceptanceNotes.trim()
      ? data.clientAcceptanceNotes.trim()
      : typeof data.clientFeedback === 'string' && data.clientFeedback.trim()
      ? data.clientFeedback.trim()
      : undefined;

  return {
    id: docSnap.id,
    orderNumber:
      (typeof data.orderNumber === 'string' && data.orderNumber) ||
      (typeof data.briefNumber === 'string' && data.briefNumber) ||
      `PRA-${docSnap.id.substring(0, 4).toUpperCase()}`,
    clientName:
      (typeof data.clientName === 'string' && data.clientName) ||
      (typeof data.name === 'string' && data.name) ||
      'Anonymous Client',
    clientEmail:
      (typeof data.clientEmail === 'string' && data.clientEmail) ||
      (typeof data.email === 'string' && data.email) ||
      '',
    clientCompany:
      (typeof data.clientCompany === 'string' && data.clientCompany) ||
      (typeof data.company === 'string' && data.company) ||
      '',
    clientPhone:
      (typeof data.clientPhone === 'string' && data.clientPhone) ||
      (typeof data.phone === 'string' && data.phone) ||
      '',
    designName:
      (typeof data.designName === 'string' && data.designName) ||
      (typeof data.artworkTitle === 'string' && data.artworkTitle) ||
      (typeof data.projectTitle === 'string' && data.projectTitle) ||
      (typeof data.title === 'string' && data.title) ||
      'Untitled Artwork',
    serviceType:
      (typeof data.serviceType === 'string' && data.serviceType) ||
      (typeof data.service === 'string' && data.service) ||
      '',
    printMethod:
      (typeof data.printMethod === 'string' && data.printMethod) ||
      (typeof data.method === 'string' && data.method) ||
      '',
    dimensions:
      (typeof data.dimensions === 'string' && data.dimensions) ||
      (typeof data.size === 'string' && data.size) ||
      '',
    colorRequirements:
      (typeof data.colorRequirements === 'string' && data.colorRequirements) ||
      (typeof data.colors === 'string' && data.colors) ||
      '',
    garmentType:
      (typeof data.garmentType === 'string' && data.garmentType) ||
      (typeof data.garment === 'string' && data.garment) ||
      (typeof data.substrate === 'string' && data.substrate) ||
      '',
    turnaroundUrgency:
      (typeof data.turnaroundUrgency === 'string' && data.turnaroundUrgency) ||
      (typeof data.turnaround === 'string' && data.turnaround) ||
      (typeof data.deliveryTime === 'string' && data.deliveryTime) ||
      '',
    numberOfItems: parseNumberOfItems(
      data.numberOfItems ?? data.itemCount ?? data.itemsCount
    ),
    artworkComplexity: normalizeArtworkComplexity(
      data.artworkComplexity ?? data.complexityLevel ?? data.complexity
    ),
    numberOfRevisions:
      typeof data.numberOfRevisions === 'number' && Number.isFinite(data.numberOfRevisions)
        ? data.numberOfRevisions
        : undefined,
    deliveryRevisionsUnlocked:
      typeof data.deliveryRevisionsUnlocked === 'boolean'
        ? data.deliveryRevisionsUnlocked
        : false,
    sourceBriefId:
      typeof data.sourceBriefId === 'string' && data.sourceBriefId.trim()
        ? data.sourceBriefId.trim()
        : undefined,
    clientUid:
      typeof data.clientUid === 'string' && data.clientUid.trim()
        ? data.clientUid.trim()
        : typeof data.userId === 'string' && data.userId.trim()
        ? data.userId.trim()
        : undefined,
    briefInstructions:
      (typeof data.briefInstructions === 'string' && data.briefInstructions) ||
      (typeof data.instructions === 'string' && data.instructions) ||
      (typeof data.description === 'string' && data.description) ||
      (typeof data.notes === 'string' && data.notes) ||
      '',
    emailSent: typeof data.emailSent === 'boolean' ? data.emailSent : undefined,
    emailSentAt: data.emailSentAt ? parseIsoTimestamp(data.emailSentAt, '') : undefined,
    emailDeliveryError:
      typeof data.emailDeliveryError === 'string' && data.emailDeliveryError.trim()
        ? data.emailDeliveryError.trim()
        : undefined,
    lastStatusEmailStage:
      typeof data.lastStatusEmailStage === 'string' && data.lastStatusEmailStage.trim()
        ? data.lastStatusEmailStage.trim()
        : undefined,
    lastStatusEmailProvider:
      typeof data.lastStatusEmailProvider === 'string' && data.lastStatusEmailProvider.trim()
        ? data.lastStatusEmailProvider.trim()
        : undefined,
    lastStatusEmailSentAt: data.lastStatusEmailSentAt
      ? parseIsoTimestamp(data.lastStatusEmailSentAt, '')
      : undefined,
    lastStatusEmailError:
      typeof data.lastStatusEmailError === 'string' && data.lastStatusEmailError.trim()
        ? data.lastStatusEmailError.trim()
        : undefined,
    referenceFiles: rawFiles,
    status: normalizeOrderStatus(data.status),
    quoteAmount:
      data.quoteAmount !== undefined
        ? Number(data.quoteAmount)
        : data.amount !== undefined
        ? Number(data.amount)
        : 0,
    currency: normalizeCurrency(data.currency),
    quoteBreakdown: typeof data.quoteBreakdown === 'string' ? data.quoteBreakdown : '',
    paymentLink:
      (typeof data.paymentLink === 'string' && data.paymentLink) ||
      (typeof data.paymentUrl === 'string' && data.paymentUrl) ||
      '',
    paymentInstructions:
      typeof data.paymentInstructions === 'string' ? data.paymentInstructions : '',
    paymentStatus:
      (typeof data.paymentStatus === 'string' && data.paymentStatus
        ? (data.paymentStatus as Order['paymentStatus'])
        : 'Unquoted'),
    paymentRequestedAt: data.paymentRequestedAt
      ? parseIsoTimestamp(data.paymentRequestedAt, '')
      : undefined,
    paymentRequestedBy:
      typeof data.paymentRequestedBy === 'string' ? data.paymentRequestedBy : undefined,
    paymentVerifiedAt: data.paymentVerifiedAt
      ? parseIsoTimestamp(data.paymentVerifiedAt, '')
      : undefined,
    paymentVerifiedBy:
      typeof data.paymentVerifiedBy === 'string' ? data.paymentVerifiedBy : undefined,
    paymentReference:
      typeof data.paymentReference === 'string' ? data.paymentReference : undefined,
    clientPaymentConfirmedAt: data.clientPaymentConfirmedAt
      ? parseIsoTimestamp(data.clientPaymentConfirmedAt, '')
      : data.paymentClaimedAt
      ? parseIsoTimestamp(data.paymentClaimedAt, '')
      : undefined,
    clientPaymentReference:
      typeof data.clientPaymentReference === 'string' && data.clientPaymentReference.trim()
        ? data.clientPaymentReference.trim()
        : undefined,
    deliverables: Array.isArray(data.deliverables) ? data.deliverables : [],
    deliverableSummaries: Array.isArray(data.deliverableSummaries) ? data.deliverableSummaries : undefined,
    proofUrl:
      typeof data.proofUrl === 'string' && data.proofUrl.trim()
        ? data.proofUrl.trim()
        : undefined,
    finalFilesUrl:
      typeof data.finalFilesUrl === 'string' && data.finalFilesUrl.trim()
        ? data.finalFilesUrl.trim()
        : undefined,
    watermarkedProofUrl:
      typeof data.watermarkedProofUrl === 'string' && data.watermarkedProofUrl.trim()
        ? data.watermarkedProofUrl.trim()
        : undefined,
    watermarkedProofStoragePath:
      typeof data.watermarkedProofStoragePath === 'string' &&
      data.watermarkedProofStoragePath.trim()
        ? data.watermarkedProofStoragePath.trim()
        : undefined,
    finalPrintReadyUrls: Array.isArray(data.finalPrintReadyUrls)
      ? data.finalPrintReadyUrls.filter(
          (u: unknown): u is string => typeof u === 'string' && Boolean(u.trim())
        )
      : undefined,
    proofReadyAt: data.proofReadyAt ? parseIsoTimestamp(data.proofReadyAt, '') : undefined,
    reviewNotes:
      (typeof data.reviewNotes === 'string' && data.reviewNotes) ||
      (typeof data.clientReviewUpdate === 'string' && data.clientReviewUpdate) ||
      '',
    clientReviewUpdate:
      (typeof data.clientReviewUpdate === 'string' && data.clientReviewUpdate) ||
      (typeof data.reviewNotes === 'string' && data.reviewNotes) ||
      '',
    reviewRecordedAt: data.reviewRecordedAt
      ? parseIsoTimestamp(data.reviewRecordedAt, '')
      : undefined,
    reviewRecordedBy:
      typeof data.reviewRecordedBy === 'string' ? data.reviewRecordedBy : undefined,
    revisionNotes: typeof data.revisionNotes === 'string' ? data.revisionNotes : '',
    revisionRequestedAt: data.revisionRequestedAt
      ? parseIsoTimestamp(data.revisionRequestedAt, '')
      : undefined,
    revisionHistory: Array.isArray(data.revisionHistory) ? data.revisionHistory : [],
    activityHistory: Array.isArray(data.activityHistory) ? data.activityHistory : [],
    acceptedAt: data.acceptedAt ? parseIsoTimestamp(data.acceptedAt, '') : undefined,
    clientAcceptanceNotes,
    clientFeedback: clientAcceptanceNotes,
    internalAdminNotes:
      typeof data.internalAdminNotes === 'string' ? data.internalAdminNotes : '',
    createdAt,
    updatedAt: parseIsoTimestamp(data.updatedAt ?? data.updated_at, createdAt),
  };
}

export interface BuildNewBriefPayloadParams {
  orderId: string;
  orderData: Partial<Order>;
  existingOrders: Array<Pick<Order, 'orderNumber' | 'clientEmail' | 'clientUid'>>;
  adminEmail?: string | null;
  now?: string;
}

export function buildNewBriefFirestorePayload({
  orderId,
  orderData,
  existingOrders,
  adminEmail,
  now = new Date().toISOString(),
}: BuildNewBriefPayloadParams): {
  orderNumber: string;
  initialStatus: OrderStatus;
  initialPaymentStatus: PaymentStatus;
  documentData: Record<string, unknown>;
} {
  const specsCheck = validateBriefSpecsInput({
    numberOfItems: orderData.numberOfItems,
    artworkComplexity: orderData.artworkComplexity,
  });
  if (specsCheck.valid === false) {
    throw new Error(specsCheck.error);
  }

  const revCheck = validateNumberOfRevisions(orderData.numberOfRevisions);
  if (revCheck.valid === false) {
    throw new Error(revCheck.error);
  }

  const quoteCheck = validateQuoteAmount(orderData.quoteAmount ?? 0);
  if (quoteCheck.valid === false) {
    throw new Error(quoteCheck.error);
  }

  const cleanPaymentLink = (orderData.paymentLink || '').trim();
  if (cleanPaymentLink && !isValidHttpsUrl(cleanPaymentLink)) {
    throw new Error('Custom Payment Link must be a valid verified HTTPS URL.');
  }

  const clientName = (orderData.clientName || '').trim().slice(0, 100);
  if (!clientName) {
    throw new Error('Client Name is required.');
  }

  const clientEmail = (orderData.clientEmail || '').trim().toLowerCase().slice(0, 128);
  if (!isValidEmail(clientEmail)) {
    throw new Error('Valid Client Email address is required.');
  }

  const designName = (orderData.designName || '').trim().slice(0, 128);
  if (!designName) {
    throw new Error('Brief Title is required.');
  }

  const hasQuoteOrLink = quoteCheck.value > 0 || Boolean(cleanPaymentLink);
  const initialPaymentStatus: PaymentStatus =
    orderData.paymentStatus || (hasQuoteOrLink ? 'Pending Payment' : 'Unquoted');
  const initialStatus: OrderStatus = normalizeOrderStatus(
    orderData.status || (hasQuoteOrLink ? 'Payment Pending' : 'Under Review')
  );

  const transitionCheck = validateStatusTransition(
    'Under Review',
    initialStatus,
    initialPaymentStatus
  );
  if (transitionCheck.valid === false) {
    throw new Error(transitionCheck.error);
  }

  if (
    Array.isArray(orderData.deliverables) &&
    orderData.deliverables.length > 0 &&
    !isPaymentCleared(initialPaymentStatus)
  ) {
    throw new Error('Deliverables cannot be attached before payment is verified or waived.');
  }

  const explicitClientUid =
    typeof orderData.clientUid === 'string' ? orderData.clientUid.trim().slice(0, 128) : '';
  const matchedClientUid =
    explicitClientUid ||
    existingOrders
      .find(
        (o) =>
          typeof o.clientEmail === 'string' &&
          o.clientEmail.trim().toLowerCase() === clientEmail &&
          typeof o.clientUid === 'string' &&
          Boolean(o.clientUid.trim())
      )
      ?.clientUid?.trim() ||
    '';

  const resolvedSourceBriefId = orderData.sourceBriefId?.trim() || orderId;
  const orderNumber =
    orderData.orderNumber?.trim() ||
    generateNextOrderNumber(existingOrders.map((o) => o.orderNumber));

  const clientCompany = (orderData.clientCompany || '').trim().slice(0, 128);
  const clientPhone = (orderData.clientPhone || '').trim().slice(0, 32);
  const turnaroundUrgency = (orderData.turnaroundUrgency || '').trim().slice(0, 64);
  const briefInstructions = (orderData.briefInstructions || '').trim().slice(0, 4000);
  const currency = normalizeCurrency(orderData.currency || 'USD');
  const referenceFiles = Array.isArray(orderData.referenceFiles) ? orderData.referenceFiles : [];

  const initialHistory = appendActivityEvent([], {
    eventKey: `brief_created_${orderNumber}`,
    action: 'Brief Submitted',
    details: `Order ${orderNumber} created for ${clientName}.`,
    actorRole: 'admin',
    actorEmail: adminEmail || undefined,
    timestamp: now,
  });

  const documentData: Record<string, unknown> = {
    orderNumber,
    briefNumber: orderNumber,
    sourceBriefId: resolvedSourceBriefId,
    sourceOrderId: orderId,
    clientName,
    name: clientName,
    clientEmail,
    email: clientEmail,
    clientCompany,
    company: clientCompany,
    clientPhone,
    phone: clientPhone,
    designName,
    artworkTitle: designName,
    title: designName,
    projectTitle: designName,
    serviceType: orderData.serviceType || '',
    printMethod: orderData.printMethod || '',
    dimensions: orderData.dimensions || '',
    colorRequirements: orderData.colorRequirements || '',
    garmentType: orderData.garmentType || '',
    turnaroundUrgency,
    deliveryTime: turnaroundUrgency,
    turnaround: turnaroundUrgency,
    briefInstructions,
    description: briefInstructions,
    instructions: briefInstructions,
    referenceFiles,
    files: referenceFiles,
    status: initialStatus,
    quoteAmount: quoteCheck.value,
    amount: quoteCheck.value,
    currency,
    quoteBreakdown: orderData.quoteBreakdown || '',
    paymentLink: cleanPaymentLink,
    paymentUrl: cleanPaymentLink,
    paymentInstructions: orderData.paymentInstructions || '',
    paymentStatus: initialPaymentStatus,
    deliverables: orderData.deliverables || [],
    deliverableSummaries: [],
    finalPrintReadyUrls: [],
    downloadUnlocked: false,
    proofUrl: '',
    finalFilesUrl: '',
    watermarkedProofUrl: '',
    revisionNotes: orderData.revisionNotes || '',
    revisionHistory: [],
    activityHistory: initialHistory,
    internalAdminNotes: orderData.internalAdminNotes || '',
    createdAt: now,
    submittedAt: now,
    updatedAt: now,
    lastSyncedBy: 'admin_panel',
  };

  if (initialPaymentStatus === 'Pending Payment') {
    const formattedAmount = formatCurrency(quoteCheck.value, currency);
    documentData.paymentRequestedAt = now;
    documentData.paymentRequestedBy = adminEmail || 'Admin';
    documentData.clientNotification = {
      type: 'payment_pending',
      title: `Quote ready for ${orderNumber}`,
      message: `Price set to ${formattedAmount}. Status moved to Payment Pending.`,
      createdAt: now,
    };
  }

  if (specsCheck.numberOfItems !== null) {
    documentData.numberOfItems = specsCheck.numberOfItems;
    documentData.itemCount = specsCheck.numberOfItems;
  }
  if (specsCheck.artworkComplexity !== null) {
    documentData.artworkComplexity = specsCheck.artworkComplexity;
    documentData.complexityLevel = specsCheck.artworkComplexity;
  }
  if (revCheck.value !== null) {
    documentData.numberOfRevisions = revCheck.value;
    documentData.revisionsIncluded = revCheck.value;
  }
  if (matchedClientUid) {
    documentData.clientUid = matchedClientUid;
    documentData.userId = matchedClientUid;
  }

  return {
    orderNumber,
    initialStatus,
    initialPaymentStatus,
    documentData,
  };
}

