export type OrderStatus =
  | 'Under Review'
  | 'Payment Pending'
  | 'In Progress'
  | 'Delivered'
  | 'In Revision'
  | 'Completed';

export type PaymentStatus =
  | 'Unquoted'
  | 'Quote Sent'
  | 'Pending Payment'
  | 'Paid'
  | 'Waived'
  | 'Refunded';

export type CurrencyCode = 'USD' | 'EUR' | 'GBP' | 'CAD' | 'AUD';

export type ServiceType =
  | 'Vector Artwork Preparation'
  | 'Color Separation (Spot/Process)'
  | 'Embroidery Digitizing (Flat/3D)'
  | 'DTF / Direct-to-Film Prep'
  | 'Screen Print Film Output'
  | 'General Pre-Press Cleanup';

export type PrintMethod =
  | 'Screen Printing'
  | 'DTF (Direct to Film)'
  | 'Embroidery'
  | 'Sublimation'
  | 'Heat Transfer Vinyl'
  | 'Direct to Garment (DTG)'
  | 'Digital Print';

export interface ReferenceFile {
  id: string;
  name: string;
  url: string;
  storagePath?: string;
  bucket?: string;
  fileSize?: string;
  fileType?: string;
}

export interface DeliverableFile {
  id: string;
  name: string;
  url: string;
  storagePath?: string;
  version: number;
  fileType: string;
  fileSize: string;
  uploadedAt: string;
  uploadedBy?: string;
  notes?: string;
}

export interface ActivityLogEntry {
  id: string;
  eventKey?: string;
  action: string;
  details: string;
  actorRole: 'admin' | 'client' | 'system';
  actorEmail?: string;
  timestamp: string;
}

export interface RevisionHistoryEntry {
  id: string;
  round: number;
  feedback: string;
  requestedAt: string;
  requestedBy?: string;
  status: 'open' | 'resolved';
  resolvedAt?: string;
  resolvedBy?: string;
  resolutionNotes?: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  clientName: string;
  clientEmail: string;
  clientCompany?: string;
  clientPhone?: string;
  designName: string;
  serviceType?: ServiceType | string;
  printMethod?: PrintMethod | string;
  dimensions?: string;
  colorRequirements?: string;
  garmentType?: string;
  turnaroundUrgency: 'Standard (24-48h)' | 'Rush (12h)' | 'Same Day (4-6h)' | string;
  numberOfItems?: number;
  artworkComplexity?: string;
  numberOfRevisions?: number;
  deliveryRevisionsUnlocked?: boolean;
  sourceBriefId?: string;
  clientUid?: string;
  briefInstructions: string;
  emailSent?: boolean;
  emailSentAt?: string;
  emailDeliveryError?: string;
  lastStatusEmailStage?: string;
  lastStatusEmailProvider?: string;
  lastStatusEmailSentAt?: string;
  lastStatusEmailError?: string;
  referenceFiles: ReferenceFile[];
  status: OrderStatus;
  quoteAmount: number;
  currency: CurrencyCode;
  quoteBreakdown?: string;
  paymentLink: string;
  paymentInstructions?: string;
  paymentStatus: PaymentStatus;
  paymentRequestedAt?: string;
  paymentRequestedBy?: string;
  paymentVerifiedAt?: string;
  paymentVerifiedBy?: string;
  paymentReference?: string;
  clientPaymentConfirmedAt?: string;
  clientPaymentReference?: string;
  deliverables: DeliverableFile[];
  deliverableSummaries?: Array<{
    id: string;
    name: string;
    version: number;
    fileType: string;
    fileSize: string;
    uploadedAt: string;
    notes?: string;
  }>;
  proofUrl?: string;
  finalFilesUrl?: string;
  watermarkedProofUrl?: string;
  watermarkedProofStoragePath?: string;
  finalPrintReadyUrls?: string[];
  proofReadyAt?: string;
  revisionNotes?: string;
  revisionRequestedAt?: string;
  revisionHistory: RevisionHistoryEntry[];
  activityHistory: ActivityLogEntry[];
  acceptedAt?: string;
  clientAcceptanceNotes?: string;
  clientFeedback?: string;
  reviewNotes?: string;
  clientReviewUpdate?: string;
  reviewRecordedAt?: string;
  reviewRecordedBy?: string;
  internalAdminNotes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Message {
  id: string;
  orderId: string;
  senderId: string;
  senderUid?: string;
  senderName: string;
  senderRole: 'admin' | 'client';
  role?: 'admin' | 'client';
  senderEmail: string;
  clientEmail?: string;
  content: string;
  text?: string;
  attachments?: { name: string; url: string; size?: string; storagePath?: string }[];
  files?: { name: string; url: string; size?: string; storagePath?: string }[];
  readByAdmin: boolean;
  readByClient: boolean;
  read?: boolean;
  createdAt: string;
  timestamp?: string;
  sentAt?: string;
}

export interface NotificationItem {
  id: string;
  type:
    | 'new_brief'
    | 'new_message'
    | 'revision_requested'
    | 'payment_made'
    | 'status_change'
    | 'order_completed';
  title: string;
  message: string;
  orderId: string;
  orderNumber: string;
  read: boolean;
  createdAt: string;
}

export interface AdminUser {
  id: string;
  email: string;
  role: 'superadmin' | 'admin' | 'designer';
  addedAt: string;
  addedBy: string;
}

export type SyncDirection = 'client_to_admin' | 'admin_to_client' | 'admin_db_listener';

export type SyncOperation = 'create' | 'update' | 'delete' | 'sync_check' | 'retry';

export type SyncLogStatus = 'pending' | 'retrying' | 'success' | 'failed' | 'skipped';

export interface SyncLogEntry {
  id: string;
  direction: SyncDirection;
  operation: SyncOperation;
  status: SyncLogStatus;
  sourceDatabase: string;
  targetDatabase: string;
  sourceDocId?: string;
  targetDocId?: string;
  orderNumber?: string;
  retryCount: number;
  maxRetries: number;
  payloadHash?: string;
  errorCode?: string;
  errorMessage?: string;
  details?: string;
  actorEmail?: string;
  createdAt: string;
  updatedAt: string;
  lastRetryAt?: string;
  resolvedAt?: string;
}

