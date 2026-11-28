"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.escapeHtml = escapeHtml;
exports.isValidRecipientEmail = isValidRecipientEmail;
exports.resolveEmailNotificationStage = resolveEmailNotificationStage;
exports.detectStatusEmailTrigger = detectStatusEmailTrigger;
exports.resolveEmailDeliveryMode = resolveEmailDeliveryMode;
exports.resolveEmailProvider = resolveEmailProvider;
exports.buildStatusEmailEventId = buildStatusEmailEventId;
exports.buildStatusNotificationEmail = buildStatusNotificationEmail;
exports.buildFirebaseExtensionMailDoc = buildFirebaseExtensionMailDoc;
exports.sendEmailViaSendGrid = sendEmailViaSendGrid;
exports.dispatchOrderStatusEmailNotification = dispatchOrderStatusEmailNotification;
function cleanString(value, maxLength) {
    if (typeof value !== "string")
        return "";
    const trimmed = value.trim();
    return maxLength ? trimmed.slice(0, maxLength) : trimmed;
}
function escapeHtml(value) {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}
function isValidRecipientEmail(value) {
    if (typeof value !== "string")
        return false;
    const trimmed = value.trim().toLowerCase();
    if (!trimmed || trimmed.length > 128)
        return false;
    return /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(trimmed);
}
function resolveEmailNotificationStage(rawStatus) {
    if (typeof rawStatus !== "string")
        return null;
    const normalized = rawStatus
        .trim()
        .toLowerCase()
        .replace(/[_\-]+/g, " ")
        .replace(/\s+/g, " ");
    switch (normalized) {
        case "ready for review":
        case "delivered":
            return "Ready for Review";
        case "complete":
        case "completed":
        case "order completed":
            return "Complete";
        default:
            return null;
    }
}
function detectStatusEmailTrigger(beforeData, afterData) {
    const prevStage = resolveEmailNotificationStage(beforeData.status);
    const nextStage = resolveEmailNotificationStage(afterData.status);
    if (!nextStage || nextStage === prevStage) {
        return null;
    }
    return {
        stage: nextStage,
        previousStatus: cleanString(beforeData.status, 64),
        nextStatus: cleanString(afterData.status, 64),
    };
}
function resolveEmailDeliveryMode(rawMode) {
    const normalized = cleanString(rawMode, 32).toLowerCase();
    if (normalized === "sendgrid")
        return "sendgrid";
    if (normalized === "firebase_extension" || normalized === "extension") {
        return "firebase_extension";
    }
    return "auto";
}
function resolveEmailProvider(env) {
    const mode = resolveEmailDeliveryMode(env.EMAIL_DELIVERY_PROVIDER);
    const hasSendGridKey = Boolean(env.SENDGRID_API_KEY?.trim());
    if (mode === "sendgrid") {
        if (!hasSendGridKey) {
            return {
                provider: null,
                error: "SENDGRID_API_KEY is required when EMAIL_DELIVERY_PROVIDER is set to sendgrid.",
            };
        }
        return { provider: "sendgrid" };
    }
    if (mode === "firebase_extension") {
        return { provider: "firebase_extension" };
    }
    return { provider: hasSendGridKey ? "sendgrid" : "firebase_extension" };
}
function buildStatusEmailEventId(orderId, stage, eventId) {
    const stageSlug = stage === "Ready for Review" ? "ready_for_review" : "complete";
    const cleanEvent = cleanString(eventId) || `${Date.now()}`;
    return `status_email_${orderId}_${stageSlug}_${cleanEvent}`
        .replace(/[^a-zA-Z0-9_\-]/g, "_")
        .slice(0, 128);
}
function resolveSafeHttpsUrl(rawUrl) {
    if (typeof rawUrl !== "string")
        return "";
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 2048)
        return "";
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === "https:" &&
            Boolean(parsed.hostname) &&
            parsed.hostname.includes(".")) {
            return parsed.toString();
        }
        return "";
    }
    catch {
        return "";
    }
}
function buildStatusNotificationEmail(params) {
    const rawEmail = params.orderData.clientEmail ?? params.orderData.email;
    const to = cleanString(rawEmail, 128).toLowerCase();
    if (!isValidRecipientEmail(to)) {
        return null;
    }
    const rawFrom = cleanString(params.fromEmail, 128).toLowerCase();
    const from = isValidRecipientEmail(rawFrom) ? rawFrom : "no-reply@pressreadyart.com";
    const orderNumber = cleanString(params.orderData.orderNumber || params.orderData.briefNumber, 32) ||
        `PRA-${params.orderId.substring(0, 4).toUpperCase()}`;
    const clientName = cleanString(params.orderData.clientName ||
        params.orderData.name ||
        params.orderData.fullName, 100) || "Client";
    const designName = cleanString(params.orderData.designName ||
        params.orderData.artworkTitle ||
        params.orderData.projectTitle ||
        params.orderData.title, 128) || "Artwork Project";
    const paymentStatus = cleanString(params.orderData.paymentStatus, 32);
    const paymentCleared = paymentStatus === "Paid" || paymentStatus === "Waived";
    const deliverableCount = paymentCleared && Array.isArray(params.orderData.deliverables)
        ? params.orderData.deliverables.length
        : 0;
    const safePortalUrl = resolveSafeHttpsUrl(params.portalUrl);
    const isReviewStage = params.stage === "Ready for Review";
    const subject = isReviewStage
        ? `Ready for Review: ${designName} (${orderNumber})`
        : `Project Complete: ${designName} (${orderNumber})`;
    const summaryLine = isReviewStage
        ? `Your project "${designName}" (${orderNumber}) is now Ready for Review.`
        : `Your project "${designName}" (${orderNumber}) has been marked Complete.`;
    const detailLine = isReviewStage
        ? deliverableCount > 0
            ? `${deliverableCount} deliverable file(s) are ready in your client portal. Please review your proofs and either approve completion or request revisions.`
            : "Your artwork proofs are ready for your inspection. Please open your client portal to review and approve or request revisions."
        : "All deliverables for this project have been finalized and archived in your client portal. Thank you for working with Press Ready Art Studio.";
    const text = [
        `Hello ${clientName},`,
        "",
        summaryLine,
        detailLine,
        safePortalUrl ? `Open Client Portal: ${safePortalUrl}` : "",
        "",
        "Press Ready Art Studio",
    ]
        .filter(Boolean)
        .join("\n");
    const html = [
        `<div style="font-family:'Plus Jakarta Sans',Arial,sans-serif;color:#0f172a;line-height:1.6;max-width:600px;">`,
        `<p>Hello ${escapeHtml(clientName)},</p>`,
        `<p><strong>${escapeHtml(summaryLine)}</strong></p>`,
        `<p>${escapeHtml(detailLine)}</p>`,
        safePortalUrl
            ? `<p><a href="${escapeHtml(safePortalUrl)}" style="display:inline-block;padding:10px 18px;background:#059669;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">View Project in Portal</a></p>`
            : "",
        `<p style="color:#475569;font-size:13px;">Project: ${escapeHtml(designName)} (${escapeHtml(orderNumber)})<br/>Status: ${escapeHtml(params.stage)}</p>`,
        `<p>Press Ready Art Studio</p>`,
        `</div>`,
    ]
        .filter(Boolean)
        .join("");
    return {
        to,
        from,
        subject: subject.slice(0, 160),
        text,
        html,
        orderNumber,
        clientName,
        designName,
    };
}
function buildFirebaseExtensionMailDoc(email, meta) {
    return {
        to: [email.to],
        from: email.from,
        message: {
            subject: email.subject,
            text: email.text,
            html: email.html,
        },
        orderId: meta.orderId,
        orderNumber: meta.orderNumber,
        statusStage: meta.stage,
        source: "notifyUserOnOrderStatusUpdate",
        createdAt: meta.createdAt,
    };
}
async function sendEmailViaSendGrid(params) {
    const apiKey = params.apiKey.trim();
    if (!apiKey) {
        return {
            ok: false,
            statusCode: 503,
            error: "Missing SENDGRID_API_KEY.",
        };
    }
    const fetchFn = params.fetchImpl ||
        globalThis.fetch;
    if (typeof fetchFn !== "function") {
        return {
            ok: false,
            statusCode: 500,
            error: "Global fetch API is unavailable in this Node.js runtime.",
        };
    }
    const resp = await fetchFn("https://api.sendgrid.com/v3/mail/send", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            personalizations: [{ to: [{ email: params.email.to }] }],
            from: { email: params.email.from, name: "Press Ready Art Studio" },
            subject: params.email.subject,
            content: [
                { type: "text/plain", value: params.email.text },
                { type: "text/html", value: params.email.html },
            ],
        }),
    });
    if (!resp.ok) {
        const detail = await resp.text().catch(() => "");
        return {
            ok: false,
            statusCode: resp.status,
            error: `SendGrid dispatch failed (${resp.status})${detail ? `: ${detail.slice(0, 300)}` : "."}`,
        };
    }
    const messageId = resp.headers?.get("x-message-id") || undefined;
    return { ok: true, messageId };
}
function isAlreadyExistsError(err) {
    const code = err?.code;
    return (code === 6 ||
        code === "already-exists" ||
        String(err).includes("ALREADY_EXISTS"));
}
async function dispatchOrderStatusEmailNotification(params) {
    const trigger = detectStatusEmailTrigger(params.beforeData, params.afterData);
    if (!trigger) {
        return { status: "ignored" };
    }
    const env = params.env || {};
    const nowFn = params.now || (() => new Date().toISOString());
    const nowIso = nowFn();
    const eventDocId = buildStatusEmailEventId(params.orderId, trigger.stage, params.eventId);
    const logRef = params.adminDb.collection("status_email_logs").doc(eventDocId);
    const emailPayload = buildStatusNotificationEmail({
        orderId: params.orderId,
        orderData: params.afterData,
        stage: trigger.stage,
        portalUrl: env.CLIENT_PORTAL_URL || env.APP_URL,
        fromEmail: env.EMAIL_FROM,
    });
    if (!emailPayload) {
        await logRef.set({
            orderId: params.orderId,
            stage: trigger.stage,
            status: "skipped",
            reason: "missing_or_invalid_client_email",
            createdAt: nowIso,
        }, { merge: true });
        return { status: "skipped", reason: "missing_or_invalid_client_email" };
    }
    const providerChoice = resolveEmailProvider({
        EMAIL_DELIVERY_PROVIDER: env.EMAIL_DELIVERY_PROVIDER,
        SENDGRID_API_KEY: env.SENDGRID_API_KEY,
    });
    if (providerChoice.provider === null) {
        await logRef.set({
            orderId: params.orderId,
            orderNumber: emailPayload.orderNumber,
            recipientEmail: emailPayload.to,
            stage: trigger.stage,
            status: "failed",
            errorMessage: providerChoice.error,
            createdAt: nowIso,
        }, { merge: true });
        await params.orderRef.update({
            lastStatusEmailStage: trigger.stage,
            lastStatusEmailError: providerChoice.error.slice(0, 500),
        });
        return { status: "failed", provider: null, error: providerChoice.error };
    }
    try {
        await logRef.create({
            orderId: params.orderId,
            orderNumber: emailPayload.orderNumber,
            recipientEmail: emailPayload.to,
            stage: trigger.stage,
            previousStatus: trigger.previousStatus,
            nextStatus: trigger.nextStatus,
            provider: providerChoice.provider,
            status: "processing",
            createdAt: nowIso,
        });
    }
    catch (err) {
        if (isAlreadyExistsError(err)) {
            return { status: "deduplicated", eventDocId };
        }
        throw err;
    }
    const clearErrorField = params.deleteFieldValue !== undefined ? params.deleteFieldValue : "";
    if (providerChoice.provider === "sendgrid") {
        const sendResult = await sendEmailViaSendGrid({
            apiKey: (env.SENDGRID_API_KEY || "").trim(),
            email: emailPayload,
            fetchImpl: params.fetchImpl,
        });
        const finishedAt = nowFn();
        if (!sendResult.ok) {
            await logRef.set({
                status: "failed",
                httpStatus: sendResult.statusCode,
                errorMessage: sendResult.error.slice(0, 1000),
                updatedAt: finishedAt,
            }, { merge: true });
            await params.orderRef.update({
                lastStatusEmailStage: trigger.stage,
                lastStatusEmailProvider: "sendgrid",
                lastStatusEmailError: sendResult.error.slice(0, 500),
            });
            return {
                status: "failed",
                provider: "sendgrid",
                error: sendResult.error,
            };
        }
        await logRef.set({
            status: "sent",
            providerMessageId: sendResult.messageId || null,
            sentAt: finishedAt,
            updatedAt: finishedAt,
        }, { merge: true });
        await params.orderRef.update({
            lastStatusEmailStage: trigger.stage,
            lastStatusEmailProvider: "sendgrid",
            lastStatusEmailSentAt: finishedAt,
            lastStatusEmailError: clearErrorField,
        });
        return {
            status: "sent",
            provider: "sendgrid",
            eventDocId,
            messageId: sendResult.messageId,
        };
    }
    const mailCollection = cleanString(env.FIREBASE_MAIL_COLLECTION, 128) || "mail";
    const mailDocRef = params.adminDb.collection(mailCollection).doc(eventDocId);
    const queuedAt = nowFn();
    try {
        await mailDocRef.create(buildFirebaseExtensionMailDoc(emailPayload, {
            orderId: params.orderId,
            orderNumber: emailPayload.orderNumber,
            stage: trigger.stage,
            createdAt: queuedAt,
        }));
    }
    catch (err) {
        if (!isAlreadyExistsError(err)) {
            await logRef.set({
                status: "failed",
                errorMessage: (err instanceof Error ? err.message : String(err)).slice(0, 1000),
                updatedAt: nowFn(),
            }, { merge: true });
            throw err;
        }
    }
    await logRef.set({
        status: "queued_extension",
        mailCollection,
        mailDocId: eventDocId,
        sentAt: queuedAt,
        updatedAt: queuedAt,
    }, { merge: true });
    await params.orderRef.update({
        lastStatusEmailStage: trigger.stage,
        lastStatusEmailProvider: "firebase_extension",
        lastStatusEmailSentAt: queuedAt,
        lastStatusEmailError: clearErrorField,
    });
    return {
        status: "queued_extension",
        provider: "firebase_extension",
        eventDocId,
        mailCollection,
    };
}
//# sourceMappingURL=statusEmailNotifier.js.map