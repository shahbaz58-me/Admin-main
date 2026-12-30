export type SyncActor = 'client_sync' | 'admin_sync';

export function createSyncToken(actor: SyncActor, eventId?: string): string {
  const cleanEventId = typeof eventId === 'string' ? eventId.trim() : '';
  if (cleanEventId) {
    return `${actor}:${cleanEventId}`.slice(0, 128);
  }
  return `${actor}:${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Detects whether a database update was triggered by the sync layer itself
 * (an echo) rather than a real application write.
 */
export function isSyncEcho(
  afterData: Record<string, unknown>,
  beforeData: Record<string, unknown>,
  ignoreSource: SyncActor
): boolean {
  const afterToken =
    typeof afterData._syncToken === 'string' ? afterData._syncToken.trim() : '';
  const beforeToken =
    typeof beforeData._syncToken === 'string' ? beforeData._syncToken.trim() : '';

  return (
    Boolean(afterToken) &&
    afterToken !== beforeToken &&
    afterData.lastSyncedBy === ignoreSource
  );
}

export interface NormalizedReferenceFile {
  id: string;
  name: string;
  url: string;
  fileType: string;
  fileSize: string;
  uploadedAt: string;
}

function cleanString(value: unknown, maxLength?: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

export function parseSyncTimestamp(value: unknown, fallback: string): string {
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
    return value.trim();
  }
  return fallback;
}

export function normalizeOrderStatus(rawStatus: unknown): string {
  if (typeof rawStatus !== 'string') return 'Under Review';
  const normalized = rawStatus
    .trim()
    .toLowerCase()
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ');
  switch (normalized) {
    case 'brief submitted':
    case 'brief reviewed':
    case 'brief review':
    case 'submitted':
    case 'reviewed':
    case 'new':
    case 'pending':
    case 'under review':
      return 'Under Review';
    case 'payment pending':
    case 'pending payment':
    case 'awaiting payment':
      return 'Payment Pending';
    case 'order in progress':
    case 'in progress':
    case 'processing':
      return 'In Progress';
    case 'ready for review':
    case 'delivered':
      return 'Delivered';
    case 'revision requested':
    case 'revision':
    case 'revisions':
    case 'in revision':
      return 'In Revision';
    case 'order completed':
    case 'completed':
    case 'complete':
    case 'done':
      return 'Completed';
    default:
      return 'Under Review';
  }
}

export function parsePositiveInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1 || num > 100000) {
    return undefined;
  }
  return num;
}

export function parseNonNegativeInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0 || num > 100) {
    return undefined;
  }
  return num;
}

export function normalizeReferenceFiles(
  rawFiles: unknown,
  fallbackTimestamp: string
): NormalizedReferenceFile[] {
  if (!Array.isArray(rawFiles)) return [];
  const normalized: NormalizedReferenceFile[] = [];

  for (let i = 0; i < rawFiles.length; i++) {
    const item = rawFiles[i];
    if (typeof item === 'string' && item.trim()) {
      const url = item.trim();
      const tail = url.split('?')[0].split('/').pop() || `reference_${i + 1}`;
      normalized.push({
        id: `ref_${i + 1}`,
        name: decodeURIComponent(tail).slice(0, 128) || `reference_${i + 1}`,
        url,
        fileType: 'Reference File',
        fileSize: '',
        uploadedAt: fallbackTimestamp,
      });
      continue;
    }

    if (item && typeof item === 'object') {
      const f = item as Record<string, unknown>;
      const url = cleanString(f.url || f.downloadUrl || f.fileUrl || f.src || f.href);
      if (!url) continue;
      const name =
        cleanString(f.name || f.fileName || f.filename || f.title, 128) ||
        `reference_${i + 1}`;
      const id = cleanString(f.id, 128) || `ref_${i + 1}`;
      const fileType =
        cleanString(f.fileType || f.contentType || f.mimeType || f.type, 64) ||
        'Reference File';
      const fileSize =
        cleanString(f.fileSize || f.sizeFormatted, 32) ||
        (typeof f.size === 'number' && Number.isFinite(f.size) ? `${f.size} B` : '');
      const uploadedAt = parseSyncTimestamp(f.uploadedAt || f.createdAt, fallbackTimestamp);

      normalized.push({
        id,
        name,
        url,
        fileType,
        fileSize,
        uploadedAt,
      });
    }
  }

  return normalized;
}

export function extractClientBriefFields(
  rawData: Record<string, unknown>,
  briefId: string,
  nowIso: string
) {
  const createdAt = parseSyncTimestamp(
    rawData.createdAt ?? rawData.submittedAt ?? rawData.created_at ?? rawData.timestamp,
    nowIso
  );
  const updatedAt = parseSyncTimestamp(rawData.updatedAt ?? rawData.updated_at, createdAt);

  const orderNumber =
    cleanString(rawData.orderNumber || rawData.briefNumber, 32) ||
    `PRA-${briefId.substring(0, 4).toUpperCase()}`;
  const clientName =
    cleanString(rawData.clientName || rawData.name || rawData.fullName, 100) ||
    'Anonymous Client';
  const clientEmail = cleanString(rawData.clientEmail || rawData.email, 128).toLowerCase();
  const clientCompany = cleanString(
    rawData.clientCompany || rawData.company || rawData.shopName,
    128
  );
  const clientPhone = cleanString(rawData.clientPhone || rawData.phone, 32);
  const designName =
    cleanString(
      rawData.designName || rawData.artworkTitle || rawData.projectTitle || rawData.title,
      128
    ) || 'Untitled Artwork';
  const briefInstructions = cleanString(
    rawData.briefInstructions || rawData.instructions || rawData.description || rawData.notes,
    4000
  );
  const serviceType = cleanString(rawData.serviceType || rawData.service, 64);
  const printMethod = cleanString(rawData.printMethod || rawData.method, 64);
  const dimensions = cleanString(rawData.dimensions || rawData.size, 64);
  const colorRequirements = cleanString(rawData.colorRequirements || rawData.colors, 256);
  const garmentType = cleanString(
    rawData.garmentType || rawData.garment || rawData.substrate,
    128
  );
  const turnaroundUrgency = cleanString(
    rawData.turnaroundUrgency || rawData.turnaround || rawData.deliveryTime,
    64
  );
  const numberOfItems = parsePositiveInt(
    rawData.numberOfItems ?? rawData.itemCount ?? rawData.itemsCount
  );
  const artworkComplexity = cleanString(
    rawData.artworkComplexity ?? rawData.complexityLevel ?? rawData.complexity,
    64
  );
  const numberOfRevisions = parseNonNegativeInt(
    rawData.numberOfRevisions ?? rawData.revisions ?? rawData.revisionsIncluded
  );
  const referenceFiles = normalizeReferenceFiles(
    rawData.referenceFiles ?? rawData.files ?? rawData.attachments,
    createdAt
  );
  const clientUid = cleanString(rawData.clientUid || rawData.userId || rawData.uid, 128);
  const status = normalizeOrderStatus(rawData.status);

  return {
    orderNumber,
    clientName,
    clientEmail,
    clientCompany,
    clientPhone,
    designName,
    briefInstructions,
    serviceType,
    printMethod,
    dimensions,
    colorRequirements,
    garmentType,
    turnaroundUrgency,
    numberOfItems,
    artworkComplexity,
    numberOfRevisions,
    referenceFiles,
    clientUid,
    status,
    createdAt,
    updatedAt,
  };
}

export function buildNewOrderFromClientBrief(
  rawData: Record<string, unknown>,
  briefId: string,
  nowIso = new Date().toISOString(),
  syncToken = createSyncToken('client_sync')
): Record<string, unknown> {
  const fields = extractClientBriefFields(rawData, briefId, nowIso);
  const orderDoc: Record<string, unknown> = {
    orderNumber: fields.orderNumber,
    clientName: fields.clientName,
    clientEmail: fields.clientEmail,
    clientCompany: fields.clientCompany,
    clientPhone: fields.clientPhone,
    designName: fields.designName,
    serviceType: fields.serviceType,
    printMethod: fields.printMethod,
    dimensions: fields.dimensions,
    colorRequirements: fields.colorRequirements,
    garmentType: fields.garmentType,
    turnaroundUrgency: fields.turnaroundUrgency,
    briefInstructions: fields.briefInstructions,
    referenceFiles: fields.referenceFiles,
    sourceBriefId: briefId,
    status: fields.status,
    paymentStatus: 'Unquoted',
    quoteAmount: 0,
    currency: 'USD',
    paymentLink: '',
    deliverables: [],
    revisionHistory: [],
    activityHistory: [
      {
        id: `brief_synced_${briefId}`,
        eventKey: `brief_synced_${briefId}`,
        action: 'Brief Submitted',
        details: `Client brief ${fields.orderNumber} synchronized from Client Database.`,
        actorRole: 'client',
        actorEmail: fields.clientEmail || undefined,
        timestamp: fields.createdAt,
      },
    ].map((entry) => {
      if (!entry.actorEmail) {
        const { actorEmail: _removed, ...rest } = entry;
        return rest;
      }
      return entry;
    }),
    createdAt: fields.createdAt,
    updatedAt: fields.updatedAt,
    lastSyncedBy: 'client_sync',
    _syncToken: syncToken,
  };

  if (fields.numberOfItems !== undefined) {
    orderDoc.numberOfItems = fields.numberOfItems;
  }
  if (fields.artworkComplexity) {
    orderDoc.artworkComplexity = fields.artworkComplexity;
  }
  if (fields.numberOfRevisions !== undefined) {
    orderDoc.numberOfRevisions = fields.numberOfRevisions;
  }
  if (fields.clientUid) {
    orderDoc.clientUid = fields.clientUid;
  }

  return orderDoc;
}

export function buildOrderUpdateFromClientBrief(
  newData: Record<string, unknown>,
  oldData: Record<string, unknown>,
  existingOrder: Record<string, unknown>,
  briefId: string,
  nowIso = new Date().toISOString(),
  syncToken = createSyncToken('client_sync')
): Record<string, unknown> | null {
  if (isSyncEcho(newData, oldData, 'admin_sync')) {
    return null;
  }

  const next = extractClientBriefFields(newData, briefId, nowIso);
  const prev = extractClientBriefFields(oldData, briefId, nowIso);
  const updatePayload: Record<string, unknown> = {};

  const assignIfChanged = (key: string, nextVal: unknown, currentVal: unknown) => {
    if (nextVal === undefined) return;
    if (JSON.stringify(nextVal) !== JSON.stringify(currentVal)) {
      updatePayload[key] = nextVal;
    }
  };

  if (next.orderNumber !== prev.orderNumber || !existingOrder.orderNumber) {
    assignIfChanged('orderNumber', next.orderNumber, existingOrder.orderNumber);
  }
  if (next.clientName !== 'Anonymous Client' || !existingOrder.clientName) {
    assignIfChanged('clientName', next.clientName, existingOrder.clientName);
  }
  if (next.clientEmail) {
    assignIfChanged('clientEmail', next.clientEmail, existingOrder.clientEmail);
  }
  if (next.clientCompany || next.clientCompany !== prev.clientCompany) {
    assignIfChanged('clientCompany', next.clientCompany, existingOrder.clientCompany);
  }
  if (next.clientPhone || next.clientPhone !== prev.clientPhone) {
    assignIfChanged('clientPhone', next.clientPhone, existingOrder.clientPhone);
  }
  if (next.designName !== 'Untitled Artwork' || !existingOrder.designName) {
    assignIfChanged('designName', next.designName, existingOrder.designName);
  }
  if (next.briefInstructions || next.briefInstructions !== prev.briefInstructions) {
    assignIfChanged('briefInstructions', next.briefInstructions, existingOrder.briefInstructions);
  }
  if (next.serviceType || next.serviceType !== prev.serviceType) {
    assignIfChanged('serviceType', next.serviceType, existingOrder.serviceType);
  }
  if (next.printMethod || next.printMethod !== prev.printMethod) {
    assignIfChanged('printMethod', next.printMethod, existingOrder.printMethod);
  }
  if (next.dimensions || next.dimensions !== prev.dimensions) {
    assignIfChanged('dimensions', next.dimensions, existingOrder.dimensions);
  }
  if (next.colorRequirements || next.colorRequirements !== prev.colorRequirements) {
    assignIfChanged('colorRequirements', next.colorRequirements, existingOrder.colorRequirements);
  }
  if (next.garmentType || next.garmentType !== prev.garmentType) {
    assignIfChanged('garmentType', next.garmentType, existingOrder.garmentType);
  }
  if (
    next.turnaroundUrgency &&
    existingOrder.paymentStatus !== 'Paid' &&
    next.turnaroundUrgency !== prev.turnaroundUrgency
  ) {
    assignIfChanged('turnaroundUrgency', next.turnaroundUrgency, existingOrder.turnaroundUrgency);
  }
  if (next.numberOfItems !== undefined) {
    assignIfChanged('numberOfItems', next.numberOfItems, existingOrder.numberOfItems);
  }
  if (next.artworkComplexity) {
    assignIfChanged('artworkComplexity', next.artworkComplexity, existingOrder.artworkComplexity);
  }
  if (
    next.numberOfRevisions !== undefined &&
    existingOrder.paymentStatus !== 'Paid' &&
    next.numberOfRevisions !== prev.numberOfRevisions
  ) {
    assignIfChanged('numberOfRevisions', next.numberOfRevisions, existingOrder.numberOfRevisions);
  }
  if (next.referenceFiles.length > 0 || prev.referenceFiles.length > 0) {
    assignIfChanged('referenceFiles', next.referenceFiles, existingOrder.referenceFiles);
  }
  if (next.clientUid && !existingOrder.clientUid) {
    updatePayload.clientUid = next.clientUid;
  }
  if (!existingOrder.sourceBriefId) {
    updatePayload.sourceBriefId = briefId;
  }

  const clientPaymentTime =
    newData.clientPaymentConfirmedAt ??
    newData.paymentClaimedAt ??
    newData.paymentConfirmationSubmittedAt;
  if (clientPaymentTime) {
    const claimedIso = parseSyncTimestamp(clientPaymentTime, nowIso);
    assignIfChanged('clientPaymentConfirmedAt', claimedIso, existingOrder.clientPaymentConfirmedAt);
  }
  const clientPayRef = cleanString(
    newData.clientPaymentReference ?? newData.paymentReference,
    128
  );
  if (
    clientPayRef &&
    newData.clientPaymentConfirmedAt !== undefined &&
    existingOrder.paymentStatus !== 'Paid'
  ) {
    assignIfChanged('clientPaymentReference', clientPayRef, existingOrder.clientPaymentReference);
  }

  const existingStatus = normalizeOrderStatus(existingOrder.status);
  const clientCleared = isClearedPaymentStatus(existingOrder.paymentStatus);
  if (
    (existingStatus === 'Delivered' || existingStatus === 'In Revision') &&
    next.status === 'In Revision'
  ) {
    updatePayload.status = 'In Revision';
  } else if (
    clientCleared &&
    (existingStatus === 'Delivered' || existingStatus === 'In Revision') &&
    next.status === 'Completed'
  ) {
    updatePayload.status = 'Completed';
  }

  if (typeof newData.revisionNotes === 'string' && newData.revisionNotes.trim()) {
    assignIfChanged(
      'revisionNotes',
      newData.revisionNotes.trim().slice(0, 2000),
      existingOrder.revisionNotes
    );
  }
  if (newData.revisionRequestedAt) {
    const revAt = parseSyncTimestamp(newData.revisionRequestedAt, nowIso);
    assignIfChanged('revisionRequestedAt', revAt, existingOrder.revisionRequestedAt);
  }
  if (Array.isArray(newData.revisionHistory) && newData.revisionHistory.length > 0) {
    assignIfChanged('revisionHistory', newData.revisionHistory, existingOrder.revisionHistory);
  }
  if (newData.acceptedAt && clientCleared) {
    const accAt = parseSyncTimestamp(newData.acceptedAt, nowIso);
    assignIfChanged('acceptedAt', accAt, existingOrder.acceptedAt);
  }
  const accNotes = cleanString(
    newData.clientAcceptanceNotes ?? newData.clientFeedback,
    1000
  );
  if (accNotes && clientCleared) {
    assignIfChanged('clientAcceptanceNotes', accNotes, existingOrder.clientAcceptanceNotes);
    assignIfChanged('clientFeedback', accNotes, existingOrder.clientFeedback);
  }

  if (Object.keys(updatePayload).length === 0) {
    return null;
  }

  updatePayload.updatedAt = nowIso;
  updatePayload.lastSyncedBy = 'client_sync';
  updatePayload._syncToken = syncToken;
  return updatePayload;
}

export function resolveTargetBriefId(
  orderData: Record<string, unknown>,
  orderId: string
): string {
  const sourceBriefId = cleanString(orderData.sourceBriefId, 128);
  return sourceBriefId || orderId;
}

export function isClearedPaymentStatus(status: unknown): boolean {
  return status === 'Paid' || status === 'Waived';
}

export function isOrderDownloadUnlocked(orderData: Record<string, unknown>): boolean {
  if (!isClearedPaymentStatus(orderData.paymentStatus)) {
    return false;
  }
  const normalizedStatus = normalizeOrderStatus(orderData.status);
  const hasAcceptedAt =
    typeof orderData.acceptedAt === 'string'
      ? orderData.acceptedAt.trim() !== ''
      : Boolean(orderData.acceptedAt);
  return normalizedStatus === 'Completed' || hasAcceptedAt;
}

export function selectLastDeliveredFiles<T extends object>(
  rawDeliverables: unknown
): T[] {
  if (!Array.isArray(rawDeliverables) || rawDeliverables.length === 0) {
    return [];
  }

  let bestItem: T | null = null;
  let bestVersion = -Infinity;
  let bestTimestamp = -Infinity;
  let bestIndex = -1;

  for (let i = 0; i < rawDeliverables.length; i++) {
    const candidate = rawDeliverables[i];
    if (!candidate || typeof candidate !== 'object') continue;
    const record = candidate as Record<string, unknown>;

    const version =
      typeof record.version === 'number' && Number.isFinite(record.version)
        ? record.version
        : 0;
    const rawTs = record.uploadedAt ?? record.createdAt ?? record.created_at;
    const parsedTs =
      typeof rawTs === 'string' || typeof rawTs === 'number'
        ? Date.parse(parseSyncTimestamp(rawTs, ''))
        : NaN;
    const ts = Number.isFinite(parsedTs) ? parsedTs : -Infinity;

    const isNewer =
      bestItem === null ||
      version > bestVersion ||
      (version === bestVersion && ts > bestTimestamp) ||
      (version === bestVersion && ts === bestTimestamp && i > bestIndex);

    if (isNewer) {
      bestItem = candidate as T;
      bestVersion = version;
      bestTimestamp = ts;
      bestIndex = i;
    }
  }

  return bestItem ? [bestItem] : [];
}

export function selectLastFinalPrintReadyUrls(
  rawFinalUrls: unknown,
  latestDeliverables: unknown[]
): string[] {
  for (const item of latestDeliverables) {
    if (item && typeof item === 'object') {
      const url = cleanString((item as Record<string, unknown>).url, 2048);
      if (url) {
        return [url];
      }
    }
  }

  if (!Array.isArray(rawFinalUrls) || rawFinalUrls.length === 0) {
    return [];
  }

  const validUrls = rawFinalUrls
    .map((u) => cleanString(u, 2048))
    .filter((u) => Boolean(u));
  if (validUrls.length === 0) {
    return [];
  }

  return [validUrls[validUrls.length - 1]];
}

export function buildDeliverableSummaries(
  rawDeliverables: unknown
): Array<{
  id: string;
  name: string;
  version: number;
  fileType: string;
  fileSize: string;
  uploadedAt: string;
  notes?: string;
}> {
  if (!Array.isArray(rawDeliverables)) return [];
  const latestOnly = selectLastDeliveredFiles<Record<string, unknown>>(rawDeliverables);
  const summaries: Array<{
    id: string;
    name: string;
    version: number;
    fileType: string;
    fileSize: string;
    uploadedAt: string;
    notes?: string;
  }> = [];

  for (let i = 0; i < latestOnly.length; i++) {
    const d = latestOnly[i];
    const summary: {
      id: string;
      name: string;
      version: number;
      fileType: string;
      fileSize: string;
      uploadedAt: string;
      notes?: string;
    } = {
      id: cleanString(d.id, 128) || `deliv_${i + 1}`,
      name: cleanString(d.name, 128) || `deliverable_${i + 1}`,
      version: typeof d.version === 'number' && Number.isFinite(d.version) ? d.version : 1,
      fileType: cleanString(d.fileType, 64) || 'Print-Ready File',
      fileSize: cleanString(d.fileSize, 32) || '',
      uploadedAt: parseSyncTimestamp(d.uploadedAt, new Date().toISOString()),
    };
    const notes = cleanString(d.notes, 500);
    if (notes) {
      summary.notes = notes;
    }
    summaries.push(summary);
  }
  return summaries;
}

export function sanitizeActivityHistoryForClient(rawHistory: unknown): unknown[] {
  if (!Array.isArray(rawHistory)) return [];
  return rawHistory
    .filter((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      const record = entry as Record<string, unknown>;
      const action = typeof record.action === 'string' ? record.action : '';
      const eventKey = typeof record.eventKey === 'string' ? record.eventKey : '';
      if (action === 'Internal Notes Updated' || eventKey.startsWith('internal_')) {
        return false;
      }
      return true;
    })
    .map((entry) => {
      const record = entry as Record<string, unknown>;
      if (record.actorRole === 'client') {
        return entry;
      }
      const { actorEmail: _stripAdminEmail, ...rest } = record;
      if (typeof rest.details === 'string') {
        rest.details = rest.details.replace(
          /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g,
          'Studio Admin'
        );
      }
      return rest;
    });
}

export function buildNewClientBriefFromAdminOrder(
  orderData: Record<string, unknown>,
  orderId: string,
  nowIso = new Date().toISOString(),
  syncToken = createSyncToken('admin_sync')
): Record<string, unknown> | null {
  if (orderData.lastSyncedBy === 'client_sync') {
    return null;
  }

  const createdAt = parseSyncTimestamp(orderData.createdAt, nowIso);
  const updatedAt = parseSyncTimestamp(orderData.updatedAt, createdAt);
  const paymentStatus = cleanString(orderData.paymentStatus, 32) || 'Unquoted';
  const paymentCleared = isClearedPaymentStatus(paymentStatus);
  const downloadUnlocked = isOrderDownloadUnlocked(orderData);
  const normalizedStatus = normalizeOrderStatus(orderData.status);
  const safeStatus =
    !paymentCleared &&
    (normalizedStatus === 'In Progress' ||
      normalizedStatus === 'Delivered' ||
      normalizedStatus === 'In Revision' ||
      normalizedStatus === 'Completed')
      ? paymentStatus === 'Pending Payment'
        ? 'Payment Pending'
        : 'Under Review'
      : normalizedStatus;

  const briefDoc: Record<string, unknown> = {
    orderNumber:
      cleanString(orderData.orderNumber, 32) ||
      `PRA-${orderId.substring(0, 4).toUpperCase()}`,
    clientName: cleanString(orderData.clientName, 100) || 'Client',
    clientEmail: cleanString(orderData.clientEmail, 128).toLowerCase(),
    clientCompany: cleanString(orderData.clientCompany, 128),
    clientPhone: cleanString(orderData.clientPhone, 32),
    designName: cleanString(orderData.designName, 128) || 'Untitled Artwork',
    serviceType: cleanString(orderData.serviceType, 64),
    printMethod: cleanString(orderData.printMethod, 64),
    dimensions: cleanString(orderData.dimensions, 64),
    colorRequirements: cleanString(orderData.colorRequirements, 256),
    garmentType: cleanString(orderData.garmentType, 128),
    turnaroundUrgency: cleanString(orderData.turnaroundUrgency, 64),
    deliveryTime: cleanString(orderData.turnaroundUrgency || orderData.deliveryTime, 64),
    deliveryRevisionsUnlocked: Boolean(orderData.deliveryRevisionsUnlocked),
    briefInstructions: cleanString(orderData.briefInstructions, 4000),
    referenceFiles: Array.isArray(orderData.referenceFiles)
      ? orderData.referenceFiles
      : [],
    status: safeStatus,
    quoteAmount:
      typeof orderData.quoteAmount === 'number' && Number.isFinite(orderData.quoteAmount)
        ? orderData.quoteAmount
        : 0,
    amount:
      typeof orderData.quoteAmount === 'number' && Number.isFinite(orderData.quoteAmount)
        ? orderData.quoteAmount
        : 0,
    currency: cleanString(orderData.currency, 8) || 'USD',
    quoteBreakdown: cleanString(orderData.quoteBreakdown, 1000),
    paymentLink: cleanString(orderData.paymentLink, 2048),
    paymentUrl: cleanString(orderData.paymentLink || orderData.paymentUrl, 2048),
    paymentInstructions: cleanString(orderData.paymentInstructions, 2000),
    paymentStatus,
    deliverableSummaries: buildDeliverableSummaries(orderData.deliverables),
    deliverables: downloadUnlocked ? selectLastDeliveredFiles(orderData.deliverables) : [],
    proofUrl: cleanString(orderData.proofUrl, 2048),
    finalFilesUrl: downloadUnlocked ? cleanString(orderData.finalFilesUrl, 2048) : '',
    watermarkedProofUrl: cleanString(orderData.watermarkedProofUrl, 2048),
    finalPrintReadyUrls: downloadUnlocked
      ? selectLastFinalPrintReadyUrls(
          orderData.finalPrintReadyUrls,
          selectLastDeliveredFiles(orderData.deliverables)
        )
      : [],
    downloadUnlocked,
    revisionHistory: Array.isArray(orderData.revisionHistory)
      ? orderData.revisionHistory
      : [],
    activityHistory: sanitizeActivityHistoryForClient(orderData.activityHistory),
    sourceOrderId: orderId,
    createdAt,
    updatedAt,
    lastSyncedBy: 'admin_sync',
    _syncToken: syncToken,
  };

  const reviewNotes = cleanString(orderData.reviewNotes || orderData.clientReviewUpdate, 2000);
  if (reviewNotes) {
    briefDoc.reviewNotes = reviewNotes;
    briefDoc.clientReviewUpdate = reviewNotes;
  }
  if (orderData.reviewRecordedAt) {
    briefDoc.reviewRecordedAt = parseSyncTimestamp(orderData.reviewRecordedAt, nowIso);
  }
  if (orderData.proofReadyAt) {
    briefDoc.proofReadyAt = parseSyncTimestamp(orderData.proofReadyAt, nowIso);
  }
  if (orderData.acceptedAt) {
    briefDoc.acceptedAt = parseSyncTimestamp(orderData.acceptedAt, nowIso);
  }

  const numberOfItems = parsePositiveInt(orderData.numberOfItems);
  if (numberOfItems !== undefined) {
    briefDoc.numberOfItems = numberOfItems;
  }
  const artworkComplexity = cleanString(orderData.artworkComplexity, 64);
  if (artworkComplexity) {
    briefDoc.artworkComplexity = artworkComplexity;
  }
  const numberOfRevisions = parseNonNegativeInt(orderData.numberOfRevisions);
  if (numberOfRevisions !== undefined) {
    briefDoc.numberOfRevisions = numberOfRevisions;
  }
  const clientUid = cleanString(orderData.clientUid, 128);
  if (clientUid) {
    briefDoc.clientUid = clientUid;
  }
  if (orderData.paymentRequestedAt) {
    briefDoc.paymentRequestedAt = parseSyncTimestamp(orderData.paymentRequestedAt, nowIso);
  }
  if (orderData.paymentVerifiedAt) {
    briefDoc.paymentVerifiedAt = parseSyncTimestamp(orderData.paymentVerifiedAt, nowIso);
  }
  if (orderData.clientNotification && typeof orderData.clientNotification === 'object') {
    briefDoc.clientNotification = orderData.clientNotification;
  }

  return briefDoc;
}

const ADMIN_TO_CLIENT_SYNC_FIELDS = [
  'orderNumber',
  'designName',
  'briefInstructions',
  'numberOfItems',
  'artworkComplexity',
  'turnaroundUrgency',
  'deliveryTime',
  'numberOfRevisions',
  'deliveryRevisionsUnlocked',
  'status',
  'quoteAmount',
  'amount',
  'currency',
  'quoteBreakdown',
  'paymentLink',
  'paymentUrl',
  'paymentInstructions',
  'paymentStatus',
  'paymentRequestedAt',
  'paymentVerifiedAt',
  'reviewNotes',
  'clientReviewUpdate',
  'reviewRecordedAt',
  'deliverables',
  'proofUrl',
  'finalFilesUrl',
  'watermarkedProofUrl',
  'finalPrintReadyUrls',
  'proofReadyAt',
  'revisionHistory',
  'activityHistory',
  'clientNotification',
  'acceptedAt',
  'clientAcceptanceNotes',
  'clientFeedback',
] as const;

export const DELETE_FIELD_SENTINEL = '__SYNC_DELETE_FIELD__';

export function buildClientBriefUpdateFromAdminOrder(
  newOrder: Record<string, unknown>,
  oldOrder: Record<string, unknown>,
  existingBrief: Record<string, unknown>,
  nowIso = new Date().toISOString(),
  syncToken = createSyncToken('admin_sync')
): Record<string, unknown> | null {
  if (isSyncEcho(newOrder, oldOrder, 'client_sync')) {
    return null;
  }

  const paymentCleared = isClearedPaymentStatus(newOrder.paymentStatus);
  const downloadUnlocked = isOrderDownloadUnlocked(newOrder);
  const updatePayload: Record<string, unknown> = {};

  for (const field of ADMIN_TO_CLIENT_SYNC_FIELDS) {
    if (newOrder[field] === undefined) {
      if (existingBrief[field] !== undefined && oldOrder[field] !== undefined) {
        updatePayload[field] = DELETE_FIELD_SENTINEL;
      }
      continue;
    }

    if (field === 'deliverables') {
      const targetVal = downloadUnlocked ? selectLastDeliveredFiles(newOrder.deliverables) : [];
      if (JSON.stringify(targetVal) !== JSON.stringify(existingBrief[field] ?? [])) {
        updatePayload[field] = targetVal;
      }
      continue;
    }

    if (field === 'finalPrintReadyUrls') {
      const latestDeliverables = selectLastDeliveredFiles(newOrder.deliverables);
      const targetVal = downloadUnlocked
        ? selectLastFinalPrintReadyUrls(newOrder.finalPrintReadyUrls, latestDeliverables)
        : [];
      if (JSON.stringify(targetVal) !== JSON.stringify(existingBrief[field] ?? [])) {
        updatePayload[field] = targetVal;
      }
      continue;
    }

    if (field === 'finalFilesUrl') {
      const targetVal = downloadUnlocked ? cleanString(newOrder[field], 2048) : '';
      if (targetVal !== (existingBrief[field] ?? '')) {
        updatePayload[field] = targetVal;
      }
      continue;
    }

    if (field === 'activityHistory') {
      const sanitized = sanitizeActivityHistoryForClient(newOrder.activityHistory);
      if (JSON.stringify(sanitized) !== JSON.stringify(existingBrief.activityHistory ?? [])) {
        updatePayload.activityHistory = sanitized;
      }
      continue;
    }

    if (
      field === 'status' &&
      !paymentCleared &&
      (newOrder.status === 'In Progress' ||
        newOrder.status === 'Delivered' ||
        newOrder.status === 'In Revision' ||
        newOrder.status === 'Completed') &&
      existingBrief.status !== newOrder.status
    ) {
      continue;
    }

    if (JSON.stringify(newOrder[field]) !== JSON.stringify(existingBrief[field])) {
      updatePayload[field] = newOrder[field];
    }
  }

  const nextSummaries = buildDeliverableSummaries(newOrder.deliverables);
  if (JSON.stringify(nextSummaries) !== JSON.stringify(existingBrief.deliverableSummaries ?? [])) {
    updatePayload.deliverableSummaries = nextSummaries;
  }
  if (existingBrief.downloadUnlocked !== downloadUnlocked) {
    updatePayload.downloadUnlocked = downloadUnlocked;
  }

  if (Object.keys(updatePayload).length === 0) {
    return null;
  }

  updatePayload.updatedAt = nowIso;
  updatePayload.lastSyncedBy = 'admin_sync';
  updatePayload._syncToken = syncToken;
  return updatePayload;
}

export function normalizeSyncedMessage(
  msgData: Record<string, unknown>,
  orderId: string,
  syncedBy: SyncActor,
  nowIso = new Date().toISOString(),
  syncToken = createSyncToken(syncedBy)
): Record<string, unknown> | null {
  const ignoreSource: SyncActor =
    syncedBy === 'client_sync' ? 'admin_sync' : 'client_sync';
  if (msgData.lastSyncedBy === ignoreSource) {
    return null;
  }

  const content = cleanString(
    msgData.content ?? msgData.text ?? msgData.message ?? msgData.body,
    2000
  );
  const rawRole = cleanString(
    msgData.senderRole ?? msgData.role ?? msgData.senderType,
    32
  ).toLowerCase();
  const senderRole =
    rawRole === 'admin' || rawRole === 'client'
      ? rawRole
      : syncedBy === 'admin_sync'
      ? 'admin'
      : 'client';
  const senderId = cleanString(
    msgData.senderUid || msgData.senderId || msgData.uid || msgData.userId,
    128
  );
  const senderName =
    cleanString(msgData.senderName || msgData.name, 100) ||
    (senderRole === 'admin' ? 'Press Ready Studio Admin' : 'Client');
  const senderEmail = cleanString(msgData.senderEmail || msgData.email, 128).toLowerCase();
  const clientEmail = cleanString(msgData.clientEmail, 128).toLowerCase();
  const attachments = Array.isArray(msgData.attachments)
    ? msgData.attachments
    : Array.isArray(msgData.files)
    ? msgData.files
    : [];
  const createdAt = parseSyncTimestamp(
    msgData.createdAt ?? msgData.timestamp ?? msgData.sentAt,
    nowIso
  );
  const hasGenericRead = msgData.read === true || msgData.isRead === true;
  const readByAdmin =
    typeof msgData.readByAdmin === 'boolean'
      ? msgData.readByAdmin
      : senderRole === 'admin'
      ? true
      : hasGenericRead;
  const readByClient =
    typeof msgData.readByClient === 'boolean'
      ? msgData.readByClient
      : senderRole === 'client'
      ? true
      : hasGenericRead;

  return {
    orderId,
    senderId,
    senderUid: senderId,
    senderName,
    senderRole,
    role: senderRole,
    senderEmail,
    ...(clientEmail ? { clientEmail } : {}),
    content,
    text: content,
    attachments,
    files: attachments,
    readByAdmin,
    readByClient,
    read: senderRole === 'admin' ? readByClient : readByAdmin,
    createdAt,
    timestamp: createdAt,
    sentAt: createdAt,
    lastSyncedBy: syncedBy,
    _syncToken: syncToken,
  };
}
