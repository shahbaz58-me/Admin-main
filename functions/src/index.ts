import { createHash } from "crypto";
import { setGlobalOptions } from "firebase-functions/v2";
import {
  onDocumentCreated,
  onDocumentUpdated,
  type FirestoreEvent,
  type QueryDocumentSnapshot,
  type Change,
} from "firebase-functions/v2/firestore";
import { initializeApp, getApps, getApp, type App } from "firebase-admin/app";
import { getFirestore, FieldValue, type Firestore } from "firebase-admin/firestore";
import {
  ADMIN_DB_ID,
  CLIENT_DB_ID,
  DELETE_FIELD_SENTINEL,
  buildClientBriefUpdateFromAdminOrder,
  buildDeliverableSummaries,
  buildNewClientBriefFromAdminOrder,
  buildNewOrderFromClientBrief,
  buildOrderUpdateFromClientBrief,
  createSyncToken,
  isOrderDownloadUnlocked,
  isSyncEcho,
  normalizeOrderStatus,
  normalizeSyncedMessage,
  resolveTargetBriefId,
  sanitizeActivityHistoryForClient,
} from "./syncMappers";
import { dispatchOrderStatusEmailNotification } from "./statusEmailNotifier";

const FUNCTIONS_REGION = process.env.FUNCTIONS_REGION || "us-central1";
setGlobalOptions({ region: FUNCTIONS_REGION });

const defaultApp = getApps().length ? getApp() : initializeApp();

function resolveDatabaseApp(projectEnvVar: string | undefined, appName: string): App {
  const currentProject = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT;
  const targetProject = projectEnvVar?.trim();
  if (!targetProject || targetProject === currentProject) {
    return defaultApp;
  }
  const existing = getApps().find((a) => a.name === appName);
  return existing || initializeApp({ projectId: targetProject }, appName);
}

const clientApp = resolveDatabaseApp(process.env.CLIENT_PROJECT_ID, "client-source-app");
const adminApp = resolveDatabaseApp(process.env.ADMIN_PROJECT_ID, "admin-target-app");

const clientDb: Firestore = getFirestore(clientApp, CLIENT_DB_ID);
const adminDb: Firestore = getFirestore(adminApp, ADMIN_DB_ID);

type AdminNotificationType =
  | "new_brief"
  | "new_message"
  | "revision_requested"
  | "payment_made"
  | "order_completed";

async function writeAdminNotification(params: {
  docId: string;
  type: AdminNotificationType;
  title: string;
  message: string;
  orderId: string;
  orderNumber?: string;
}) {
  const safeId = params.docId.replace(/[^a-zA-Z0-9_\-]/g, "_").slice(0, 128);
  const notifRef = adminDb.collection("notifications").doc(safeId);
  try {
    await notifRef.create({
      type: params.type,
      title: params.title.slice(0, 128),
      message: params.message.slice(0, 500),
      orderId: params.orderId.slice(0, 128),
      ...(params.orderNumber ? { orderNumber: params.orderNumber.slice(0, 32) } : {}),
      read: false,
      createdAt: new Date().toISOString(),
    });
  } catch (err: unknown) {
    const code = (err as { code?: unknown })?.code;
    if (code === 6 || code === "already-exists" || String(err).includes("ALREADY_EXISTS")) {
      return;
    }
    throw err;
  }
}

async function writeSyncAuditLog(params: {
  logId: string;
  direction: "client_to_admin" | "admin_to_client" | "admin_db_listener";
  operation: "create" | "update" | "delete" | "sync_check" | "retry";
  status: "pending" | "retrying" | "success" | "failed" | "skipped";
  sourceDatabase: string;
  targetDatabase: string;
  sourceDocId: string;
  targetDocId?: string;
  orderNumber?: string;
  payload?: unknown;
  details?: string;
  errorCode?: string;
  errorMessage?: string;
}) {
  const safeId = params.logId.replace(/[^a-zA-Z0-9_\-]/g, "_").slice(0, 128);
  const nowIso = new Date().toISOString();
  const payloadHash = params.payload
    ? createHash("sha256").update(JSON.stringify(params.payload)).digest("hex").slice(0, 64)
    : undefined;

  const docData: Record<string, unknown> = {
    direction: params.direction,
    operation: params.operation,
    status: params.status,
    sourceDatabase: params.sourceDatabase.slice(0, 128),
    targetDatabase: params.targetDatabase.slice(0, 128),
    sourceDocId: params.sourceDocId.slice(0, 128),
    retryCount: 0,
    maxRetries: 3,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  if (params.targetDocId) docData.targetDocId = params.targetDocId.slice(0, 128);
  if (params.orderNumber) docData.orderNumber = params.orderNumber.slice(0, 32);
  if (payloadHash) docData.payloadHash = payloadHash;
  if (params.details) docData.details = params.details.slice(0, 1000);
  if (params.errorCode) docData.errorCode = params.errorCode.slice(0, 64);
  if (params.errorMessage) docData.errorMessage = params.errorMessage.slice(0, 1000);
  if (params.status === "success") docData.resolvedAt = nowIso;

  await adminDb.collection("sync_logs").doc(safeId).set(docData, { merge: true });
}

function resolveDisplayMeta(data: Record<string, unknown>, docId: string) {
  const orderNumber = String(data.orderNumber || data.briefNumber || docId).slice(0, 32);
  const clientName = String(data.clientName || data.name || "Client").slice(0, 100);
  const designName = String(
    data.designName || data.artworkTitle || data.projectTitle || data.title || orderNumber
  ).slice(0, 128);
  return { orderNumber, clientName, designName };
}

function applyFirestoreSentinels(payload: Record<string, unknown>): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(payload)) {
    resolved[key] = val === DELETE_FIELD_SENTINEL ? FieldValue.delete() : val;
  }
  return resolved;
}

async function resolveAdminOrderDocForBrief(briefId: string) {
  const directRef = adminDb.collection("orders").doc(briefId);
  const directSnap = await directRef.get();
  if (directSnap.exists) {
    return { ref: directRef, snap: directSnap };
  }
  const bySource = await adminDb
    .collection("orders")
    .where("sourceBriefId", "==", briefId)
    .limit(1)
    .get();
  if (!bySource.empty) {
    const first = bySource.docs[0];
    return { ref: first.ref, snap: first };
  }
  return { ref: directRef, snap: null };
}

async function resolveClientBriefDocForOrder(orderData: Record<string, unknown>, orderId: string) {
  const targetBriefId = resolveTargetBriefId(orderData, orderId);
  const directRef = clientDb.collection("briefs").doc(targetBriefId);
  const directSnap = await directRef.get();
  if (directSnap.exists) {
    return { targetBriefId, ref: directRef, snap: directSnap };
  }
  const bySource = await clientDb
    .collection("briefs")
    .where("sourceOrderId", "==", orderId)
    .limit(1)
    .get();
  if (!bySource.empty) {
    const first = bySource.docs[0];
    return { targetBriefId: first.id, ref: first.ref, snap: first };
  }
  return { targetBriefId, ref: directRef, snap: null };
}

function appendSyncActivity(
  existingHistory: unknown,
  entry: {
    eventKey: string;
    action: string;
    details: string;
    actorRole: "client" | "admin";
    actorEmail?: string;
    timestamp: string;
  }
): unknown[] {
  const list = Array.isArray(existingHistory) ? [...existingHistory] : [];
  if (
    list.some(
      (item) =>
        item &&
        typeof item === "object" &&
        (item as Record<string, unknown>).eventKey === entry.eventKey
    )
  ) {
    return list;
  }
  const record: Record<string, unknown> = {
    id: entry.eventKey,
    eventKey: entry.eventKey,
    action: entry.action,
    details: entry.details,
    actorRole: entry.actorRole,
    timestamp: entry.timestamp,
  };
  if (entry.actorEmail) {
    record.actorEmail = entry.actorEmail;
  }
  list.push(record);
  return list;
}

/**
 * 1. Client DB /briefs/{briefId} created -> mirror into Admin DB /orders/{briefId} & notify admin
 */
export const syncClientBriefCreateToAdminOrder = onDocumentCreated(
  {
    document: "briefs/{briefId}",
    database: CLIENT_DB_ID,
  },
  async (event: FirestoreEvent<QueryDocumentSnapshot | undefined, { briefId: string }>) => {
    const snap = event.data;
    if (!snap) return;

    const briefId = event.params.briefId;
    const rawData = (snap.data() || {}) as Record<string, unknown>;
    if (rawData.lastSyncedBy === "admin_sync") {
      return;
    }

    const syncToken = createSyncToken("client_sync", event.id);
    const { ref: orderRef, snap: existingSnap } = await resolveAdminOrderDocForBrief(briefId);
    if (existingSnap?.exists) {
      return;
    }

    const orderDoc = buildNewOrderFromClientBrief(rawData, briefId, new Date().toISOString(), syncToken);
    await orderRef.create(orderDoc);

    const { orderNumber, clientName, designName } = resolveDisplayMeta(orderDoc, orderRef.id);
    await writeAdminNotification({
      docId: `new_brief_${orderRef.id}_brief_submitted`,
      type: "new_brief",
      title: `New brief submitted: ${orderNumber}`,
      message: `${clientName} submitted "${designName}".`,
      orderId: orderRef.id,
      orderNumber,
    });

    await writeSyncAuditLog({
      logId: `c2a_create_${briefId}_${event.id || "init"}`,
      direction: "client_to_admin",
      operation: "create",
      status: "success",
      sourceDatabase: CLIENT_DB_ID,
      targetDatabase: ADMIN_DB_ID,
      sourceDocId: briefId,
      targetDocId: orderRef.id,
      orderNumber,
      payload: orderDoc,
      details: `Created Admin order ${orderNumber} from client brief ${briefId}.`,
    });
  }
);

/**
 * 2. Client DB /briefs/{briefId} updated -> sync safe fields + client signals into Admin DB /orders
 */
export const syncClientBriefToAdminOrder = onDocumentUpdated(
  {
    document: "briefs/{briefId}",
    database: CLIENT_DB_ID,
  },
  async (event: FirestoreEvent<Change<QueryDocumentSnapshot> | undefined, { briefId: string }>) => {
    const change = event.data;
    if (!change) return;

    const briefId = event.params.briefId;
    const oldData = (change.before.data() || {}) as Record<string, unknown>;
    const newData = (change.after.data() || {}) as Record<string, unknown>;

    if (isSyncEcho(newData, oldData, "admin_sync")) {
      return;
    }

    const syncToken = createSyncToken("client_sync", event.id);
    const { ref: orderRef, snap: existingSnap } = await resolveAdminOrderDocForBrief(briefId);
    const nowIso = new Date().toISOString();

    if (!existingSnap || !existingSnap.exists) {
      const created = buildNewOrderFromClientBrief(newData, briefId, nowIso, syncToken);
      await orderRef.create(created);
      const { orderNumber, clientName, designName } = resolveDisplayMeta(created, orderRef.id);
      await writeAdminNotification({
        docId: `new_brief_${orderRef.id}_brief_submitted`,
        type: "new_brief",
        title: `New brief submitted: ${orderNumber}`,
        message: `${clientName} submitted "${designName}".`,
        orderId: orderRef.id,
        orderNumber,
      });
      return;
    }

    const existingOrder = (existingSnap.data() || {}) as Record<string, unknown>;
    const updatePayload = buildOrderUpdateFromClientBrief(
      newData,
      oldData,
      existingOrder,
      briefId,
      nowIso,
      syncToken
    );
    if (!updatePayload) {
      return;
    }

    const { orderNumber, clientName, designName } = resolveDisplayMeta(
      { ...existingOrder, ...updatePayload },
      orderRef.id
    );
    const clientEmail =
      typeof existingOrder.clientEmail === "string" ? existingOrder.clientEmail : undefined;

    let nextHistory = Array.isArray(existingOrder.activityHistory)
      ? existingOrder.activityHistory
      : [];

    const clientConfirmedPayment =
      Boolean(updatePayload.clientPaymentConfirmedAt) &&
      updatePayload.clientPaymentConfirmedAt !== existingOrder.clientPaymentConfirmedAt;

    const prevRevCount = Array.isArray(existingOrder.revisionHistory)
      ? existingOrder.revisionHistory.length
      : 0;
    const nextRevCount = Array.isArray(updatePayload.revisionHistory)
      ? updatePayload.revisionHistory.length
      : prevRevCount;

    const prevStatus = normalizeOrderStatus(existingOrder.status);
    const nextStatus = normalizeOrderStatus(updatePayload.status ?? existingOrder.status);

    const revisionTriggered =
      (nextStatus === "In Revision" && prevStatus !== "In Revision") ||
      nextRevCount > prevRevCount;

    const acceptanceTriggered =
      (nextStatus === "Completed" && prevStatus !== "Completed") ||
      (Boolean(updatePayload.acceptedAt) && !existingOrder.acceptedAt);

    if (clientConfirmedPayment) {
      nextHistory = appendSyncActivity(nextHistory, {
        eventKey: `client_payment_claim_${orderRef.id}_${String(updatePayload.clientPaymentConfirmedAt)}`,
        action: "Client Payment Confirmation Submitted",
        details: `Client submitted payment confirmation${
          updatePayload.clientPaymentReference
            ? ` (Ref: ${String(updatePayload.clientPaymentReference)})`
            : ""
        }. Awaiting manual admin verification.`,
        actorRole: "client",
        actorEmail: clientEmail,
        timestamp: nowIso,
      });
      await writeAdminNotification({
        docId: `payment_made_${orderRef.id}_client_claim_${String(
          updatePayload.clientPaymentConfirmedAt
        )}`,
        type: "payment_made",
        title: `Payment confirmation submitted: ${orderNumber}`,
        message: `${clientName} marked payment completed for "${designName}". Verify funds and mark Paid.`,
        orderId: orderRef.id,
        orderNumber,
      });
    }

    if (revisionTriggered) {
      const feedback =
        typeof updatePayload.revisionNotes === "string" && updatePayload.revisionNotes.trim()
          ? updatePayload.revisionNotes.trim()
          : typeof existingOrder.revisionNotes === "string" && existingOrder.revisionNotes.trim()
          ? existingOrder.revisionNotes.trim()
          : "Client requested artwork revisions.";
      nextHistory = appendSyncActivity(nextHistory, {
        eventKey: `revision_requested_${orderRef.id}_r${Math.max(1, nextRevCount)}`,
        action: `Revision Round #${Math.max(1, nextRevCount)} Requested`,
        details: `Client requested revisions: "${feedback.slice(0, 200)}"`,
        actorRole: "client",
        actorEmail: clientEmail,
        timestamp: nowIso,
      });
      await writeAdminNotification({
        docId: `revision_requested_${orderRef.id}_r${Math.max(1, nextRevCount)}`,
        type: "revision_requested",
        title: `Revision Requested: ${orderNumber}`,
        message: `${clientName}: "${feedback.slice(0, 120)}"`,
        orderId: orderRef.id,
        orderNumber,
      });
    }

    if (acceptanceTriggered) {
      const notes =
        typeof updatePayload.clientAcceptanceNotes === "string" &&
        updatePayload.clientAcceptanceNotes.trim()
          ? ` Note: "${updatePayload.clientAcceptanceNotes.trim()}"`
          : "";
      nextHistory = appendSyncActivity(nextHistory, {
        eventKey: `delivery_accepted_${orderRef.id}`,
        action: "Delivery Accepted by Client",
        details: `Client accepted final delivery for "${designName}". Final print-ready downloads unlocked.${notes}`,
        actorRole: "client",
        actorEmail: clientEmail,
        timestamp: nowIso,
      });
      await writeAdminNotification({
        docId: `order_completed_${orderRef.id}_accepted`,
        type: "order_completed",
        title: `Delivery Accepted: ${orderNumber}`,
        message: `${clientName} accepted final deliverables for "${designName}". Order completed.`,
        orderId: orderRef.id,
        orderNumber,
      });
    }

    if (nextHistory !== existingOrder.activityHistory) {
      updatePayload.activityHistory = nextHistory;
    }

    await orderRef.update(updatePayload);

    // Crucial: When client accepts delivery in Client DB, push unlocked deliverables & final URLs
    // directly back to Client DB /briefs because syncAdminOrderToClientBrief ignores client_sync echoes.
    const mergedAfterOrder = { ...existingOrder, ...updatePayload };
    if (acceptanceTriggered && isOrderDownloadUnlocked(mergedAfterOrder)) {
      const unlockSyncToken = createSyncToken("admin_sync", `unlock_${event.id || Date.now()}`);
      await change.after.ref.update({
        status: "Completed",
        downloadUnlocked: true,
        deliverables: Array.isArray(mergedAfterOrder.deliverables)
          ? mergedAfterOrder.deliverables
          : [],
        deliverableSummaries: buildDeliverableSummaries(mergedAfterOrder.deliverables),
        finalPrintReadyUrls: Array.isArray(mergedAfterOrder.finalPrintReadyUrls)
          ? mergedAfterOrder.finalPrintReadyUrls
          : [],
        finalFilesUrl:
          typeof mergedAfterOrder.finalFilesUrl === "string"
            ? mergedAfterOrder.finalFilesUrl
            : "",
        activityHistory: sanitizeActivityHistoryForClient(mergedAfterOrder.activityHistory),
        updatedAt: nowIso,
        lastSyncedBy: "admin_sync",
        _syncToken: unlockSyncToken,
      });

      await dispatchOrderStatusEmailNotification({
        orderId: orderRef.id,
        eventId: event.id,
        beforeData: existingOrder,
        afterData: mergedAfterOrder,
        orderRef,
        adminDb,
        env: {
          EMAIL_DELIVERY_PROVIDER: process.env.EMAIL_DELIVERY_PROVIDER,
          EMAILJS_SERVICE_ID: process.env.EMAILJS_SERVICE_ID,
          EMAILJS_TEMPLATE_ID: process.env.EMAILJS_TEMPLATE_ID,
          EMAILJS_PUBLIC_KEY: process.env.EMAILJS_PUBLIC_KEY,
          EMAILJS_PRIVATE_KEY: process.env.EMAILJS_PRIVATE_KEY,
          SENDGRID_API_KEY: process.env.SENDGRID_API_KEY,
          EMAIL_FROM: process.env.EMAIL_FROM,
          FIREBASE_MAIL_COLLECTION: process.env.FIREBASE_MAIL_COLLECTION,
          CLIENT_PORTAL_URL: process.env.CLIENT_PORTAL_URL,
          APP_URL: process.env.APP_URL,
        },
        deleteFieldValue: FieldValue.delete(),
      });
    }

    await writeSyncAuditLog({
      logId: `c2a_update_${briefId}_${event.id || Date.now()}`,
      direction: "client_to_admin",
      operation: "update",
      status: "success",
      sourceDatabase: CLIENT_DB_ID,
      targetDatabase: ADMIN_DB_ID,
      sourceDocId: briefId,
      targetDocId: orderRef.id,
      orderNumber,
      payload: updatePayload,
      details: `Synchronized client brief update (${Object.keys(updatePayload).join(", ")}).`,
    });
  }
);

/**
 * 3. Admin DB /orders/{orderId} created -> mirror safe view to Client DB /briefs/{orderId}
 */
export const syncAdminOrderCreateToClientBrief = onDocumentCreated(
  {
    document: "orders/{orderId}",
    database: ADMIN_DB_ID,
  },
  async (event: FirestoreEvent<QueryDocumentSnapshot | undefined, { orderId: string }>) => {
    const snap = event.data;
    if (!snap) return;

    const orderId = event.params.orderId;
    const orderData = (snap.data() || {}) as Record<string, unknown>;
    if (orderData.lastSyncedBy === "client_sync") {
      return;
    }

    const { targetBriefId, ref: briefRef, snap: existingBriefSnap } =
      await resolveClientBriefDocForOrder(orderData, orderId);
    if (existingBriefSnap?.exists) {
      return;
    }

    const syncToken = createSyncToken("admin_sync", event.id);
    const briefDoc = buildNewClientBriefFromAdminOrder(
      orderData,
      orderId,
      new Date().toISOString(),
      syncToken
    );
    if (!briefDoc) return;

    await briefRef.create(briefDoc);

    const { orderNumber } = resolveDisplayMeta(orderData, orderId);
    await writeSyncAuditLog({
      logId: `a2c_create_${orderId}_${event.id || "init"}`,
      direction: "admin_to_client",
      operation: "create",
      status: "success",
      sourceDatabase: ADMIN_DB_ID,
      targetDatabase: CLIENT_DB_ID,
      sourceDocId: orderId,
      targetDocId: targetBriefId,
      orderNumber,
      payload: briefDoc,
      details: `Mirrored Admin order ${orderNumber} to Client DB /briefs/${targetBriefId}.`,
    });
  }
);

/**
 * 4. Admin DB /orders/{orderId} updated -> sync safe fields + gated deliverables to Client DB /briefs
 */
export const syncAdminOrderToClientBrief = onDocumentUpdated(
  {
    document: "orders/{orderId}",
    database: ADMIN_DB_ID,
  },
  async (event: FirestoreEvent<Change<QueryDocumentSnapshot> | undefined, { orderId: string }>) => {
    const change = event.data;
    if (!change) return;

    const orderId = event.params.orderId;
    const oldOrder = (change.before.data() || {}) as Record<string, unknown>;
    const newOrder = (change.after.data() || {}) as Record<string, unknown>;

    if (isSyncEcho(newOrder, oldOrder, "client_sync")) {
      return;
    }

    const nowIso = new Date().toISOString();
    const syncToken = createSyncToken("admin_sync", event.id);
    const { targetBriefId, ref: briefRef, snap: existingBriefSnap } =
      await resolveClientBriefDocForOrder(newOrder, orderId);

    const { orderNumber } = resolveDisplayMeta(newOrder, orderId);

    // Ensure Payment Verified notification is recorded if Admin manually verifies payment
    if (oldOrder.paymentStatus !== "Paid" && newOrder.paymentStatus === "Paid") {
      await writeAdminNotification({
        docId: `payment_made_${orderId}_payment_verified`,
        type: "payment_made",
        title: `Payment verified for ${orderNumber}`,
        message: `Payment confirmed for ${orderNumber}. Order moved to In Progress.`,
        orderId,
        orderNumber,
      });
    }

    if (!existingBriefSnap || !existingBriefSnap.exists) {
      const createdBrief = buildNewClientBriefFromAdminOrder(newOrder, orderId, nowIso, syncToken);
      if (createdBrief) {
        await briefRef.create(createdBrief);
      }
      return;
    }

    const existingBrief = (existingBriefSnap.data() || {}) as Record<string, unknown>;
    const rawUpdate = buildClientBriefUpdateFromAdminOrder(
      newOrder,
      oldOrder,
      existingBrief,
      nowIso,
      syncToken
    );

    if (!rawUpdate) {
      return;
    }

    const finalUpdate = applyFirestoreSentinels(rawUpdate);
    await briefRef.update(finalUpdate);

    await writeSyncAuditLog({
      logId: `a2c_update_${orderId}_${event.id || Date.now()}`,
      direction: "admin_to_client",
      operation: "update",
      status: "success",
      sourceDatabase: ADMIN_DB_ID,
      targetDatabase: CLIENT_DB_ID,
      sourceDocId: orderId,
      targetDocId: targetBriefId,
      orderNumber,
      payload: rawUpdate,
      details: `Synced Admin order update (${Object.keys(rawUpdate).join(", ")}) to Client DB.`,
    });
  }
);

/**
 * 5. Admin DB /orders/{orderId} status update -> automated Ready for Review & Complete email
 */
export const notifyUserOnOrderStatusUpdate = onDocumentUpdated(
  {
    document: "orders/{orderId}",
    database: ADMIN_DB_ID,
  },
  async (event: FirestoreEvent<Change<QueryDocumentSnapshot> | undefined, { orderId: string }>) => {
    const change = event.data;
    if (!change) return;

    const orderId = event.params.orderId;
    const beforeData = (change.before.data() || {}) as Record<string, unknown>;
    const afterData = (change.after.data() || {}) as Record<string, unknown>;

    await dispatchOrderStatusEmailNotification({
      orderId,
      eventId: event.id,
      beforeData,
      afterData,
      orderRef: change.after.ref,
      adminDb,
      env: {
        EMAIL_DELIVERY_PROVIDER: process.env.EMAIL_DELIVERY_PROVIDER,
        EMAILJS_SERVICE_ID: process.env.EMAILJS_SERVICE_ID,
        EMAILJS_TEMPLATE_ID: process.env.EMAILJS_TEMPLATE_ID,
        EMAILJS_PUBLIC_KEY: process.env.EMAILJS_PUBLIC_KEY,
        EMAILJS_PRIVATE_KEY: process.env.EMAILJS_PRIVATE_KEY,
        SENDGRID_API_KEY: process.env.SENDGRID_API_KEY,
        EMAIL_FROM: process.env.EMAIL_FROM,
        FIREBASE_MAIL_COLLECTION: process.env.FIREBASE_MAIL_COLLECTION,
        CLIENT_PORTAL_URL: process.env.CLIENT_PORTAL_URL,
        APP_URL: process.env.APP_URL,
      },
      deleteFieldValue: FieldValue.delete(),
    });
  }
);

/**
 * 6. Client DB /briefs/{briefId}/messages/{messageId} created -> mirror to Admin DB & notify admin
 */
export const syncClientMessageToAdmin = onDocumentCreated(
  {
    document: "briefs/{briefId}/messages/{messageId}",
    database: CLIENT_DB_ID,
  },
  async (
    event: FirestoreEvent<
      QueryDocumentSnapshot | undefined,
      { briefId: string; messageId: string }
    >
  ) => {
    const snap = event.data;
    if (!snap) return;

    const { briefId, messageId } = event.params;
    const msgData = (snap.data() || {}) as Record<string, unknown>;
    if (msgData.lastSyncedBy === "admin_sync") {
      return;
    }

    const { ref: orderRef } = await resolveAdminOrderDocForBrief(briefId);
    const syncToken = createSyncToken("client_sync", event.id);
    const normalized = normalizeSyncedMessage(
      msgData,
      orderRef.id,
      "client_sync",
      new Date().toISOString(),
      syncToken
    );
    if (!normalized) return;

    await orderRef.collection("messages").doc(messageId).set(normalized, { merge: false });

    if (normalized.senderRole === "client") {
      await writeAdminNotification({
        docId: `new_message_${orderRef.id}_${messageId}`,
        type: "new_message",
        title: `New message from ${String(normalized.senderName || "Client")}`,
        message: String(normalized.content || "Sent an attachment."),
        orderId: orderRef.id,
      });
    }
  }
);

/**
 * 7. Client DB message read receipt update -> mirror readByClient to Admin DB
 */
export const syncClientMessageUpdateToAdmin = onDocumentUpdated(
  {
    document: "briefs/{briefId}/messages/{messageId}",
    database: CLIENT_DB_ID,
  },
  async (
    event: FirestoreEvent<
      Change<QueryDocumentSnapshot> | undefined,
      { briefId: string; messageId: string }
    >
  ) => {
    const change = event.data;
    if (!change) return;

    const { briefId, messageId } = event.params;
    const beforeData = (change.before.data() || {}) as Record<string, unknown>;
    const afterData = (change.after.data() || {}) as Record<string, unknown>;
    if (isSyncEcho(afterData, beforeData, "admin_sync")) {
      return;
    }
    if (afterData.readByClient === beforeData.readByClient) {
      return;
    }

    const { ref: orderRef } = await resolveAdminOrderDocForBrief(briefId);
    const targetRef = orderRef.collection("messages").doc(messageId);
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) return;

    await targetRef.update({
      readByClient: Boolean(afterData.readByClient),
      lastSyncedBy: "client_sync",
      _syncToken: createSyncToken("client_sync", event.id),
    });
  }
);

/**
 * 8. Admin DB /orders/{orderId}/messages/{messageId} created -> mirror to Client DB
 */
export const syncAdminMessageToClient = onDocumentCreated(
  {
    document: "orders/{orderId}/messages/{messageId}",
    database: ADMIN_DB_ID,
  },
  async (
    event: FirestoreEvent<
      QueryDocumentSnapshot | undefined,
      { orderId: string; messageId: string }
    >
  ) => {
    const snap = event.data;
    if (!snap) return;

    const { orderId, messageId } = event.params;
    const msgData = (snap.data() || {}) as Record<string, unknown>;
    if (msgData.lastSyncedBy === "client_sync") {
      return;
    }

    const orderSnap = await adminDb.collection("orders").doc(orderId).get();
    const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
    const { targetBriefId, ref: briefRef } = await resolveClientBriefDocForOrder(
      orderData,
      orderId
    );

    const syncToken = createSyncToken("admin_sync", event.id);
    const normalized = normalizeSyncedMessage(
      msgData,
      targetBriefId,
      "admin_sync",
      new Date().toISOString(),
      syncToken
    );
    if (!normalized) return;

    await briefRef.collection("messages").doc(messageId).set(normalized, { merge: false });
  }
);

/**
 * 9. Admin DB message read receipt update -> mirror readByAdmin to Client DB
 */
export const syncAdminMessageUpdateToClient = onDocumentUpdated(
  {
    document: "orders/{orderId}/messages/{messageId}",
    database: ADMIN_DB_ID,
  },
  async (
    event: FirestoreEvent<
      Change<QueryDocumentSnapshot> | undefined,
      { orderId: string; messageId: string }
    >
  ) => {
    const change = event.data;
    if (!change) return;

    const { orderId, messageId } = event.params;
    const beforeData = (change.before.data() || {}) as Record<string, unknown>;
    const afterData = (change.after.data() || {}) as Record<string, unknown>;
    if (isSyncEcho(afterData, beforeData, "client_sync")) {
      return;
    }
    if (afterData.readByAdmin === beforeData.readByAdmin) {
      return;
    }

    const orderSnap = await adminDb.collection("orders").doc(orderId).get();
    const orderData = (orderSnap.data() || {}) as Record<string, unknown>;
    const { ref: briefRef } = await resolveClientBriefDocForOrder(orderData, orderId);
    const targetRef = briefRef.collection("messages").doc(messageId);
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) return;

    await targetRef.update({
      readByAdmin: Boolean(afterData.readByAdmin),
      lastSyncedBy: "admin_sync",
      _syncToken: createSyncToken("admin_sync", event.id),
    });
  }
);
