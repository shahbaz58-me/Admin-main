"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.notifyUserOnOrderStatusUpdate = exports.syncAdminMessageUpdateToClient = exports.syncAdminMessageToClient = exports.syncClientMessageUpdateToAdmin = exports.syncClientMessageToAdmin = exports.syncAdminOrderToClientBrief = exports.syncAdminOrderCreateToClientBrief = exports.syncClientBriefToAdminOrder = exports.syncClientBriefCreateToAdminOrder = void 0;
const v2_1 = require("firebase-functions/v2");
const firestore_1 = require("firebase-functions/v2/firestore");
const app_1 = require("firebase-admin/app");
const firestore_2 = require("firebase-admin/firestore");
const syncMappers_1 = require("./syncMappers");
const statusEmailNotifier_1 = require("./statusEmailNotifier");
const FUNCTIONS_REGION = process.env.FUNCTIONS_REGION || "us-central1";
(0, v2_1.setGlobalOptions)({ region: FUNCTIONS_REGION });
const defaultApp = (0, app_1.getApps)().length ? (0, app_1.getApp)() : (0, app_1.initializeApp)();
function resolveDatabaseApp(projectEnvVar, appName) {
    const currentProject = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT;
    const targetProject = projectEnvVar?.trim();
    if (!targetProject || targetProject === currentProject) {
        return defaultApp;
    }
    const existing = (0, app_1.getApps)().find((a) => a.name === appName);
    return existing || (0, app_1.initializeApp)({ projectId: targetProject }, appName);
}
const adminApp = resolveDatabaseApp(process.env.ADMIN_PROJECT_ID, "admin-target-app");
const clientApp = resolveDatabaseApp(process.env.CLIENT_PROJECT_ID, "client-target-app");
const adminDb = (0, firestore_2.getFirestore)(adminApp, syncMappers_1.ADMIN_DB_ID);
const clientDb = (0, firestore_2.getFirestore)(clientApp, syncMappers_1.CLIENT_DB_ID);
async function writeAdminNotification(params) {
    const safeId = params.docId.replace(/[^a-zA-Z0-9_\-]/g, "_").slice(0, 128);
    const notifRef = adminDb.collection("notifications").doc(safeId);
    const snap = await notifRef.get();
    if (snap.exists)
        return;
    await notifRef.set({
        type: params.type,
        title: params.title.slice(0, 128),
        message: params.message.slice(0, 500),
        orderId: params.orderId.slice(0, 128),
        ...(params.orderNumber ? { orderNumber: params.orderNumber.slice(0, 32) } : {}),
        read: false,
        createdAt: new Date().toISOString(),
    });
}
async function writeSyncAuditLog(params) {
    const safeId = params.logId.replace(/[^a-zA-Z0-9_\-]/g, "_").slice(0, 128);
    const now = new Date().toISOString();
    await adminDb.collection("sync_logs").doc(safeId).set({
        direction: params.direction,
        operation: params.operation,
        status: params.status,
        sourceDatabase: params.sourceDatabase,
        targetDatabase: params.targetDatabase,
        sourceDocId: params.sourceDocId.slice(0, 128),
        targetDocId: params.targetDocId.slice(0, 128),
        ...(params.orderNumber ? { orderNumber: params.orderNumber.slice(0, 32) } : {}),
        retryCount: 0,
        maxRetries: 3,
        details: params.details.slice(0, 1000),
        ...(params.errorCode ? { errorCode: params.errorCode.slice(0, 64) } : {}),
        ...(params.errorMessage ? { errorMessage: params.errorMessage.slice(0, 1000) } : {}),
        createdAt: now,
        updatedAt: now,
        ...(params.status === "success" ? { resolvedAt: now } : {}),
    }, { merge: true });
}
/**
 * 1a. Client DB briefs/{briefId} create -> Admin DB orders/{briefId} create
 */
exports.syncClientBriefCreateToAdminOrder = (0, firestore_1.onDocumentCreated)({
    document: "briefs/{briefId}",
    database: syncMappers_1.CLIENT_DB_ID,
}, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const briefId = event.params.briefId;
    const newData = (snap.data() || {});
    if (newData.lastSyncedBy === "admin_sync")
        return;
    const nowIso = new Date().toISOString();
    const syncToken = (0, syncMappers_1.createSyncToken)("client_sync", event.id);
    const orderRef = adminDb.collection("orders").doc(briefId);
    const orderSnap = await orderRef.get();
    if (orderSnap.exists) {
        const updatePayload = (0, syncMappers_1.buildOrderUpdateFromClientBrief)(newData, {}, (orderSnap.data() || {}), briefId, nowIso, syncToken);
        if (updatePayload) {
            await orderRef.update(updatePayload);
        }
        return;
    }
    const mappedOrder = (0, syncMappers_1.buildNewOrderFromClientBrief)(newData, briefId, nowIso, syncToken);
    await orderRef.set(mappedOrder);
    const orderNumber = String(mappedOrder.orderNumber || briefId);
    await writeAdminNotification({
        docId: `new_brief_${briefId}_brief_submitted`,
        type: "new_brief",
        title: `New brief submitted: ${orderNumber}`,
        message: `${String(mappedOrder.clientName)} submitted "${String(mappedOrder.designName)}".`,
        orderId: briefId,
        orderNumber,
    });
    await writeSyncAuditLog({
        logId: `client_to_admin_${briefId}_create`,
        direction: "client_to_admin",
        operation: "create",
        status: "success",
        sourceDatabase: syncMappers_1.CLIENT_DB_ID,
        targetDatabase: syncMappers_1.ADMIN_DB_ID,
        sourceDocId: briefId,
        targetDocId: briefId,
        orderNumber,
        details: `Synchronized new Client DB brief ${briefId} to Admin DB orders/${briefId}.`,
    });
});
/**
 * 1b. Client DB briefs/{briefId} update -> Admin DB orders/{briefId} create/update
 */
exports.syncClientBriefToAdminOrder = (0, firestore_1.onDocumentUpdated)({
    document: "briefs/{briefId}",
    database: syncMappers_1.CLIENT_DB_ID,
}, async (event) => {
    const change = event.data;
    if (!change)
        return;
    const briefId = event.params.briefId;
    const newData = (change.after.data() || {});
    const oldData = (change.before.data() || {});
    if ((0, syncMappers_1.isSyncEcho)(newData, oldData, "admin_sync")) {
        return;
    }
    const nowIso = new Date().toISOString();
    const syncToken = (0, syncMappers_1.createSyncToken)("client_sync", event.id);
    const orderRef = adminDb.collection("orders").doc(briefId);
    const orderSnap = await orderRef.get();
    if (!orderSnap.exists) {
        const mappedOrder = (0, syncMappers_1.buildNewOrderFromClientBrief)(newData, briefId, nowIso, syncToken);
        await orderRef.set(mappedOrder);
        const orderNumber = String(mappedOrder.orderNumber || briefId);
        await writeAdminNotification({
            docId: `new_brief_${briefId}_brief_submitted`,
            type: "new_brief",
            title: `New brief submitted: ${orderNumber}`,
            message: `${String(mappedOrder.clientName)} submitted "${String(mappedOrder.designName)}".`,
            orderId: briefId,
            orderNumber,
        });
        await writeSyncAuditLog({
            logId: `client_to_admin_${briefId}_upsert`,
            direction: "client_to_admin",
            operation: "create",
            status: "success",
            sourceDatabase: syncMappers_1.CLIENT_DB_ID,
            targetDatabase: syncMappers_1.ADMIN_DB_ID,
            sourceDocId: briefId,
            targetDocId: briefId,
            orderNumber,
            details: `Backfilled missing Admin DB orders/${briefId} on brief update.`,
        });
        return;
    }
    const existingOrder = (orderSnap.data() || {});
    const updatePayload = (0, syncMappers_1.buildOrderUpdateFromClientBrief)(newData, oldData, existingOrder, briefId, nowIso, syncToken);
    if (!updatePayload) {
        return;
    }
    await orderRef.update(updatePayload);
    const orderNumber = String(updatePayload.orderNumber || existingOrder.orderNumber || briefId);
    if (updatePayload.status === "In Revision" && existingOrder.status !== "In Revision") {
        await writeAdminNotification({
            docId: `revision_requested_${briefId}_${event.id || briefId}`,
            type: "revision_requested",
            title: `Revision requested for ${orderNumber}`,
            message: String(updatePayload.revisionNotes || "Client requested artwork revisions."),
            orderId: briefId,
            orderNumber,
        });
    }
    else if (updatePayload.status === "Completed" && existingOrder.status !== "Completed") {
        await writeAdminNotification({
            docId: `order_completed_${briefId}_accepted`,
            type: "order_completed",
            title: `Order ${orderNumber} accepted & completed`,
            message: `Client accepted final deliverables for "${String(existingOrder.designName || orderNumber)}".`,
            orderId: briefId,
            orderNumber,
        });
    }
    await writeSyncAuditLog({
        logId: `client_to_admin_${briefId}_update`,
        direction: "client_to_admin",
        operation: "update",
        status: "success",
        sourceDatabase: syncMappers_1.CLIENT_DB_ID,
        targetDatabase: syncMappers_1.ADMIN_DB_ID,
        sourceDocId: briefId,
        targetDocId: briefId,
        orderNumber,
        details: `Updated Admin DB orders/${briefId} fields: ${Object.keys(updatePayload).join(", ")}.`,
    });
});
/**
 * 1c. Admin DB orders/{orderId} create -> Client DB briefs/{sourceBriefId || orderId} create
 * Ensures briefs created directly from the Admin Panel synchronize into the Client Website DB.
 */
exports.syncAdminOrderCreateToClientBrief = (0, firestore_1.onDocumentCreated)({
    document: "orders/{orderId}",
    database: syncMappers_1.ADMIN_DB_ID,
}, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const orderId = event.params.orderId;
    const newOrder = (snap.data() || {});
    if (newOrder.lastSyncedBy === "client_sync")
        return;
    const targetBriefId = (0, syncMappers_1.resolveTargetBriefId)(newOrder, orderId);
    const briefRef = clientDb.collection("briefs").doc(targetBriefId);
    const briefSnap = await briefRef.get();
    const nowIso = new Date().toISOString();
    const syncToken = (0, syncMappers_1.createSyncToken)("admin_sync", event.id);
    if (briefSnap.exists) {
        const updatePayload = (0, syncMappers_1.buildClientBriefUpdateFromAdminOrder)(newOrder, {}, (briefSnap.data() || {}), nowIso, syncToken);
        if (updatePayload) {
            for (const [key, value] of Object.entries(updatePayload)) {
                if (value === syncMappers_1.DELETE_FIELD_SENTINEL) {
                    updatePayload[key] = firestore_2.FieldValue.delete();
                }
            }
            await briefRef.update(updatePayload);
        }
        return;
    }
    const mappedBrief = (0, syncMappers_1.buildNewClientBriefFromAdminOrder)(newOrder, orderId, nowIso, syncToken);
    if (!mappedBrief)
        return;
    await briefRef.set(mappedBrief);
    const orderNumber = String(mappedBrief.orderNumber || orderId);
    await writeSyncAuditLog({
        logId: `admin_to_client_${orderId}_create`,
        direction: "admin_to_client",
        operation: "create",
        status: "success",
        sourceDatabase: syncMappers_1.ADMIN_DB_ID,
        targetDatabase: syncMappers_1.CLIENT_DB_ID,
        sourceDocId: orderId,
        targetDocId: targetBriefId,
        orderNumber,
        details: `Synchronized new Admin DB order orders/${orderId} to Client DB briefs/${targetBriefId}.`,
    });
});
/**
 * 1d. Admin DB orders/{orderId} update -> Client DB briefs/{sourceBriefId || orderId} create/update
 * Synchronizes quotes, payment status/link, delivery time, revisions, deliverables, and status back to Client DB.
 */
exports.syncAdminOrderToClientBrief = (0, firestore_1.onDocumentUpdated)({
    document: "orders/{orderId}",
    database: syncMappers_1.ADMIN_DB_ID,
}, async (event) => {
    const change = event.data;
    if (!change)
        return;
    const orderId = event.params.orderId;
    const newOrder = (change.after.data() || {});
    const oldOrder = (change.before.data() || {});
    if ((0, syncMappers_1.isSyncEcho)(newOrder, oldOrder, "client_sync")) {
        return;
    }
    const targetBriefId = (0, syncMappers_1.resolveTargetBriefId)(newOrder, orderId);
    const briefRef = clientDb.collection("briefs").doc(targetBriefId);
    const briefSnap = await briefRef.get();
    const nowIso = new Date().toISOString();
    const syncToken = (0, syncMappers_1.createSyncToken)("admin_sync", event.id);
    if (!briefSnap.exists) {
        const mappedBrief = (0, syncMappers_1.buildNewClientBriefFromAdminOrder)(newOrder, orderId, nowIso, syncToken);
        if (!mappedBrief)
            return;
        await briefRef.set(mappedBrief);
        const orderNumber = String(mappedBrief.orderNumber || orderId);
        await writeSyncAuditLog({
            logId: `admin_to_client_${orderId}_upsert`,
            direction: "admin_to_client",
            operation: "create",
            status: "success",
            sourceDatabase: syncMappers_1.ADMIN_DB_ID,
            targetDatabase: syncMappers_1.CLIENT_DB_ID,
            sourceDocId: orderId,
            targetDocId: targetBriefId,
            orderNumber,
            details: `Backfilled missing Client DB briefs/${targetBriefId} on Admin order update.`,
        });
        return;
    }
    const existingBrief = (briefSnap.data() || {});
    const updatePayload = (0, syncMappers_1.buildClientBriefUpdateFromAdminOrder)(newOrder, oldOrder, existingBrief, nowIso, syncToken);
    if (!updatePayload) {
        return;
    }
    const changedFields = Object.keys(updatePayload);
    for (const [key, value] of Object.entries(updatePayload)) {
        if (value === syncMappers_1.DELETE_FIELD_SENTINEL) {
            updatePayload[key] = firestore_2.FieldValue.delete();
        }
    }
    await briefRef.update(updatePayload);
    const orderNumber = String(newOrder.orderNumber || existingBrief.orderNumber || orderId);
    await writeSyncAuditLog({
        logId: `admin_to_client_${orderId}_update`,
        direction: "admin_to_client",
        operation: "update",
        status: "success",
        sourceDatabase: syncMappers_1.ADMIN_DB_ID,
        targetDatabase: syncMappers_1.CLIENT_DB_ID,
        sourceDocId: orderId,
        targetDocId: targetBriefId,
        orderNumber,
        details: `Updated Client DB briefs/${targetBriefId} fields: ${changedFields.join(", ")}.`,
    });
});
/**
 * 2. Client DB briefs/{briefId}/messages/{messageId} -> Admin DB orders/{briefId}/messages/{messageId}
 */
exports.syncClientMessageToAdmin = (0, firestore_1.onDocumentCreated)({
    document: "briefs/{briefId}/messages/{messageId}",
    database: syncMappers_1.CLIENT_DB_ID,
}, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const { briefId, messageId } = event.params;
    const msgData = (snap.data() || {});
    const syncToken = (0, syncMappers_1.createSyncToken)("client_sync", event.id);
    const normalized = (0, syncMappers_1.normalizeSyncedMessage)(msgData, briefId, "client_sync", new Date().toISOString(), syncToken);
    if (!normalized)
        return;
    const adminMsgRef = adminDb
        .collection("orders")
        .doc(briefId)
        .collection("messages")
        .doc(messageId);
    const existing = await adminMsgRef.get();
    if (existing.exists)
        return;
    await adminMsgRef.set(normalized);
    if (normalized.senderRole === "client") {
        await writeAdminNotification({
            docId: `new_message_${briefId}_${messageId}`,
            type: "new_message",
            title: `New message from ${String(normalized.senderName)}`,
            message: String(normalized.content || "Sent an attachment."),
            orderId: briefId,
        });
    }
});
exports.syncClientMessageUpdateToAdmin = (0, firestore_1.onDocumentUpdated)({
    document: "briefs/{briefId}/messages/{messageId}",
    database: syncMappers_1.CLIENT_DB_ID,
}, async (event) => {
    const change = event.data;
    if (!change)
        return;
    const { briefId, messageId } = event.params;
    const afterData = (change.after.data() || {});
    const beforeData = (change.before.data() || {});
    if ((0, syncMappers_1.isSyncEcho)(afterData, beforeData, "admin_sync"))
        return;
    if (afterData.readByClient === beforeData.readByClient)
        return;
    const adminMsgRef = adminDb
        .collection("orders")
        .doc(briefId)
        .collection("messages")
        .doc(messageId);
    const existing = await adminMsgRef.get();
    if (!existing.exists)
        return;
    await adminMsgRef.update({
        readByClient: Boolean(afterData.readByClient),
        lastSyncedBy: "client_sync",
        _syncToken: (0, syncMappers_1.createSyncToken)("client_sync", event.id),
    });
});
/**
 * 3. Admin DB orders/{orderId}/messages/{messageId} -> Client DB briefs/{sourceBriefId || orderId}/messages/{messageId}
 */
exports.syncAdminMessageToClient = (0, firestore_1.onDocumentCreated)({
    document: "orders/{orderId}/messages/{messageId}",
    database: syncMappers_1.ADMIN_DB_ID,
}, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const { orderId, messageId } = event.params;
    const msgData = (snap.data() || {});
    const orderSnap = await adminDb.collection("orders").doc(orderId).get();
    const targetBriefId = orderSnap.exists
        ? (0, syncMappers_1.resolveTargetBriefId)((orderSnap.data() || {}), orderId)
        : orderId;
    const syncToken = (0, syncMappers_1.createSyncToken)("admin_sync", event.id);
    const normalized = (0, syncMappers_1.normalizeSyncedMessage)(msgData, targetBriefId, "admin_sync", new Date().toISOString(), syncToken);
    if (!normalized)
        return;
    const clientMsgRef = clientDb
        .collection("briefs")
        .doc(targetBriefId)
        .collection("messages")
        .doc(messageId);
    const existing = await clientMsgRef.get();
    if (existing.exists)
        return;
    await clientMsgRef.set(normalized);
});
exports.syncAdminMessageUpdateToClient = (0, firestore_1.onDocumentUpdated)({
    document: "orders/{orderId}/messages/{messageId}",
    database: syncMappers_1.ADMIN_DB_ID,
}, async (event) => {
    const change = event.data;
    if (!change)
        return;
    const { orderId, messageId } = event.params;
    const afterData = (change.after.data() || {});
    const beforeData = (change.before.data() || {});
    if ((0, syncMappers_1.isSyncEcho)(afterData, beforeData, "client_sync"))
        return;
    if (afterData.readByAdmin === beforeData.readByAdmin)
        return;
    const orderSnap = await adminDb.collection("orders").doc(orderId).get();
    const targetBriefId = orderSnap.exists
        ? (0, syncMappers_1.resolveTargetBriefId)((orderSnap.data() || {}), orderId)
        : orderId;
    const clientMsgRef = clientDb
        .collection("briefs")
        .doc(targetBriefId)
        .collection("messages")
        .doc(messageId);
    const existing = await clientMsgRef.get();
    if (!existing.exists)
        return;
    await clientMsgRef.update({
        readByAdmin: Boolean(afterData.readByAdmin),
        lastSyncedBy: "admin_sync",
        _syncToken: (0, syncMappers_1.createSyncToken)("admin_sync", event.id),
    });
});
/**
 * 4. Admin DB orders/{orderId} status update -> Email notification via SendGrid or Firebase Trigger Email extension
 * Fires when an order/project transitions into 'Ready for Review' (or 'Delivered') or 'Complete' (or 'Completed').
 */
exports.notifyUserOnOrderStatusUpdate = (0, firestore_1.onDocumentUpdated)({
    document: "orders/{orderId}",
    database: syncMappers_1.ADMIN_DB_ID,
}, async (event) => {
    const change = event.data;
    if (!change)
        return;
    const beforeData = (change.before.data() || {});
    const afterData = (change.after.data() || {});
    await (0, statusEmailNotifier_1.dispatchOrderStatusEmailNotification)({
        orderId: event.params.orderId,
        eventId: event.id,
        beforeData,
        afterData,
        orderRef: change.after.ref,
        adminDb,
        env: {
            EMAIL_DELIVERY_PROVIDER: process.env.EMAIL_DELIVERY_PROVIDER,
            SENDGRID_API_KEY: process.env.SENDGRID_API_KEY,
            EMAIL_FROM: process.env.EMAIL_FROM,
            FIREBASE_MAIL_COLLECTION: process.env.FIREBASE_MAIL_COLLECTION,
            CLIENT_PORTAL_URL: process.env.CLIENT_PORTAL_URL,
            APP_URL: process.env.APP_URL,
        },
        deleteFieldValue: firestore_2.FieldValue.delete(),
    });
});
//# sourceMappingURL=index.js.map