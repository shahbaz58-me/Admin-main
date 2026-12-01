// server.ts
import express from "express";
import path from "path";
import { pathToFileURL } from "url";
import { initializeApp, getApps, getApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

// src/lib/validation.ts
var CURRENCY_SYMBOLS = {
  USD: "$",
  EUR: "\u20AC",
  GBP: "\xA3",
  CAD: "CA$",
  AUD: "A$"
};
var SUPPORTED_CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD"];
function formatCurrency(amount, currency = "USD") {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const symbol = CURRENCY_SYMBOLS[currency] || "$";
  return `${symbol}${safeAmount.toFixed(2)} ${currency}`;
}
function normalizeOrderStatus(rawStatus) {
  if (typeof rawStatus !== "string") return "Under Review";
  const normalized = rawStatus.trim().toLowerCase().replace(/[_\-]+/g, " ").replace(/\s+/g, " ");
  switch (normalized) {
    case "brief submitted":
    case "brief reviewed":
    case "brief review":
    case "submitted":
    case "reviewed":
    case "new":
    case "pending":
    case "under review":
      return "Under Review";
    case "quote sent":
    case "payment submitted":
    case "payment pending":
    case "pending payment":
    case "awaiting payment":
      return "Payment Pending";
    case "order in progress":
    case "in progress":
    case "processing":
      return "In Progress";
    case "ready for review":
    case "delivered":
      return "Delivered";
    case "revision requested":
    case "revision":
    case "revisions":
    case "in revision":
      return "In Revision";
    case "order completed":
    case "completed":
    case "complete":
    case "done":
      return "Completed";
    default:
      return "Under Review";
  }
}
function normalizeCurrency(rawCurrency) {
  if (typeof rawCurrency === "string" && SUPPORTED_CURRENCIES.includes(rawCurrency)) {
    return rawCurrency;
  }
  return "USD";
}
function isValidHttpsUrl(rawUrl) {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && Boolean(parsed.hostname) && parsed.hostname.includes(".");
  } catch {
    return false;
  }
}
function isSafeExternalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
function normalizeEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}
function isLowercaseEmailId(emailId) {
  if (typeof emailId !== "string") return false;
  if (!emailId || emailId.length <= 3 || emailId.length > 128) return false;
  if (emailId !== emailId.trim().toLowerCase()) return false;
  return /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(emailId);
}
function isValidEmail(email) {
  const clean = normalizeEmail(email);
  if (!clean || clean.length > 128) return false;
  return isLowercaseEmailId(clean);
}
function getAdminInviteLookupId(email) {
  const normalized = normalizeEmail(email);
  return isLowercaseEmailId(normalized) ? normalized : null;
}
function isValidOrderStoragePath(storagePath) {
  if (!storagePath || typeof storagePath !== "string") return false;
  const trimmed = storagePath.trim();
  if (!trimmed || trimmed.includes("..")) return false;
  return /^(briefs|orders)\/[a-zA-Z0-9_-]{1,128}\/(deliverables|proofs|references|attachments)\/[a-zA-Z0-9._-]{1,256}$/.test(
    trimmed
  );
}
function validatePaymentRequestInput(input) {
  if (input.orderStatus === "Completed") {
    return { valid: false, error: "Order is already completed and locked." };
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    return { valid: false, error: "Project Fee must be greater than 0." };
  }
  if (!SUPPORTED_CURRENCIES.includes(input.currency)) {
    return { valid: false, error: "Please select a supported currency." };
  }
  const cleanLink = typeof input.paymentLink === "string" ? input.paymentLink.trim() : "";
  if (cleanLink && !isValidHttpsUrl(cleanLink)) {
    return {
      valid: false,
      error: "Custom Payment Link must be a valid verified HTTPS URL (e.g. https://buy.stripe.com/...)."
    };
  }
  if (input.deliveryTime !== void 0) {
    const dtCheck = validateDeliveryTime(input.deliveryTime, false);
    if (dtCheck.valid === false) {
      return dtCheck;
    }
  }
  if (input.numberOfRevisions !== void 0) {
    const revCheck = validateNumberOfRevisions(input.numberOfRevisions);
    if (revCheck.valid === false) {
      return revCheck;
    }
  }
  return { valid: true };
}
function validatePaymentVerification(order) {
  if (order.status === "Completed") {
    return { valid: false, error: "Order is already completed." };
  }
  if (order.paymentStatus === "Paid") {
    return { valid: false, error: "Payment has already been verified for this order." };
  }
  if (!Number.isFinite(order.quoteAmount) || order.quoteAmount <= 0) {
    return {
      valid: false,
      error: "Set a Project Fee and send a payment request before verifying payment."
    };
  }
  return { valid: true };
}
function isPaymentCleared(paymentStatus) {
  return paymentStatus === "Paid" || paymentStatus === "Waived";
}
function validateRevisionResubmit(order) {
  if (order.status === "Completed") {
    return { valid: false, error: "Order is already completed and locked by the client." };
  }
  if (!isPaymentCleared(order.paymentStatus)) {
    return {
      valid: false,
      error: "Payment must be verified (Paid) or Waived before resubmitting deliverables."
    };
  }
  if (order.status !== "In Revision") {
    return {
      valid: false,
      error: "Only orders currently In Revision can be resubmitted."
    };
  }
  if (!order.deliverables || order.deliverables.length === 0) {
    return {
      valid: false,
      error: "Upload at least one revised deliverable file before marking Revision Completed / Resubmit."
    };
  }
  return { valid: true };
}
function appendActivityEvent(existingHistory, entry) {
  const list = Array.isArray(existingHistory) ? [...existingHistory] : [];
  if (entry.eventKey && list.some((e) => e.eventKey === entry.eventKey)) {
    return list;
  }
  const timestamp = entry.timestamp || (/* @__PURE__ */ new Date()).toISOString();
  const id = entry.eventKey || `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  return [
    ...list,
    {
      ...entry,
      id,
      timestamp
    }
  ];
}
function appendDeliverablesUnique(existing, incoming) {
  const result = Array.isArray(existing) ? [...existing] : [];
  for (const item of incoming) {
    const isDuplicate = result.some(
      (d) => d.id === item.id || d.name === item.name && d.version === item.version && (d.storagePath ? d.storagePath === item.storagePath : d.url === item.url)
    );
    if (!isDuplicate) {
      result.push(item);
    }
  }
  return result;
}
function resolveOpenRevisions(existing, resolvedBy, resolutionNotes) {
  const list = Array.isArray(existing) ? [...existing] : [];
  const resolvedAt = (/* @__PURE__ */ new Date()).toISOString();
  return list.map(
    (rev) => rev.status === "open" ? {
      ...rev,
      status: "resolved",
      resolvedAt,
      resolvedBy,
      resolutionNotes: resolutionNotes || rev.resolutionNotes || "Revised deliverables uploaded and resubmitted."
    } : rev
  );
}
var PRODUCTION_AND_DELIVERY_STATUSES = /* @__PURE__ */ new Set([
  "In Progress",
  "Delivered",
  "In Revision",
  "Completed"
]);
function validateStatusTransition(currentStatus, targetStatus, paymentStatus) {
  if (currentStatus === "Completed") {
    return { valid: false, error: "Completed orders are locked and cannot be modified." };
  }
  if (targetStatus !== currentStatus && PRODUCTION_AND_DELIVERY_STATUSES.has(targetStatus) && !isPaymentCleared(paymentStatus)) {
    return {
      valid: false,
      error: `Payment must be manually verified (Paid) or Waived before moving this order to ${targetStatus}. Use the Payment tab -> Verify Payment.`
    };
  }
  return { valid: true };
}
function validateDeliveryTime(raw, required = false) {
  const clean = typeof raw === "string" ? raw.trim() : "";
  if (required && !clean) {
    return { valid: false, error: "Delivery Time is required." };
  }
  if (clean.length > 64) {
    return {
      valid: false,
      error: "Delivery Time must be 64 characters or fewer."
    };
  }
  return { valid: true, value: clean };
}
function canEditDeliveryAndRevisions(order) {
  if (order.status === "Completed") {
    return { allowed: false, reason: "Completed orders are locked and cannot be modified." };
  }
  if (order.paymentStatus === "Paid" && !order.deliveryRevisionsUnlocked) {
    return {
      allowed: false,
      reason: "Delivery Time and Number of Revisions are locked because payment has been verified. An authorized Admin must explicitly reopen editing to make changes."
    };
  }
  return { allowed: true };
}
function validateNumberOfRevisions(raw) {
  if (raw === void 0 || raw === null || String(raw).trim() === "") {
    return { valid: true, value: null };
  }
  const num = Number(String(raw).trim());
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0 || num > 100) {
    return {
      valid: false,
      error: "Number of Revisions must be a whole number between 0 and 100."
    };
  }
  return { valid: true, value: num };
}
function parseUrlListInput(raw) {
  const entries = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\r\n]+/) : [];
  const seen = /* @__PURE__ */ new Set();
  const result = [];
  for (const item of entries) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}
function inferDeliverableFileNameFromUrl(rawUrl, fallbackPrefix = "print_ready_file") {
  try {
    const parsed = new URL(rawUrl.trim());
    const rawPath = parsed.pathname.split("/").pop() || "";
    const decoded = decodeURIComponent(rawPath);
    const tail = decoded.split("/").pop() || "";
    const cleaned = tail.replace(/^\d+_[a-z0-9]+_/i, "").trim();
    if (cleaned && cleaned.length <= 128) {
      return cleaned;
    }
  } catch {
  }
  return fallbackPrefix;
}
function inferDeliverableFileType(nameOrUrl) {
  const clean = nameOrUrl.split("?")[0].toLowerCase();
  if (/\.ai$/i.test(clean)) return "Adobe Illustrator (.AI)";
  if (/\.eps$/i.test(clean)) return "EPS Vector (.EPS)";
  if (/\.pdf$/i.test(clean)) return "Print-Ready PDF (.PDF)";
  if (/\.png$/i.test(clean)) return "300 DPI PNG (.PNG)";
  if (/\.svg$/i.test(clean)) return "Vector SVG (.SVG)";
  if (/\.dst$/i.test(clean)) return "Embroidery (.DST)";
  if (/\.(jpe?g|webp)$/i.test(clean)) return "Proof Preview Image";
  return "Final Print-Ready File";
}
function validateDeliverablesAndProofInput(input) {
  if (input.order.status === "Completed") {
    return { valid: false, error: "Completed orders are locked and cannot be modified." };
  }
  const cleanProofUrl = typeof input.watermarkedProofUrl === "string" ? input.watermarkedProofUrl.trim() : "";
  if (cleanProofUrl && !isValidHttpsUrl(cleanProofUrl)) {
    return {
      valid: false,
      error: "Watermarked Proof Preview URL must be a valid verified HTTPS URL."
    };
  }
  const hasDirectProofUrl = input.proofUrl !== void 0;
  const cleanDirectProofUrl = typeof input.proofUrl === "string" ? input.proofUrl.trim() : "";
  if (cleanDirectProofUrl && !isValidHttpsUrl(cleanDirectProofUrl)) {
    return {
      valid: false,
      error: "proofUrl must be a valid verified HTTPS URL."
    };
  }
  const hasDirectFinalFilesUrl = input.finalFilesUrl !== void 0;
  const cleanDirectFinalFilesUrl = typeof input.finalFilesUrl === "string" ? input.finalFilesUrl.trim() : "";
  if (cleanDirectFinalFilesUrl && !isValidHttpsUrl(cleanDirectFinalFilesUrl)) {
    return {
      valid: false,
      error: "finalFilesUrl must be a valid verified HTTPS URL."
    };
  }
  const parsedFinalUrls = parseUrlListInput(input.finalPrintReadyUrls);
  if (parsedFinalUrls.length > 25) {
    return {
      valid: false,
      error: "You can attach up to 25 Final Print-Ready Files URLs per order."
    };
  }
  for (const url of parsedFinalUrls) {
    if (!isValidHttpsUrl(url)) {
      return {
        valid: false,
        error: `Final Print-Ready File URL must be a valid verified HTTPS URL: ${url.slice(0, 80)}`
      };
    }
  }
  if ((parsedFinalUrls.length > 0 || Boolean(cleanDirectFinalFilesUrl)) && !isPaymentCleared(input.order.paymentStatus)) {
    return {
      valid: false,
      error: "Payment must be manually verified (Paid) or Waived before saving Final Print-Ready Files URLs or finalFilesUrl. Use the Payment tab -> Verify Payment first."
    };
  }
  if (input.setReadyForReview) {
    const transitionCheck = validateStatusTransition(
      input.order.status,
      "Delivered",
      input.order.paymentStatus
    );
    if (transitionCheck.valid === false) {
      return transitionCheck;
    }
    const hasAnyFiles = Boolean(cleanProofUrl) || Boolean(cleanDirectProofUrl) || Boolean(cleanDirectFinalFilesUrl) || parsedFinalUrls.length > 0 || Array.isArray(input.order.deliverables) && input.order.deliverables.length > 0;
    if (!hasAnyFiles) {
      return {
        valid: false,
        error: "Provide a proofUrl, Watermarked Proof Preview URL, finalFilesUrl, or at least one Final Print-Ready File URL before setting status to Ready for Review."
      };
    }
  }
  return {
    valid: true,
    watermarkedProofUrl: cleanProofUrl,
    finalPrintReadyUrls: parsedFinalUrls,
    ...hasDirectProofUrl ? { proofUrl: cleanDirectProofUrl } : {},
    ...hasDirectFinalFilesUrl ? { finalFilesUrl: cleanDirectFinalFilesUrl } : {}
  };
}
function validateRevisionRequestInput(input) {
  if (input.orderStatus === "Completed") {
    return {
      valid: false,
      error: "Order has already been accepted and completed. No further revisions can be requested."
    };
  }
  const clean = (input.feedback || "").trim();
  if (!clean || clean.length < 5) {
    return {
      valid: false,
      error: "Please provide detailed revision notes (minimum 5 characters)."
    };
  }
  if (clean.length > 2e3) {
    return {
      valid: false,
      error: "Revision notes must be 2,000 characters or fewer."
    };
  }
  if (input.numberOfRevisions !== void 0 && input.numberOfRevisions !== null) {
    const used = input.revisionHistory?.length || 0;
    if (used >= input.numberOfRevisions) {
      return {
        valid: false,
        error: `All included revisions have been used (${used}/${input.numberOfRevisions}). Contact studio to add revisions.`
      };
    }
  }
  return { valid: true, feedback: clean };
}
function validateReviewNote(note) {
  const clean = typeof note === "string" ? note.trim() : "";
  if (clean.length > 2e3) {
    return { valid: false, error: "Review update must be 2,000 characters or fewer." };
  }
  return { valid: true, value: clean };
}

// functions/src/syncMappers.ts
function cleanString(value, maxLength) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return maxLength ? trimmed.slice(0, maxLength) : trimmed;
}
function parseSyncTimestamp(value, fallback) {
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    return value.toDate().toISOString();
  }
  if (value && typeof value === "object") {
    const record = value;
    const seconds = typeof record._seconds === "number" ? record._seconds : typeof record.seconds === "number" ? record.seconds : null;
    if (seconds !== null && Number.isFinite(seconds)) {
      return new Date(seconds * 1e3).toISOString();
    }
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1e3 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
    return value.trim();
  }
  return fallback;
}
function buildDeliverableSummaries(rawDeliverables) {
  if (!Array.isArray(rawDeliverables)) return [];
  const summaries = [];
  for (let i = 0; i < rawDeliverables.length; i++) {
    const item = rawDeliverables[i];
    if (!item || typeof item !== "object") continue;
    const d = item;
    const summary = {
      id: cleanString(d.id, 128) || `deliv_${i + 1}`,
      name: cleanString(d.name, 128) || `deliverable_${i + 1}`,
      version: typeof d.version === "number" && Number.isFinite(d.version) ? d.version : 1,
      fileType: cleanString(d.fileType, 64) || "Print-Ready File",
      fileSize: cleanString(d.fileSize, 32) || "",
      uploadedAt: parseSyncTimestamp(d.uploadedAt, (/* @__PURE__ */ new Date()).toISOString())
    };
    const notes = cleanString(d.notes, 500);
    if (notes) {
      summary.notes = notes;
    }
    summaries.push(summary);
  }
  return summaries;
}
function sanitizeActivityHistoryForClient(rawHistory) {
  if (!Array.isArray(rawHistory)) return [];
  return rawHistory.filter((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const record = entry;
    const action = typeof record.action === "string" ? record.action : "";
    const eventKey = typeof record.eventKey === "string" ? record.eventKey : "";
    if (action === "Internal Notes Updated" || eventKey.startsWith("internal_")) {
      return false;
    }
    return true;
  }).map((entry) => {
    const record = entry;
    if (record.actorRole === "client") {
      return entry;
    }
    const { actorEmail: _stripAdminEmail, ...rest } = record;
    if (typeof rest.details === "string") {
      rest.details = rest.details.replace(
        /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g,
        "Studio Admin"
      );
    }
    return rest;
  });
}

// functions/src/statusEmailNotifier.ts
var DEFAULT_PORTAL_URL = "https://pressreadyart.com";
function cleanString2(value, maxLength) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return maxLength ? trimmed.slice(0, maxLength) : trimmed;
}
function escapeHtml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function isValidRecipientEmail(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed.length > 128) return false;
  return /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(trimmed);
}
function resolveEmailNotificationStage(rawStatus) {
  if (typeof rawStatus !== "string") return null;
  const normalized = rawStatus.trim().toLowerCase().replace(/[_\-]+/g, " ").replace(/\s+/g, " ");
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
function resolveSafeHttpsUrl(rawUrl, fallback = DEFAULT_PORTAL_URL) {
  if (typeof rawUrl === "string") {
    const trimmed = rawUrl.trim();
    if (trimmed && trimmed.length <= 2048) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === "https:" && Boolean(parsed.hostname) && parsed.hostname.includes(".")) {
          return parsed.pathname === "/" && !parsed.search && !parsed.hash ? parsed.origin : parsed.toString();
        }
      } catch {
      }
    }
  }
  return fallback;
}
function buildStatusNotificationEmail(params) {
  const rawEmail = params.orderData.clientEmail ?? params.orderData.email;
  const to = cleanString2(rawEmail, 128).toLowerCase();
  if (!isValidRecipientEmail(to)) {
    return null;
  }
  const rawFrom = cleanString2(params.fromEmail, 128).toLowerCase();
  const from = isValidRecipientEmail(rawFrom) ? rawFrom : "no-reply@pressreadyart.com";
  const orderNumber = cleanString2(params.orderData.orderNumber || params.orderData.briefNumber, 32) || `PRA-${params.orderId.substring(0, 4).toUpperCase()}`;
  const clientName = cleanString2(
    params.orderData.clientName || params.orderData.name || params.orderData.fullName,
    100
  ) || "Client";
  const designName = cleanString2(
    params.orderData.designName || params.orderData.artworkTitle || params.orderData.projectTitle || params.orderData.title,
    128
  ) || "Artwork Project";
  const paymentStatus = cleanString2(params.orderData.paymentStatus, 32);
  const paymentCleared = paymentStatus === "Paid" || paymentStatus === "Waived";
  const deliverableCount = paymentCleared && Array.isArray(params.orderData.deliverables) ? params.orderData.deliverables.length : 0;
  const safePortalUrl = resolveSafeHttpsUrl(params.portalUrl, DEFAULT_PORTAL_URL);
  const isReviewStage = params.stage === "Ready for Review";
  const subject = isReviewStage ? `Ready for Review: ${designName} (${orderNumber})` : `Project Complete: ${designName} (${orderNumber})`;
  const summaryLine = isReviewStage ? `Your project "${designName}" (${orderNumber}) is now Ready for Review.` : `Your project "${designName}" (${orderNumber}) has been marked Complete.`;
  const detailLine = isReviewStage ? deliverableCount > 0 ? `${deliverableCount} deliverable file(s) are ready in your client portal. Please review your proofs and either approve completion or request revisions.` : "Your artwork proofs are ready for your inspection. Please visit pressreadyart.com to review your proofs and either approve completion or request revisions." : "All final deliverables for this project are complete and archived in your client portal. Thank you for working with Press Ready Art Studio.";
  const statusMessage = `${summaryLine} ${detailLine}`;
  const text = [
    `Hello ${clientName},`,
    "",
    summaryLine,
    detailLine,
    `Open Client Portal: ${safePortalUrl}`,
    "",
    "Press Ready Art Studio"
  ].join("\n");
  const html = [
    `<div style="font-family:'Plus Jakarta Sans',Arial,sans-serif;color:#0f172a;line-height:1.6;max-width:600px;">`,
    `<p>Hello ${escapeHtml(clientName)},</p>`,
    `<p><strong>${escapeHtml(summaryLine)}</strong></p>`,
    `<p>${escapeHtml(detailLine)}</p>`,
    `<p><a href="${escapeHtml(
      safePortalUrl
    )}" style="display:inline-block;padding:10px 18px;background:#059669;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">View Project at pressreadyart.com</a></p>`,
    `<p style="color:#475569;font-size:13px;">Project: ${escapeHtml(
      designName
    )} (${escapeHtml(orderNumber)})<br/>Status: ${escapeHtml(
      params.stage
    )}</p>`,
    `<p>Press Ready Art Studio</p>`,
    `</div>`
  ].join("");
  const templateParams = {
    to_email: to,
    client_email: to,
    to_name: clientName,
    client_name: clientName,
    order_id: params.orderId,
    order_number: orderNumber,
    design_name: designName,
    project_name: designName,
    status: params.stage,
    status_label: params.stage,
    subject: subject.slice(0, 160),
    status_message: statusMessage,
    message: statusMessage,
    portal_url: safePortalUrl,
    project_url: safePortalUrl,
    deliverable_count: deliverableCount,
    from_name: "Press Ready Art Studio",
    reply_to: from
  };
  return {
    to,
    from,
    subject: subject.slice(0, 160),
    statusMessage,
    portalUrl: safePortalUrl,
    text,
    html,
    orderNumber,
    clientName,
    designName,
    templateParams
  };
}
async function sendEmailViaEmailJS(params) {
  const serviceId = params.serviceId.trim();
  const templateId = params.templateId.trim();
  const publicKey = params.publicKey.trim();
  const privateKey = params.privateKey?.trim();
  if (!serviceId || !templateId || !publicKey) {
    return {
      ok: false,
      statusCode: 503,
      error: "Missing EmailJS configuration (EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, EMAILJS_PUBLIC_KEY)."
    };
  }
  const fetchFn = params.fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return {
      ok: false,
      statusCode: 500,
      error: "Global fetch API is unavailable in this Node.js runtime."
    };
  }
  const payload = {
    service_id: serviceId,
    template_id: templateId,
    user_id: publicKey,
    template_params: params.templateParams
  };
  if (privateKey) {
    payload.accessToken = privateKey;
  }
  const resp = await fetchFn("https://api.emailjs.com/api/v1.0/email/send", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    return {
      ok: false,
      statusCode: resp.status,
      error: `EmailJS dispatch failed (${resp.status})${detail ? `: ${detail.slice(0, 300)}` : "."}`
    };
  }
  return { ok: true };
}
async function sendEmailViaSendGrid(params) {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    return {
      ok: false,
      statusCode: 503,
      error: "Missing SENDGRID_API_KEY."
    };
  }
  const fetchFn = params.fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return {
      ok: false,
      statusCode: 500,
      error: "Global fetch API is unavailable in this Node.js runtime."
    };
  }
  const resp = await fetchFn("https://api.sendgrid.com/v3/mail/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: params.email.to }] }],
      from: { email: params.email.from, name: "Press Ready Art Studio" },
      subject: params.email.subject,
      content: [
        { type: "text/plain", value: params.email.text },
        { type: "text/html", value: params.email.html }
      ]
    })
  });
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    return {
      ok: false,
      statusCode: resp.status,
      error: `SendGrid dispatch failed (${resp.status})${detail ? `: ${detail.slice(0, 300)}` : "."}`
    };
  }
  const messageId = resp.headers?.get("x-message-id") || void 0;
  return { ok: true, messageId };
}

// server.ts
var PRIMARY_ADMIN_EMAIL = "txrespect6@gmail.com";
var SHARED_DATABASE_ID = "ai-studio-7913c6fb-2aa9-4386-acf7-210eb4b17b26";
var ADMIN_DATABASE_ID = SHARED_DATABASE_ID;
var STORAGE_BUCKET = "round-benefit-5zp2g.firebasestorage.app";
var firebaseAdminApp = getApps().length ? getApp() : initializeApp({ projectId: "round-benefit-5zp2g", storageBucket: STORAGE_BUCKET });
function resolveAllowedAdminEmails(extraEmails) {
  const allowed = /* @__PURE__ */ new Set([PRIMARY_ADMIN_EMAIL]);
  const envList = (process.env.ADMIN_ALLOWED_EMAILS || "").split(",").map((entry) => entry.trim().toLowerCase()).filter((entry) => isValidEmail(entry));
  for (const email of envList) {
    allowed.add(email);
  }
  if (Array.isArray(extraEmails)) {
    for (const raw of extraEmails) {
      const clean = raw.trim().toLowerCase();
      if (isValidEmail(clean)) {
        allowed.add(clean);
      }
    }
  }
  return allowed;
}
async function checkFirestoreAdminRecord(adminDb, uid, email) {
  const normalizedEmail = getAdminInviteLookupId(email);
  if (!uid || !normalizedEmail) {
    return false;
  }
  const [adminDoc, inviteDoc] = await Promise.all([
    adminDb.collection("admins").doc(uid).get(),
    adminDb.collection("adminInvites").doc(normalizedEmail).get()
  ]);
  if (adminDoc.exists) {
    const adminData = adminDoc.data?.();
    const role = adminData?.role;
    if (role === "superadmin" || role === "admin" || role === "designer") {
      return true;
    }
  }
  if (inviteDoc.exists) {
    const inviteData = inviteDoc.data?.();
    const inviteRole = inviteData?.role;
    const inviteEmail = typeof inviteData?.email === "string" ? normalizeEmail(inviteData.email) : "";
    if ((inviteRole === "admin" || inviteRole === "designer") && (!inviteEmail || inviteEmail === normalizedEmail)) {
      return true;
    }
  }
  return false;
}
function getDefaultAdminDb() {
  return getFirestore(firebaseAdminApp, ADMIN_DATABASE_ID);
}
function isIamOrCredentialsError(err) {
  const code = err?.code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === 7 || code === 16 || code === "permission-denied" || msg.includes("PERMISSION_DENIED") || msg.includes("UNAUTHENTICATED") || msg.includes("does not have permission") || msg.includes("Could not load the default credentials") || msg.includes("Could not refresh access token") || msg.includes("Unable to detect a Project Id") || msg.includes("iam.serviceAccounts.signBlob");
}
async function defaultIsFirestoreAdmin(uid, email) {
  try {
    const adminDb = getDefaultAdminDb();
    return await checkFirestoreAdminRecord(adminDb, uid, email);
  } catch {
    return false;
  }
}
async function resolveDefaultSignedDownloadUrl(storagePath) {
  const bucket = getStorage(firebaseAdminApp).bucket(STORAGE_BUCKET);
  const file = bucket.file(storagePath);
  const [signedUrl] = await file.getSignedUrl({
    version: "v4",
    action: "read",
    expires: Date.now() + 5 * 60 * 1e3
  });
  return signedUrl;
}
function escapeHtml2(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function validateInvitationPayload(body) {
  if (!body || typeof body !== "object") {
    return { valid: false, error: "Invalid request body." };
  }
  const raw = body;
  const clientEmail = typeof raw.clientEmail === "string" ? raw.clientEmail.trim().toLowerCase() : "";
  const clientName = typeof raw.clientName === "string" ? raw.clientName.trim() : "";
  const designName = typeof raw.designName === "string" ? raw.designName.trim() : "";
  const orderId = typeof raw.orderId === "string" ? raw.orderId.trim().slice(0, 128) : void 0;
  const orderNumber = typeof raw.orderNumber === "string" ? raw.orderNumber.trim().slice(0, 32) : void 0;
  const paymentLink = typeof raw.paymentLink === "string" ? raw.paymentLink.trim() : "";
  const quoteAmount = typeof raw.quoteAmount === "number" ? raw.quoteAmount : Number(raw.quoteAmount ?? 0);
  if (!isValidEmail(clientEmail)) {
    return { valid: false, error: "Valid clientEmail is required." };
  }
  if (!clientName || clientName.length > 100) {
    return { valid: false, error: "clientName is required (max 100 chars)." };
  }
  if (!designName || designName.length > 128) {
    return { valid: false, error: "designName is required (max 128 chars)." };
  }
  if (!Number.isFinite(quoteAmount) || quoteAmount < 0 || quoteAmount > 1e6) {
    return { valid: false, error: "quoteAmount must be a non-negative number." };
  }
  if (paymentLink && !isValidHttpsUrl(paymentLink)) {
    return { valid: false, error: "paymentLink must be a valid HTTPS URL." };
  }
  const normalizedQuote = Math.round(quoteAmount * 100) / 100;
  const status = typeof raw.status === "string" && raw.status.trim() ? normalizeOrderStatus(raw.status) : normalizedQuote > 0 || Boolean(paymentLink) ? "Payment Pending" : "Under Review";
  return {
    valid: true,
    data: {
      orderId,
      orderNumber,
      clientEmail,
      clientName,
      designName,
      quoteAmount: normalizedQuote,
      paymentLink,
      status
    }
  };
}
async function verifyBearerTokenClaims(req, res, deps = {}) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) {
    res.status(401).json({
      success: false,
      error: "Missing Bearer Firebase ID token."
    });
    return null;
  }
  let decoded;
  try {
    const verifyFn = deps.verifyIdToken || ((idToken) => getAuth(firebaseAdminApp).verifyIdToken(idToken));
    decoded = await verifyFn(token);
  } catch {
    res.status(401).json({
      success: false,
      error: "Invalid or expired Firebase ID token."
    });
    return null;
  }
  const email = typeof decoded.email === "string" ? decoded.email.trim().toLowerCase() : "";
  if (!decoded.email_verified || !email) {
    res.status(403).json({
      success: false,
      error: "Verified email address required."
    });
    return null;
  }
  return { ...decoded, email };
}
async function isAuthorizedAdmin(decoded, deps = {}) {
  const email = (decoded.email || "").trim().toLowerCase();
  if (!email) return false;
  const allowedEmails = resolveAllowedAdminEmails(deps.allowedAdminEmails);
  if (allowedEmails.has(email)) return true;
  if (deps.isFirestoreAdmin) {
    return deps.isFirestoreAdmin(decoded.uid, email);
  }
  if (deps.adminDb) {
    try {
      return await checkFirestoreAdminRecord(deps.adminDb, decoded.uid, email);
    } catch {
      return false;
    }
  }
  return defaultIsFirestoreAdmin(decoded.uid, email);
}
async function verifyBearerAdminToken(req, res, deps = {}) {
  const decoded = await verifyBearerTokenClaims(req, res, deps);
  if (!decoded) return null;
  const authorized = await isAuthorizedAdmin(decoded, deps);
  if (!authorized) {
    res.status(403).json({
      success: false,
      error: "Forbidden: authorized studio admin access required."
    });
    return null;
  }
  return decoded;
}
async function loadOrderDocument(adminDb, orderId) {
  const briefsRef = adminDb.collection("briefs").doc(orderId);
  const briefsSnap = await briefsRef.get();
  if (briefsSnap.exists) {
    return {
      ref: briefsRef,
      data: briefsSnap.data?.() || {},
      collectionName: "briefs"
    };
  }
  const ordersRef = adminDb.collection("orders").doc(orderId);
  const ordersSnap = await ordersRef.get();
  if (ordersSnap.exists) {
    return {
      ref: ordersRef,
      data: ordersSnap.data?.() || {},
      collectionName: "orders"
    };
  }
  return null;
}
function isValidOrderIdParam(orderId) {
  return /^[a-zA-Z0-9_\-]{1,128}$/.test(orderId);
}
function isCallerOrderOwner(claims, orderData) {
  const clientEmail = typeof orderData.clientEmail === "string" ? orderData.clientEmail.trim().toLowerCase() : typeof orderData.email === "string" ? orderData.email.trim().toLowerCase() : "";
  const clientUid = typeof orderData.clientUid === "string" ? orderData.clientUid.trim() : typeof orderData.userId === "string" ? orderData.userId.trim() : typeof orderData.uid === "string" ? orderData.uid.trim() : "";
  return Boolean(claims.email && clientEmail && claims.email === clientEmail) || Boolean(claims.uid && clientUid && claims.uid === clientUid);
}
function stripDeliverablesForClient(deliverables) {
  return deliverables.map((item) => {
    const { storagePath: _sp, uploadedBy: _ub, ...rest } = item;
    return {
      ...rest,
      uploadedBy: "Press Ready Studio"
    };
  });
}
async function mirrorPrivateAdminOrderFields(adminDb, orderId, sourceData, fields, now) {
  const clientEmail = typeof sourceData.clientEmail === "string" ? sourceData.clientEmail.trim().toLowerCase() : typeof sourceData.email === "string" ? sourceData.email.trim().toLowerCase() : "";
  await adminDb.collection("orders").doc(orderId).set(
    {
      ...fields,
      orderNumber: String(sourceData.orderNumber || sourceData.briefNumber || orderId),
      clientEmail,
      clientName: String(sourceData.clientName || sourceData.name || "Client"),
      designName: String(sourceData.designName || sourceData.artworkTitle || "Artwork Brief"),
      updatedAt: now,
      lastSyncedBy: "admin_panel"
    },
    { merge: true }
  );
}
async function writeServerAdminNotification(adminDb, params) {
  const safeId = params.docId.replace(/[^a-zA-Z0-9_\-]/g, "_").slice(0, 128);
  await adminDb.collection("notifications").doc(safeId).set(
    {
      type: params.type,
      title: params.title.slice(0, 128),
      message: params.message.slice(0, 500),
      orderId: params.orderId.slice(0, 128),
      orderNumber: params.orderNumber.slice(0, 32),
      read: false,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    },
    { merge: false }
  );
}
async function dispatchRealEmail(payload) {
  const sendgridKey = process.env.SENDGRID_API_KEY?.trim();
  const mailgunKey = process.env.MAILGUN_API_KEY?.trim();
  const mailgunDomain = process.env.MAILGUN_DOMAIN?.trim();
  const fromAddress = process.env.EMAIL_FROM?.trim() || "no-reply@pressreadyart.com";
  const subject = `Artwork Brief Recorded: ${payload.designName}${payload.orderNumber ? ` (${payload.orderNumber})` : ""}`;
  const textBody = [
    `Hello ${payload.clientName},`,
    "",
    `Your artwork brief "${payload.designName}" has been recorded under status ${payload.status}.`,
    `Quoted Amount: $${payload.quoteAmount.toFixed(2)} USD`,
    payload.paymentLink ? `Payment Link: ${payload.paymentLink}` : "",
    "",
    "Press Ready Art Studio"
  ].filter(Boolean).join("\n");
  const htmlBody = [
    `<p>Hello ${escapeHtml2(payload.clientName)},</p>`,
    `<p>Your artwork brief <strong>${escapeHtml2(payload.designName)}</strong> has been recorded under status <strong>${escapeHtml2(payload.status)}</strong>.</p>`,
    `<p><strong>Quoted Amount:</strong> $${payload.quoteAmount.toFixed(2)} USD</p>`,
    payload.paymentLink ? `<p><strong>Payment Link:</strong> <a href="${escapeHtml2(payload.paymentLink)}">${escapeHtml2(payload.paymentLink)}</a></p>` : "",
    `<p>Press Ready Art Studio</p>`
  ].filter(Boolean).join("");
  if (sendgridKey) {
    const resp = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sendgridKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: payload.clientEmail, name: payload.clientName }] }],
        from: { email: fromAddress, name: "Press Ready Art Studio" },
        subject,
        content: [
          { type: "text/plain", value: textBody },
          { type: "text/html", value: htmlBody }
        ]
      })
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      return {
        sent: false,
        statusCode: 502,
        error: `SendGrid dispatch failed (${resp.status})${detail ? `: ${detail.slice(0, 200)}` : "."}`
      };
    }
    return { sent: true, provider: "sendgrid" };
  }
  if (mailgunKey && mailgunDomain) {
    const form = new URLSearchParams({
      from: `Press Ready Art Studio <${fromAddress}>`,
      to: payload.clientEmail,
      subject,
      text: textBody,
      html: htmlBody
    });
    const authToken = Buffer.from(`api:${mailgunKey}`).toString("base64");
    const resp = await fetch(`https://api.mailgun.net/v3/${encodeURIComponent(mailgunDomain)}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${authToken}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: form.toString()
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      return {
        sent: false,
        statusCode: 502,
        error: `Mailgun dispatch failed (${resp.status})${detail ? `: ${detail.slice(0, 200)}` : "."}`
      };
    }
    return { sent: true, provider: "mailgun" };
  }
  return {
    sent: false,
    statusCode: 503,
    error: "Email provider is not configured. Missing SENDGRID_API_KEY (or MAILGUN_API_KEY + MAILGUN_DOMAIN) in environment variables. Brief created successfully in Firestore, but automated email dispatch is disabled until a provider is configured."
  };
}
function createApiApp(deps = {}) {
  const app = express();
  app.use(express.json({ limit: "128kb" }));
  app.get("/api/sync/status", async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;
    res.status(200).json({
      success: true,
      architecture: "single_database_shared_canonical",
      databaseId: ADMIN_DATABASE_ID,
      canonicalCollection: "briefs",
      legacyCollection: "orders",
      checkedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
  });
  app.post("/api/sync/trigger", async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;
    res.status(200).json({
      success: true,
      architecture: "single_database_shared_canonical",
      databaseId: ADMIN_DATABASE_ID,
      canonicalCollection: "briefs",
      message: "Single shared Firestore database architecture on ai-studio-7913c6fb-2aa9-4386-acf7-210eb4b17b26. Client Website and Admin Panel connect directly to canonical /briefs."
    });
  });
  app.post(["/api/orders/:orderId/quote-update", "/api/briefs/:orderId/quote-update"], async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;
    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: "Invalid orderId." });
      return;
    }
    const adminDb = deps.adminDb || getDefaultAdminDb();
    try {
      const found = await loadOrderDocument(adminDb, orderId);
      if (!found) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }
      const raw = req.body && typeof req.body === "object" ? req.body : {};
      const existingData = found.data;
      const currentStatus = normalizeOrderStatus(existingData.status);
      const currentPaymentStatus = typeof existingData.paymentStatus === "string" ? existingData.paymentStatus : "Unquoted";
      const amount = Number(raw.amount);
      const currency = normalizeCurrency(raw.currency);
      const paymentLink = typeof raw.paymentLink === "string" ? raw.paymentLink.trim() : "";
      const deliveryTime = typeof raw.deliveryTime === "string" ? raw.deliveryTime : void 0;
      const numberOfRevisions = raw.numberOfRevisions;
      const check = validatePaymentRequestInput({
        amount,
        currency,
        paymentLink,
        orderStatus: currentStatus,
        deliveryTime,
        numberOfRevisions
      });
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }
      const dtCheck = deliveryTime !== void 0 ? validateDeliveryTime(deliveryTime, false) : { valid: true, value: String(existingData.turnaroundUrgency || "") };
      if (dtCheck.valid === false) {
        res.status(400).json({ success: false, error: dtCheck.error });
        return;
      }
      const revCheck = numberOfRevisions !== void 0 ? validateNumberOfRevisions(numberOfRevisions) : {
        valid: true,
        value: typeof existingData.numberOfRevisions === "number" ? existingData.numberOfRevisions : null
      };
      if (revCheck.valid === false) {
        res.status(400).json({ success: false, error: revCheck.error });
        return;
      }
      const deliveryChanged = deliveryTime !== void 0 && dtCheck.value !== String(existingData.turnaroundUrgency || "");
      const revisionsChanged = numberOfRevisions !== void 0 && (revCheck.value ?? void 0) !== existingData.numberOfRevisions;
      if (deliveryChanged || revisionsChanged) {
        const lockCheck = canEditDeliveryAndRevisions({
          status: currentStatus,
          paymentStatus: currentPaymentStatus,
          deliveryRevisionsUnlocked: Boolean(existingData.deliveryRevisionsUnlocked)
        });
        if (lockCheck.allowed === false) {
          res.status(409).json({ success: false, error: lockCheck.reason });
          return;
        }
      }
      const noteCheck = validateReviewNote(
        typeof raw.reviewNotes === "string" ? raw.reviewNotes : void 0
      );
      if (noteCheck.valid === false) {
        res.status(400).json({ success: false, error: noteCheck.error });
        return;
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const orderNumber = String(existingData.orderNumber || existingData.briefNumber || orderId);
      const formattedAmount = formatCurrency(amount, currency);
      const cleanInstructions = typeof raw.paymentInstructions === "string" ? raw.paymentInstructions.trim().slice(0, 1e3) : "";
      const cleanBreakdown = typeof raw.quoteBreakdown === "string" ? raw.quoteBreakdown.trim().slice(0, 1e3) : "";
      const cleanReviewNotes = noteCheck.value;
      const summaryParts = [];
      if (dtCheck.value) summaryParts.push(`Delivery: ${dtCheck.value}`);
      if (revCheck.value !== null) summaryParts.push(`Revisions: ${revCheck.value}`);
      const updatedHistory = appendActivityEvent(
        existingData.activityHistory,
        {
          eventKey: `payment_requested_${orderId}_${now}`,
          action: "Quote & Payment Pending Updated",
          details: `Updated fee to ${formattedAmount}${paymentLink ? " with verified HTTPS external payment link" : " (no external payment link)"}.${summaryParts.length ? ` (${summaryParts.join(" \xB7 ")})` : ""}${cleanReviewNotes ? ` Note: "${cleanReviewNotes}"` : ""}`,
          actorRole: "admin",
          actorEmail: admin.email,
          timestamp: now
        }
      );
      const isBrief = found.collectionName === "briefs";
      const updatePayload = {
        quoteAmount: Math.round(amount * 100) / 100,
        amount: Math.round(amount * 100) / 100,
        currency,
        quoteBreakdown: cleanBreakdown,
        paymentLink,
        paymentUrl: paymentLink,
        paymentInstructions: cleanInstructions,
        paymentStatus: "Pending Payment",
        paymentRequestedAt: now,
        paymentRequestedBy: isBrief ? "Press Ready Studio" : admin.email || "Admin",
        status: "Payment Pending",
        clientNotification: {
          type: "payment_pending",
          title: `Quote ready for ${orderNumber}`,
          message: `Price set to ${formattedAmount}. Status moved to Payment Pending.`,
          createdAt: now
        },
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: "admin_panel"
      };
      if (deliveryTime !== void 0) {
        updatePayload.turnaroundUrgency = dtCheck.value;
        updatePayload.deliveryTime = dtCheck.value;
      }
      if (numberOfRevisions !== void 0) {
        updatePayload.numberOfRevisions = revCheck.value !== null ? revCheck.value : deps.adminDb ? null : FieldValue.delete();
      }
      if (cleanReviewNotes) {
        updatePayload.reviewNotes = cleanReviewNotes;
        updatePayload.clientReviewUpdate = cleanReviewNotes;
        updatePayload.reviewRecordedAt = now;
        updatePayload.reviewRecordedBy = isBrief ? "Press Ready Studio" : admin.email || "Admin";
      }
      await found.ref.update(updatePayload);
      await writeServerAdminNotification(adminDb, {
        docId: `status_change_${orderId}_pay_req_${now}`,
        type: "status_change",
        title: `Order ${orderNumber} moved to Payment Pending`,
        message: `Quote updated to ${formattedAmount}${paymentLink ? " with external payment link" : ""}.`,
        orderId,
        orderNumber
      });
      res.status(200).json({
        success: true,
        orderId,
        status: "Payment Pending",
        paymentStatus: "Pending Payment",
        updatedAt: now
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: "SERVER_IAM_NOT_CONFIGURED",
          error: "Server runtime lacks Cloud Datastore IAM permissions for direct Firestore writes."
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : "Failed to update quote and move to Payment Pending."
      });
    }
  });
  app.post(["/api/orders/:orderId/verify-payment", "/api/briefs/:orderId/verify-payment"], async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;
    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: "Invalid orderId." });
      return;
    }
    const adminDb = deps.adminDb || getDefaultAdminDb();
    try {
      const found = await loadOrderDocument(adminDb, orderId);
      if (!found) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }
      const existingData = found.data;
      const currentStatus = normalizeOrderStatus(existingData.status);
      const currentPaymentStatus = typeof existingData.paymentStatus === "string" ? existingData.paymentStatus : "Unquoted";
      const quoteAmount = Number(existingData.quoteAmount ?? existingData.amount ?? 0);
      const check = validatePaymentVerification({
        status: currentStatus,
        paymentStatus: currentPaymentStatus,
        quoteAmount
      });
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }
      const raw = req.body && typeof req.body === "object" ? req.body : {};
      const cleanRef = typeof raw.paymentReference === "string" ? raw.paymentReference.trim().slice(0, 128) : "";
      const currency = normalizeCurrency(existingData.currency);
      const formattedAmount = formatCurrency(quoteAmount, currency);
      const orderNumber = String(existingData.orderNumber || existingData.briefNumber || orderId);
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const isBrief = found.collectionName === "briefs";
      const updatedHistory = appendActivityEvent(
        existingData.activityHistory,
        {
          eventKey: `payment_verified_${orderId}`,
          action: "Payment Manually Verified",
          details: isBrief ? `Studio Admin verified ${formattedAmount} received. Order moved to In Progress and Delivery & Revisions locked.` : `Admin ${admin.email || "Studio Admin"} verified ${formattedAmount} received${cleanRef ? ` (Ref: ${cleanRef})` : ""}. Order moved to In Progress and Delivery & Revisions locked.`,
          actorRole: "admin",
          actorEmail: admin.email,
          timestamp: now
        }
      );
      const verifyUpdatePayload = {
        paymentStatus: "Paid",
        paymentVerifiedAt: now,
        deliveryRevisionsUnlocked: false,
        status: "In Progress",
        clientNotification: {
          type: "payment_verified",
          title: `Payment verified for ${orderNumber}`,
          message: `Payment of ${formattedAmount} confirmed. Artwork production is now In Progress.`,
          createdAt: now
        },
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: "admin_panel"
      };
      if (!isBrief) {
        verifyUpdatePayload.paymentVerifiedBy = admin.email || "Admin";
        verifyUpdatePayload.paymentReference = cleanRef;
      }
      await found.ref.update(verifyUpdatePayload);
      if (isBrief) {
        await mirrorPrivateAdminOrderFields(
          adminDb,
          orderId,
          existingData,
          {
            paymentStatus: "Paid",
            paymentVerifiedAt: now,
            paymentVerifiedBy: admin.email || "Admin",
            paymentReference: cleanRef,
            status: "In Progress"
          },
          now
        );
      }
      await writeServerAdminNotification(adminDb, {
        docId: `payment_made_${orderId}_payment_verified`,
        type: "payment_made",
        title: `Payment verified for ${orderNumber}`,
        message: `Admin confirmed ${formattedAmount}. Production started (In Progress).`,
        orderId,
        orderNumber
      });
      res.status(200).json({
        success: true,
        orderId,
        paymentStatus: "Paid",
        status: "In Progress",
        paymentVerifiedAt: now
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: "SERVER_IAM_NOT_CONFIGURED",
          error: "Server runtime lacks Cloud Datastore IAM permissions for manual payment verification."
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : "Failed to verify payment."
      });
    }
  });
  app.post(["/api/orders/:orderId/deliver", "/api/briefs/:orderId/deliver"], async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;
    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: "Invalid orderId." });
      return;
    }
    const adminDb = deps.adminDb || getDefaultAdminDb();
    try {
      const found = await loadOrderDocument(adminDb, orderId);
      if (!found) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }
      const existingData = found.data;
      const isBrief = found.collectionName === "briefs";
      const privateSnap = isBrief ? await adminDb.collection("orders").doc(orderId).get() : null;
      const privateData = privateSnap && privateSnap.exists ? privateSnap.data?.() || {} : null;
      const currentStatus = normalizeOrderStatus(existingData.status);
      const currentPaymentStatus = typeof existingData.paymentStatus === "string" ? existingData.paymentStatus : "Unquoted";
      const briefDeliverables = Array.isArray(existingData.deliverables) ? existingData.deliverables : [];
      const privateDeliverables = privateData && Array.isArray(privateData.deliverables) ? privateData.deliverables : [];
      const existingDeliverables = privateDeliverables.length > 0 ? appendDeliverablesUnique(privateDeliverables, briefDeliverables) : briefDeliverables;
      const raw = req.body && typeof req.body === "object" ? req.body : {};
      const watermarkedProofUrl = typeof raw.watermarkedProofUrl === "string" ? raw.watermarkedProofUrl : typeof existingData.watermarkedProofUrl === "string" ? existingData.watermarkedProofUrl : "";
      const proofUrl = typeof raw.proofUrl === "string" ? raw.proofUrl : typeof existingData.proofUrl === "string" ? existingData.proofUrl : void 0;
      const finalFilesUrl = typeof raw.finalFilesUrl === "string" ? raw.finalFilesUrl : typeof existingData.finalFilesUrl === "string" ? existingData.finalFilesUrl : privateData && typeof privateData.finalFilesUrl === "string" ? privateData.finalFilesUrl : void 0;
      const finalPrintReadyUrls = Array.isArray(raw.finalPrintReadyUrls) ? raw.finalPrintReadyUrls : Array.isArray(existingData.finalPrintReadyUrls) && existingData.finalPrintReadyUrls.length > 0 ? existingData.finalPrintReadyUrls : privateData && Array.isArray(privateData.finalPrintReadyUrls) ? privateData.finalPrintReadyUrls : [];
      const setReadyForReview = raw.setReadyForReview !== false;
      if (setReadyForReview && (currentStatus === "In Revision" || String(existingData.status) === "Revision Requested") && !Array.isArray(raw.deliverables) && !Array.isArray(raw.finalPrintReadyUrls) && !raw.watermarkedProofUrl && !raw.proofUrl) {
        const resubmitCheck = validateRevisionResubmit({
          status: currentStatus,
          paymentStatus: currentPaymentStatus,
          deliverables: existingDeliverables
        });
        if (resubmitCheck.valid === false) {
          res.status(400).json({ success: false, error: resubmitCheck.error });
          return;
        }
      }
      const check = validateDeliverablesAndProofInput({
        order: {
          status: currentStatus,
          paymentStatus: currentPaymentStatus,
          deliverables: existingDeliverables
        },
        watermarkedProofUrl,
        finalPrintReadyUrls,
        proofUrl,
        finalFilesUrl,
        setReadyForReview
      });
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const paymentCleared = isPaymentCleared(currentPaymentStatus);
      const incomingDeliverables = Array.isArray(raw.deliverables) ? raw.deliverables : [];
      const mergedFromIncoming = incomingDeliverables.length > 0 ? appendDeliverablesUnique(existingDeliverables, incomingDeliverables) : existingDeliverables;
      const existingUrls = new Set(mergedFromIncoming.map((d) => d.url));
      const nextVersion = mergedFromIncoming.length + 1;
      const extraDeliverables = [];
      const finalFileMetaByUrl = raw.finalFileMetaByUrl && typeof raw.finalFileMetaByUrl === "object" ? raw.finalFileMetaByUrl : {};
      if (paymentCleared) {
        check.finalPrintReadyUrls.forEach((url, idx) => {
          if (existingUrls.has(url)) return;
          const meta = finalFileMetaByUrl[url];
          const fileName = meta?.name || inferDeliverableFileNameFromUrl(url, `print_ready_${idx + 1}`);
          extraDeliverables.push({
            id: `deliv_url_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
            name: fileName,
            url,
            storagePath: meta?.storagePath,
            version: nextVersion,
            fileType: meta?.fileType || inferDeliverableFileType(fileName || url),
            fileSize: meta?.fileSize || "External HTTPS URL",
            uploadedAt: now,
            uploadedBy: admin.email || "Admin",
            notes: "Final Print-Ready File"
          });
        });
      }
      const mergedDeliverables = extraDeliverables.length > 0 ? appendDeliverablesUnique(mergedFromIncoming, extraDeliverables) : mergedFromIncoming;
      const nextStatus = setReadyForReview ? "Delivered" : currentStatus;
      const downloadUnlocked = paymentCleared && (nextStatus === "Completed" || Boolean(existingData.acceptedAt));
      const resolutionNotes = typeof raw.resolutionNotes === "string" ? raw.resolutionNotes.trim().slice(0, 500) : void 0;
      const existingRevisions = Array.isArray(existingData.revisionHistory) ? existingData.revisionHistory : [];
      const nextRevisions = setReadyForReview && currentStatus === "In Revision" ? resolveOpenRevisions(
        existingRevisions,
        isBrief ? "Studio Admin" : admin.email || "Admin",
        resolutionNotes
      ) : existingRevisions;
      const orderNumber = String(existingData.orderNumber || existingData.briefNumber || orderId);
      const updatedHistory = appendActivityEvent(
        existingData.activityHistory,
        {
          action: setReadyForReview && currentStatus === "In Revision" ? "Revised Delivery Sent" : setReadyForReview ? "Order Marked Delivered" : "Deliverables & Proof Updated",
          details: setReadyForReview ? `Watermarked proof preview and deliverables published for client review (${orderNumber}).` : `Deliverables & proof metadata saved for ${orderNumber}.`,
          actorRole: "admin",
          actorEmail: admin.email,
          timestamp: now
        }
      );
      const updatePayload = {
        deliverableSummaries: buildDeliverableSummaries(mergedDeliverables),
        deliverables: isBrief ? downloadUnlocked ? stripDeliverablesForClient(mergedDeliverables) : [] : mergedDeliverables,
        finalPrintReadyUrls: !isBrief || downloadUnlocked ? paymentCleared ? check.finalPrintReadyUrls : [] : [],
        downloadUnlocked,
        revisionHistory: nextRevisions,
        status: nextStatus,
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: "admin_panel"
      };
      if (check.watermarkedProofUrl) {
        updatePayload.watermarkedProofUrl = check.watermarkedProofUrl;
      }
      if (!isBrief && typeof raw.watermarkedProofStoragePath === "string" && raw.watermarkedProofStoragePath.trim()) {
        updatePayload.watermarkedProofStoragePath = raw.watermarkedProofStoragePath.trim();
      }
      if (check.proofUrl !== void 0) {
        updatePayload.proofUrl = check.proofUrl;
      }
      if (check.finalFilesUrl !== void 0 && paymentCleared) {
        if (!isBrief || downloadUnlocked) {
          updatePayload.finalFilesUrl = check.finalFilesUrl;
        }
      }
      if (setReadyForReview) {
        updatePayload.proofReadyAt = now;
        updatePayload.clientNotification = {
          type: "order_delivered",
          title: `Proof ready for review: ${orderNumber}`,
          message: "Your watermarked delivery preview is ready. Review and accept delivery or request a revision.",
          createdAt: now
        };
      }
      await found.ref.update(updatePayload);
      if (isBrief) {
        const privateDeliverFields = {
          deliverables: mergedDeliverables,
          finalPrintReadyUrls: paymentCleared ? check.finalPrintReadyUrls : [],
          status: nextStatus
        };
        if (typeof raw.watermarkedProofStoragePath === "string" && raw.watermarkedProofStoragePath.trim()) {
          privateDeliverFields.watermarkedProofStoragePath = raw.watermarkedProofStoragePath.trim();
        }
        if (check.finalFilesUrl !== void 0 && paymentCleared) {
          privateDeliverFields.finalFilesUrl = check.finalFilesUrl;
        }
        await mirrorPrivateAdminOrderFields(adminDb, orderId, existingData, privateDeliverFields, now);
      }
      res.status(200).json({
        success: true,
        orderId,
        status: nextStatus,
        proofReadyAt: setReadyForReview ? now : existingData.proofReadyAt
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: "SERVER_IAM_NOT_CONFIGURED",
          error: "Server runtime lacks Cloud Datastore IAM permissions for delivery updates."
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : "Failed to update deliverables."
      });
    }
  });
  app.post(["/api/orders/:orderId/status", "/api/briefs/:orderId/status"], async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;
    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: "Invalid orderId." });
      return;
    }
    const raw = req.body && typeof req.body === "object" ? req.body : {};
    if (typeof raw.status !== "string" || !raw.status.trim()) {
      res.status(400).json({ success: false, error: "Target status is required." });
      return;
    }
    const targetStatus = normalizeOrderStatus(raw.status);
    const adminDb = deps.adminDb || getDefaultAdminDb();
    try {
      const found = await loadOrderDocument(adminDb, orderId);
      if (!found) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }
      const existingData = found.data;
      const isBrief = found.collectionName === "briefs";
      const currentStatus = normalizeOrderStatus(existingData.status);
      const currentPaymentStatus = typeof existingData.paymentStatus === "string" ? existingData.paymentStatus : "Unquoted";
      const check = validateStatusTransition(currentStatus, targetStatus, currentPaymentStatus);
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const note = typeof raw.note === "string" ? raw.note.trim().slice(0, 2e3) : void 0;
      const updatedHistory = appendActivityEvent(
        existingData.activityHistory,
        {
          action: `Status Changed to ${targetStatus}`,
          details: isBrief ? `Order moved from ${currentStatus} to ${targetStatus}.` : `Order moved from ${currentStatus} to ${targetStatus}.${note ? ` Note: ${note}` : ""}`,
          actorRole: "admin",
          actorEmail: admin.email,
          timestamp: now
        }
      );
      const updatePayload = {
        status: targetStatus,
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: "admin_panel"
      };
      if (!isBrief && note !== void 0) {
        updatePayload.internalAdminNotes = note;
      }
      await found.ref.update(updatePayload);
      if (isBrief && note !== void 0) {
        await mirrorPrivateAdminOrderFields(
          adminDb,
          orderId,
          existingData,
          { internalAdminNotes: note, status: targetStatus },
          now
        );
      }
      res.status(200).json({
        success: true,
        orderId,
        status: targetStatus,
        updatedAt: now
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: "SERVER_IAM_NOT_CONFIGURED",
          error: "Server runtime lacks Cloud Datastore IAM permissions for status transition."
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : "Failed to update order status."
      });
    }
  });
  app.post(["/api/orders/:orderId/accept", "/api/briefs/:orderId/accept"], async (req, res) => {
    const claims = await verifyBearerTokenClaims(req, res, deps);
    if (!claims) return;
    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: "Invalid orderId." });
      return;
    }
    const adminDb = deps.adminDb || getDefaultAdminDb();
    try {
      const callerIsAdmin = await isAuthorizedAdmin(claims, deps);
      const found = await loadOrderDocument(adminDb, orderId);
      if (!found) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }
      const existingData = found.data;
      if (!callerIsAdmin && !isCallerOrderOwner(claims, existingData)) {
        res.status(403).json({
          success: false,
          error: "Forbidden: you do not have access to accept this order."
        });
        return;
      }
      const currentStatus = normalizeOrderStatus(existingData.status);
      const hasAcceptedAt = typeof existingData.acceptedAt === "string" ? existingData.acceptedAt.trim() !== "" : Boolean(existingData.acceptedAt);
      if (currentStatus === "Completed" || hasAcceptedAt) {
        res.status(409).json({
          success: false,
          error: "This order has already been accepted and completed."
        });
        return;
      }
      const currentPaymentStatus = typeof existingData.paymentStatus === "string" ? existingData.paymentStatus : "Unquoted";
      if (!isPaymentCleared(currentPaymentStatus)) {
        res.status(403).json({
          success: false,
          error: "Payment must be Paid or Waived before accepting final delivery."
        });
        return;
      }
      if (currentStatus !== "Delivered" && currentStatus !== "In Revision") {
        res.status(400).json({
          success: false,
          error: "Order must be Delivered before accepting final deliverables."
        });
        return;
      }
      const raw = req.body && typeof req.body === "object" ? req.body : {};
      const cleanFeedback = typeof raw.feedback === "string" ? raw.feedback.trim().slice(0, 1e3) : "";
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const isBrief = found.collectionName === "briefs";
      const orderNumber = String(existingData.orderNumber || existingData.briefNumber || orderId);
      const clientName = String(existingData.clientName || existingData.name || "Client");
      const designName = String(existingData.designName || existingData.artworkTitle || "Artwork");
      const updatedHistory = appendActivityEvent(
        existingData.activityHistory,
        {
          eventKey: `delivery_accepted_${orderId}_${now}`,
          action: "Delivery Accepted by Client",
          details: cleanFeedback ? `Client accepted final artwork deliverables: "${cleanFeedback}". Final unwatermarked downloads unlocked.` : "Client accepted final artwork deliverables. Final unwatermarked downloads unlocked.",
          actorRole: "client",
          actorEmail: claims.email,
          timestamp: now
        }
      );
      const updatePayload = {
        status: "Completed",
        acceptedAt: now,
        downloadUnlocked: true,
        activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
        updatedAt: now,
        lastSyncedBy: callerIsAdmin ? "admin_panel" : "client_action"
      };
      if (cleanFeedback) {
        updatePayload.clientAcceptanceNotes = cleanFeedback;
      }
      if (isBrief) {
        const privateSnap = await adminDb.collection("orders").doc(orderId).get();
        const privateData = privateSnap.exists ? privateSnap.data?.() || {} : null;
        const privateDeliverables = privateData && Array.isArray(privateData.deliverables) ? privateData.deliverables : Array.isArray(existingData.deliverables) ? existingData.deliverables : [];
        if (privateDeliverables.length > 0) {
          updatePayload.deliverableSummaries = buildDeliverableSummaries(privateDeliverables);
          updatePayload.deliverables = stripDeliverablesForClient(privateDeliverables);
        }
        const unlockedUrls = privateData && Array.isArray(privateData.finalPrintReadyUrls) ? privateData.finalPrintReadyUrls : Array.isArray(existingData.finalPrintReadyUrls) ? existingData.finalPrintReadyUrls : void 0;
        if (unlockedUrls) {
          updatePayload.finalPrintReadyUrls = unlockedUrls;
        }
        const unlockedFinalUrl = privateData && typeof privateData.finalFilesUrl === "string" && privateData.finalFilesUrl ? privateData.finalFilesUrl : typeof existingData.finalFilesUrl === "string" && existingData.finalFilesUrl ? existingData.finalFilesUrl : void 0;
        if (unlockedFinalUrl) {
          updatePayload.finalFilesUrl = unlockedFinalUrl;
        }
      }
      await found.ref.update(updatePayload);
      if (isBrief) {
        await mirrorPrivateAdminOrderFields(
          adminDb,
          orderId,
          existingData,
          {
            status: "Completed",
            acceptedAt: now,
            ...cleanFeedback ? { clientAcceptanceNotes: cleanFeedback } : {}
          },
          now
        );
      }
      await writeServerAdminNotification(adminDb, {
        docId: `order_completed_${orderId}_accepted`,
        type: "order_completed",
        title: `Delivery Accepted: ${orderNumber}`,
        message: `${clientName} accepted final deliverables for "${designName}". Order completed & print-ready downloads unlocked!`,
        orderId,
        orderNumber
      });
      res.status(200).json({
        success: true,
        orderId,
        status: "Completed",
        acceptedAt: now,
        downloadUnlocked: true
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: "SERVER_IAM_NOT_CONFIGURED",
          error: "Server runtime lacks Cloud Datastore IAM permissions for delivery acceptance."
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : "Failed to accept delivery."
      });
    }
  });
  app.post(
    ["/api/orders/:orderId/request-revision", "/api/briefs/:orderId/request-revision"],
    async (req, res) => {
      const claims = await verifyBearerTokenClaims(req, res, deps);
      if (!claims) return;
      const { orderId } = req.params;
      if (!isValidOrderIdParam(orderId)) {
        res.status(400).json({ success: false, error: "Invalid orderId." });
        return;
      }
      const adminDb = deps.adminDb || getDefaultAdminDb();
      try {
        const callerIsAdmin = await isAuthorizedAdmin(claims, deps);
        const found = await loadOrderDocument(adminDb, orderId);
        if (!found) {
          res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
          return;
        }
        const existingData = found.data;
        if (!callerIsAdmin && !isCallerOrderOwner(claims, existingData)) {
          res.status(403).json({
            success: false,
            error: "Forbidden: you do not have access to request a revision on this order."
          });
          return;
        }
        const raw = req.body && typeof req.body === "object" ? req.body : {};
        const currentStatus = normalizeOrderStatus(existingData.status);
        const existingRevisions = Array.isArray(existingData.revisionHistory) ? existingData.revisionHistory : [];
        const numberOfRevisions = typeof existingData.numberOfRevisions === "number" ? existingData.numberOfRevisions : void 0;
        const check = validateRevisionRequestInput({
          feedback: typeof raw.feedback === "string" ? raw.feedback : "",
          numberOfRevisions,
          revisionHistory: existingRevisions,
          orderStatus: currentStatus
        });
        if (check.valid === false) {
          res.status(400).json({ success: false, error: check.error });
          return;
        }
        const now = (/* @__PURE__ */ new Date()).toISOString();
        const isBrief = found.collectionName === "briefs";
        const roundNumber = existingRevisions.length + 1;
        const orderNumber = String(existingData.orderNumber || existingData.briefNumber || orderId);
        const clientName = String(existingData.clientName || existingData.name || "Client");
        const newEntry = {
          id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          round: roundNumber,
          feedback: check.feedback,
          requestedAt: now,
          requestedBy: claims.email || "Client",
          status: "open"
        };
        const nextRevisionHistory = [...existingRevisions, newEntry];
        const updatedHistory = appendActivityEvent(
          existingData.activityHistory,
          {
            eventKey: `revision_requested_${orderId}_r${roundNumber}`,
            action: `Revision Round #${roundNumber} Requested`,
            details: `Client requested artwork changes: "${check.feedback.slice(0, 200)}"`,
            actorRole: "client",
            actorEmail: claims.email,
            timestamp: now
          }
        );
        const updatePayload = {
          status: "In Revision",
          revisionNotes: check.feedback,
          revisionRequestedAt: now,
          revisionHistory: nextRevisionHistory,
          downloadUnlocked: false,
          ...isBrief ? { deliverables: [], finalPrintReadyUrls: [] } : {},
          activityHistory: isBrief ? sanitizeActivityHistoryForClient(updatedHistory) : updatedHistory,
          updatedAt: now,
          lastSyncedBy: callerIsAdmin ? "admin_panel" : "client_action"
        };
        await found.ref.update(updatePayload);
        await writeServerAdminNotification(adminDb, {
          docId: `revision_requested_${orderId}_r${roundNumber}`,
          type: "revision_requested",
          title: `Revision Requested: ${orderNumber}`,
          message: `${clientName} requested round #${roundNumber}: "${check.feedback.slice(0, 80)}"`,
          orderId,
          orderNumber
        });
        res.status(200).json({
          success: true,
          orderId,
          status: "In Revision",
          round: roundNumber,
          revisionRequestedAt: now
        });
      } catch (err) {
        if (isIamOrCredentialsError(err)) {
          res.status(503).json({
            success: false,
            code: "SERVER_IAM_NOT_CONFIGURED",
            error: "Server runtime lacks Cloud Datastore IAM permissions for revision request."
          });
          return;
        }
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : "Failed to request revision."
        });
      }
    }
  );
  app.get(
    [
      "/api/orders/:orderId/deliverables/:deliverableId/download",
      "/api/briefs/:orderId/deliverables/:deliverableId/download"
    ],
    async (req, res) => {
      const claims = await verifyBearerTokenClaims(req, res, deps);
      if (!claims) return;
      const { orderId, deliverableId } = req.params;
      if (!isValidOrderIdParam(orderId) || !isValidOrderIdParam(deliverableId)) {
        res.status(400).json({ success: false, error: "Invalid orderId or deliverableId." });
        return;
      }
      const adminDb = deps.adminDb || getDefaultAdminDb();
      try {
        const callerIsAdmin = await isAuthorizedAdmin(claims, deps);
        const found = await loadOrderDocument(adminDb, orderId);
        if (!found) {
          res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
          return;
        }
        const orderData = found.data;
        const clientEmail = typeof orderData.clientEmail === "string" ? orderData.clientEmail.trim().toLowerCase() : typeof orderData.email === "string" ? orderData.email.trim().toLowerCase() : "";
        const clientUid = typeof orderData.clientUid === "string" ? orderData.clientUid.trim() : "";
        const callerIsOwner = Boolean(claims.email && clientEmail && claims.email === clientEmail) || Boolean(claims.uid && clientUid && claims.uid === clientUid);
        if (!callerIsAdmin && !callerIsOwner) {
          res.status(403).json({
            success: false,
            error: "Forbidden: you do not have access to this order."
          });
          return;
        }
        const paymentCleared = isPaymentCleared(
          typeof orderData.paymentStatus === "string" ? orderData.paymentStatus : ""
        );
        const orderStatus = normalizeOrderStatus(orderData.status);
        const hasAcceptedAt = typeof orderData.acceptedAt === "string" ? orderData.acceptedAt.trim() !== "" : Boolean(orderData.acceptedAt);
        const unlocked = paymentCleared && (orderStatus === "Completed" || hasAcceptedAt);
        if (!unlocked) {
          res.status(403).json({
            success: false,
            code: "DOWNLOAD_LOCKED",
            error: "Final unwatermarked deliverable downloads remain locked until payment is verified AND the client accepts final delivery."
          });
          return;
        }
        const deliverables = Array.isArray(orderData.deliverables) ? orderData.deliverables : [];
        let target = deliverables.find((item) => item && item.id === deliverableId);
        if ((!target || !target.storagePath) && found.collectionName === "briefs") {
          const privateSnap = await adminDb.collection("orders").doc(orderId).get();
          if (privateSnap.exists) {
            const privateData = privateSnap.data?.() || {};
            const privateDeliverables = Array.isArray(privateData.deliverables) ? privateData.deliverables : [];
            const privateTarget = privateDeliverables.find(
              (item) => item && item.id === deliverableId
            );
            if (privateTarget) {
              target = privateTarget;
            }
          }
        }
        if (!target) {
          res.status(404).json({ success: false, error: `Deliverable ${deliverableId} not found.` });
          return;
        }
        const storagePath = typeof target.storagePath === "string" ? target.storagePath.trim() : "";
        const fallbackUrl = typeof target.url === "string" ? target.url.trim() : "";
        const fileName = typeof target.name === "string" ? target.name : "deliverable";
        const belongsToOrderStorage = storagePath.startsWith(`orders/${orderId}/`) || storagePath.startsWith(`briefs/${orderId}/`);
        if (isValidOrderStoragePath(storagePath) && belongsToOrderStorage) {
          try {
            const signFn = deps.getSignedDownloadUrl || resolveDefaultSignedDownloadUrl;
            const signedUrl = await signFn(storagePath);
            res.status(200).json({
              success: true,
              orderId,
              deliverableId,
              fileName,
              downloadUrl: signedUrl,
              accessMethod: "signed_url",
              expiresInSeconds: 300
            });
            return;
          } catch (signErr) {
            if (!isSafeExternalUrl(fallbackUrl)) {
              if (isIamOrCredentialsError(signErr)) {
                res.status(503).json({
                  success: false,
                  code: "SERVER_IAM_NOT_CONFIGURED",
                  error: "Server runtime requires roles/iam.serviceAccountTokenCreator to mint signed Storage download URLs."
                });
                return;
              }
              throw signErr;
            }
          }
        }
        if (!isSafeExternalUrl(fallbackUrl)) {
          res.status(404).json({ success: false, error: "No valid download location available." });
          return;
        }
        res.status(200).json({
          success: true,
          orderId,
          deliverableId,
          fileName,
          downloadUrl: fallbackUrl,
          accessMethod: "direct_https"
        });
      } catch (err) {
        if (isIamOrCredentialsError(err)) {
          res.status(503).json({
            success: false,
            code: "SERVER_IAM_NOT_CONFIGURED",
            error: "Server runtime lacks Cloud Datastore IAM permissions for deliverable verification."
          });
          return;
        }
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : "Failed to authorize deliverable download."
        });
      }
    }
  );
  app.post("/api/briefs/send-invitation", async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;
    const validation = validateInvitationPayload(req.body);
    if (validation.valid === false) {
      res.status(400).json({
        success: false,
        error: validation.error
      });
      return;
    }
    try {
      const dispatch = await dispatchRealEmail(validation.data);
      if (dispatch.sent === false) {
        res.status(dispatch.statusCode).json({
          success: false,
          error: dispatch.error
        });
        return;
      }
      res.status(200).json({
        success: true,
        provider: dispatch.provider,
        message: `Brief invitation successfully sent to ${validation.data.clientEmail}`,
        sentAt: (/* @__PURE__ */ new Date()).toISOString()
      });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : "Unexpected email dispatch error."
      });
    }
  });
  app.post("/api/orders/notify-status", async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;
    const raw = req.body && typeof req.body === "object" ? req.body : {};
    const orderId = typeof raw.orderId === "string" ? raw.orderId.trim().slice(0, 128) : "";
    const stage = resolveEmailNotificationStage(raw.status);
    if (!orderId || !stage) {
      res.status(400).json({
        success: false,
        error: "Valid orderId and target status (Ready for Review or Complete) are required."
      });
      return;
    }
    const built = buildStatusNotificationEmail({
      orderId,
      orderData: {
        orderNumber: raw.orderNumber,
        clientEmail: raw.clientEmail,
        clientName: raw.clientName,
        designName: raw.designName,
        paymentStatus: "Paid",
        deliverables: Array.from({
          length: typeof raw.deliverableCount === "number" && Number.isFinite(raw.deliverableCount) ? Math.max(0, Math.min(50, Math.floor(raw.deliverableCount))) : 0
        })
      },
      stage,
      portalUrl: typeof raw.portalUrl === "string" && raw.portalUrl.trim() || process.env.CLIENT_PORTAL_URL || DEFAULT_PORTAL_URL,
      fromEmail: process.env.EMAIL_FROM
    });
    if (!built) {
      res.status(400).json({
        success: false,
        error: "Valid clientEmail is required to send status notification."
      });
      return;
    }
    const emailJsServiceId = process.env.EMAILJS_SERVICE_ID?.trim() || "";
    const emailJsTemplateId = process.env.EMAILJS_TEMPLATE_ID?.trim() || "";
    const emailJsPublicKey = process.env.EMAILJS_PUBLIC_KEY?.trim() || "";
    const emailJsPrivateKey = process.env.EMAILJS_PRIVATE_KEY?.trim() || "";
    try {
      if (emailJsServiceId && emailJsTemplateId && emailJsPublicKey) {
        const result = await sendEmailViaEmailJS({
          serviceId: emailJsServiceId,
          templateId: emailJsTemplateId,
          publicKey: emailJsPublicKey,
          privateKey: emailJsPrivateKey || void 0,
          templateParams: built.templateParams
        });
        if (!result.ok) {
          res.status(502).json({
            success: false,
            error: result.error
          });
          return;
        }
        res.status(200).json({
          success: true,
          provider: "emailjs",
          stage,
          sentAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        return;
      }
      const sendgridKey = process.env.SENDGRID_API_KEY?.trim() || "";
      if (sendgridKey) {
        const result = await sendEmailViaSendGrid({
          apiKey: sendgridKey,
          email: built
        });
        if (!result.ok) {
          res.status(502).json({
            success: false,
            error: result.error
          });
          return;
        }
        res.status(200).json({
          success: true,
          provider: "sendgrid",
          stage,
          sentAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        return;
      }
      res.status(503).json({
        success: false,
        error: "EmailJS / SendGrid server credentials are not configured. Set EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, EMAILJS_PUBLIC_KEY (or VITE_EMAILJS_*) to enable automatic status emails."
      });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : "Unexpected status email dispatch error."
      });
    }
  });
  app.use("/api", (req, res) => {
    res.status(404).json({
      success: false,
      error: `API endpoint not found: ${req.method} ${req.originalUrl}`
    });
  });
  app.use((err, req, res, next) => {
    if (res.headersSent) {
      return next(err);
    }
    if (req.originalUrl.startsWith("/api")) {
      const status = typeof err?.status === "number" ? err.status : 500;
      res.status(status).json({
        success: false,
        error: err instanceof Error ? err.message : "Unexpected API error."
      });
      return;
    }
    return next(err);
  });
  return app;
}
async function startServer() {
  const app = createApiApp();
  const isProduction = process.env.NODE_ENV === "production";
  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.resolve(distPath, "index.html"));
    });
  }
  const port = 3e3;
  app.listen(port, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${port}`);
  });
}
var isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint && process.env.VITEST !== "true") {
  startServer();
}
export {
  ADMIN_DATABASE_ID,
  PRIMARY_ADMIN_EMAIL,
  SHARED_DATABASE_ID,
  checkFirestoreAdminRecord,
  createApiApp,
  resolveAllowedAdminEmails,
  startServer,
  validateInvitationPayload
};
