// server.ts
import express from "express";
import path from "path";
import { pathToFileURL } from "url";
import { createClient as createClient2 } from "@supabase/supabase-js";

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
function isValidOrderStoragePath(storagePath) {
  if (!storagePath || typeof storagePath !== "string") return false;
  const trimmed = storagePath.trim();
  if (!trimmed || trimmed.includes("..")) return false;
  return /^(briefs|orders)\/[a-zA-Z0-9_-]{1,128}\/(deliverables|proofs|references|attachments)\/[a-zA-Z0-9._-]{1,256}$/.test(
    trimmed
  ) || /^[0-9a-fA-F-]{36}\/(deliverables|proofs|references|attachments)\/[a-zA-Z0-9._-]{1,256}$/.test(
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

// src/lib/syncMappers.ts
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

// src/lib/statusEmailNotifier.ts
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

// src/lib/supabase.ts
import { createClient } from "@supabase/supabase-js";
var SUPABASE_PROJECT_URL = import.meta.env?.VITE_SUPABASE_URL || "https://gjafmjbsnkkoofxhybky.supabase.co";
var SUPABASE_ANON_KEY = import.meta.env?.VITE_SUPABASE_ANON_KEY || "sb_publishable_a-_vh2tKHtGhP6qY2Wh0BA_R7_KV297";
var sessionStorageAdapter = typeof window !== "undefined" && typeof window.sessionStorage !== "undefined" ? {
  getItem: (key) => window.sessionStorage.getItem(key),
  setItem: (key, value) => window.sessionStorage.setItem(key, value),
  removeItem: (key) => window.sessionStorage.removeItem(key)
} : void 0;
var supabase = SUPABASE_PROJECT_URL && SUPABASE_ANON_KEY ? createClient(SUPABASE_PROJECT_URL, SUPABASE_ANON_KEY, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
    ...sessionStorageAdapter ? { storage: sessionStorageAdapter } : {}
  }
}) : null;

// src/lib/supabaseStorage.ts
var STORAGE_BUCKET_DELIVERABLES = "deliverables";
var MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
var DEFAULT_LONG_SIGNED_URL_SECONDS = 60 * 60 * 24 * 7;

// server.ts
var PRIMARY_ADMIN_EMAIL = "txrespect6@gmail.com";
var SUPABASE_PROJECT_ID = "gjafmjbsnkkoofxhybky";
var DEFAULT_SUPABASE_URL = "https://gjafmjbsnkkoofxhybky.supabase.co";
var DEFAULT_SUPABASE_ANON_KEY = "sb_publishable_a-_vh2tKHtGhP6qY2Wh0BA_R7_KV297";
function getSupabaseServerConfig() {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY).trim();
  return { url, serviceRoleKey, anonKey };
}
function createServerSupabaseClient(bearerToken) {
  const { url, serviceRoleKey, anonKey } = getSupabaseServerConfig();
  const key = serviceRoleKey || anonKey;
  if (!url || !key) {
    throw Object.assign(new Error("Supabase server credentials are not configured."), {
      code: "SERVER_IAM_NOT_CONFIGURED"
    });
  }
  return createClient2(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    },
    ...bearerToken && !serviceRoleKey ? {
      global: {
        headers: {
          Authorization: `Bearer ${bearerToken}`
        }
      }
    } : {}
  });
}
function mapBriefRowToServerRecord(row) {
  const briefData = row.brief_data && typeof row.brief_data === "object" && !Array.isArray(row.brief_data) ? { ...row.brief_data } : {};
  const designName = typeof briefData.designName === "string" && briefData.designName.trim() || typeof briefData.artworkTitle === "string" && briefData.artworkTitle.trim() || typeof briefData.title === "string" && briefData.title.trim() || "Artwork Brief";
  return {
    id: String(row.id || ""),
    orderNumber: typeof row.order_number === "string" && row.order_number.trim() || typeof briefData.orderNumber === "string" && briefData.orderNumber.trim() || String(row.id || ""),
    clientId: typeof row.client_id === "string" ? row.client_id : "",
    clientName: typeof row.client_name === "string" && row.client_name.trim() ? row.client_name : "Client",
    clientEmail: typeof row.client_email === "string" ? row.client_email.trim().toLowerCase() : "",
    designName,
    status: normalizeOrderStatus(row.status ?? briefData.status),
    paymentStatus: typeof row.payment_status === "string" && row.payment_status ? row.payment_status : typeof briefData.paymentStatus === "string" && briefData.paymentStatus ? briefData.paymentStatus : "Unquoted",
    quoteAmount: Number(row.quote_amount ?? briefData.quoteAmount ?? 0),
    currency: normalizeCurrency(row.currency ?? briefData.currency),
    deliveryTime: typeof row.delivery_time === "string" && row.delivery_time || (typeof briefData.turnaroundUrgency === "string" ? briefData.turnaroundUrgency : ""),
    numberOfRevisions: typeof row.number_of_revisions === "number" ? row.number_of_revisions : typeof briefData.numberOfRevisions === "number" ? briefData.numberOfRevisions : null,
    paymentLink: typeof row.payment_link === "string" && row.payment_link || (typeof briefData.paymentLink === "string" ? briefData.paymentLink : ""),
    paymentInstructions: typeof row.payment_instructions === "string" && row.payment_instructions || (typeof briefData.paymentInstructions === "string" ? briefData.paymentInstructions : ""),
    acceptedAt: typeof row.accepted_at === "string" && row.accepted_at.trim() ? row.accepted_at : typeof briefData.acceptedAt === "string" && briefData.acceptedAt.trim() ? briefData.acceptedAt : null,
    revisionNote: typeof row.revision_note === "string" && row.revision_note || (typeof briefData.revisionNotes === "string" ? briefData.revisionNotes : ""),
    revisionsUsed: typeof row.revisions_used === "number" ? row.revisions_used : 0,
    adminNotes: typeof row.admin_notes === "string" ? row.admin_notes : "",
    paymentVerifiedAt: typeof row.payment_verified_at === "string" ? row.payment_verified_at : null,
    paymentVerifiedBy: typeof row.payment_verified_by === "string" ? row.payment_verified_by : null,
    briefData
  };
}
function createDefaultSupabaseDataAdapter(bearerToken) {
  const client = createServerSupabaseClient(bearerToken);
  return {
    async isAdminUser(uid, email) {
      if (!uid || !email) return false;
      try {
        const [{ data: profile }, { data: adminRecord }] = await Promise.all([
          client.from("profiles").select("role").eq("id", uid).maybeSingle(),
          client.from("admins").select("is_active, role").eq("user_id", uid).maybeSingle()
        ]);
        if (profile && String(profile.role || "").trim().toLowerCase() === "admin") {
          if (!adminRecord || adminRecord.is_active !== false) {
            return true;
          }
        }
        return false;
      } catch {
        return false;
      }
    },
    async getBriefById(orderId) {
      const { data, error } = await client.from("briefs").select("*").eq("id", orderId).maybeSingle();
      if (error) {
        throw error;
      }
      if (!data) return null;
      return mapBriefRowToServerRecord(data);
    },
    async updateBrief(orderId, patch) {
      const { data: existingRow, error: fetchError } = await client.from("briefs").select("brief_data").eq("id", orderId).single();
      if (fetchError) {
        throw fetchError;
      }
      const nextBriefData = existingRow?.brief_data && typeof existingRow.brief_data === "object" && !Array.isArray(existingRow.brief_data) ? { ...existingRow.brief_data } : {};
      if (patch.briefDataPatch) {
        Object.assign(nextBriefData, patch.briefDataPatch);
      }
      if (patch.briefDataDeleteKeys) {
        for (const key of patch.briefDataDeleteKeys) {
          delete nextBriefData[key];
        }
      }
      const { error: updateError } = await client.from("briefs").update({
        ...patch.columns || {},
        brief_data: nextBriefData,
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      }).eq("id", orderId);
      if (updateError) {
        throw updateError;
      }
    },
    async createNotification(input) {
      let recipientId = input.recipientId || "";
      if (!recipientId) {
        const { data: adminProfile } = await client.from("profiles").select("id").eq("role", "admin").limit(1).maybeSingle();
        recipientId = adminProfile?.id || "";
      }
      if (!recipientId) return;
      const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      await client.from("notifications").insert({
        recipient_id: recipientId,
        brief_id: input.briefId && UUID_REGEX.test(input.briefId) ? input.briefId : null,
        type: input.type,
        title: input.title.slice(0, 128),
        body: input.body.slice(0, 500),
        read_at: null
      });
    },
    async getSignedDownloadUrl(storagePath, bucket = STORAGE_BUCKET_DELIVERABLES) {
      const { data, error } = await client.storage.from(bucket).createSignedUrl(storagePath, 300);
      if (error || !data?.signedUrl) {
        throw error || new Error("Could not mint signed download URL.");
      }
      return data.signedUrl;
    }
  };
}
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
function isIamOrCredentialsError(err) {
  const code = err?.code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === "SERVER_IAM_NOT_CONFIGURED" || code === "42501" || code === "PGRST301" || msg.includes("permission denied") || msg.includes("row-level security") || msg.includes("not configured") || msg.includes("JWT");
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
async function defaultVerifySupabaseAccessToken(token) {
  const client = createServerSupabaseClient(token);
  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user) {
    throw new Error(error?.message || "Invalid or expired Supabase access token.");
  }
  return {
    uid: data.user.id,
    email: data.user.email || void 0,
    email_verified: Boolean(data.user.email_confirmed_at || data.user.confirmed_at || data.user.email)
  };
}
async function verifyBearerTokenClaims(req, res, deps = {}) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) {
    res.status(401).json({
      success: false,
      error: "Missing Bearer Supabase access token."
    });
    return null;
  }
  let decoded;
  try {
    const verifyFn = deps.verifyAccessToken || defaultVerifySupabaseAccessToken;
    decoded = await verifyFn(token);
  } catch {
    res.status(401).json({
      success: false,
      error: "Invalid or expired Supabase access token."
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
  return {
    claims: { ...decoded, email },
    bearerToken: token
  };
}
async function isAuthorizedAdmin(claims, adapter, deps = {}) {
  const email = (claims.email || "").trim().toLowerCase();
  if (!email) return false;
  const allowedEmails = resolveAllowedAdminEmails(deps.allowedAdminEmails);
  if (allowedEmails.has(email)) return true;
  if (deps.isSupabaseAdmin) {
    return deps.isSupabaseAdmin(claims.uid, email);
  }
  return adapter.isAdminUser(claims.uid, email);
}
async function verifyBearerAdminToken(req, res, deps = {}) {
  const verified = await verifyBearerTokenClaims(req, res, deps);
  if (!verified) return null;
  const adapter = deps.dataAdapter || createDefaultSupabaseDataAdapter(verified.bearerToken);
  const authorized = await isAuthorizedAdmin(verified.claims, adapter, deps);
  if (!authorized) {
    res.status(403).json({
      success: false,
      error: "Forbidden: authorized studio admin access required."
    });
    return null;
  }
  return { claims: verified.claims, adapter };
}
function isValidOrderIdParam(orderId) {
  return /^[a-zA-Z0-9_\-]{1,128}$/.test(orderId);
}
function isCallerOrderOwner(claims, brief) {
  const briefEmail = brief.clientEmail.trim().toLowerCase();
  const briefUid = brief.clientId.trim();
  return Boolean(claims.email && briefEmail && claims.email === briefEmail) || Boolean(claims.uid && briefUid && claims.uid === briefUid);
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
    "<p>Press Ready Art Studio</p>"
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
    error: "Email provider is not configured. Missing SENDGRID_API_KEY (or MAILGUN_API_KEY + MAILGUN_DOMAIN) in environment variables. Brief created successfully in Supabase, but automated email dispatch is disabled until a provider is configured."
  };
}
function createApiApp(deps = {}) {
  const app = express();
  app.use(express.json({ limit: "128kb" }));
  app.get("/api/sync/status", async (req, res) => {
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;
    res.status(200).json({
      success: true,
      architecture: "supabase_canonical",
      projectId: SUPABASE_PROJECT_ID,
      canonicalTable: "briefs",
      checkedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
  });
  app.post("/api/sync/trigger", async (req, res) => {
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;
    res.status(200).json({
      success: true,
      architecture: "supabase_canonical",
      projectId: SUPABASE_PROJECT_ID,
      canonicalTable: "briefs",
      message: "Supabase PostgreSQL canonical architecture active on project gjafmjbsnkkoofxhybky. Admin Panel connects directly to public.briefs and Supabase Storage."
    });
  });
  app.post(["/api/orders/:orderId/quote-update", "/api/briefs/:orderId/quote-update"], async (req, res) => {
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;
    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: "Invalid orderId." });
      return;
    }
    try {
      const brief = await adminCtx.adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }
      const raw = req.body && typeof req.body === "object" ? req.body : {};
      const amount = Number(raw.amount);
      const currency = normalizeCurrency(raw.currency);
      const paymentLink = typeof raw.paymentLink === "string" ? raw.paymentLink.trim() : "";
      const deliveryTime = typeof raw.deliveryTime === "string" ? raw.deliveryTime : void 0;
      const numberOfRevisions = raw.numberOfRevisions;
      const check = validatePaymentRequestInput({
        amount,
        currency,
        paymentLink,
        orderStatus: brief.status,
        deliveryTime,
        numberOfRevisions
      });
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }
      const dtCheck = deliveryTime !== void 0 ? validateDeliveryTime(deliveryTime, false) : { valid: true, value: brief.deliveryTime || "" };
      if (dtCheck.valid === false) {
        res.status(400).json({ success: false, error: dtCheck.error });
        return;
      }
      const revCheck = numberOfRevisions !== void 0 ? validateNumberOfRevisions(numberOfRevisions) : { valid: true, value: brief.numberOfRevisions };
      if (revCheck.valid === false) {
        res.status(400).json({ success: false, error: revCheck.error });
        return;
      }
      const deliveryChanged = deliveryTime !== void 0 && dtCheck.value !== (brief.deliveryTime || "");
      const revisionsChanged = numberOfRevisions !== void 0 && (revCheck.value ?? null) !== brief.numberOfRevisions;
      if (deliveryChanged || revisionsChanged) {
        const lockCheck = canEditDeliveryAndRevisions({
          status: brief.status,
          paymentStatus: brief.paymentStatus,
          deliveryRevisionsUnlocked: Boolean(brief.briefData.deliveryRevisionsUnlocked)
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
      const formattedAmount = formatCurrency(amount, currency);
      const cleanInstructions = typeof raw.paymentInstructions === "string" ? raw.paymentInstructions.trim().slice(0, 1e3) : "";
      const cleanBreakdown = typeof raw.quoteBreakdown === "string" ? raw.quoteBreakdown.trim().slice(0, 1e3) : "";
      const cleanReviewNotes = noteCheck.value;
      const summaryParts = [];
      if (dtCheck.value) summaryParts.push(`Delivery: ${dtCheck.value}`);
      if (revCheck.value !== null) summaryParts.push(`Revisions: ${revCheck.value}`);
      const updatedHistory = appendActivityEvent(
        brief.briefData.activityHistory,
        {
          eventKey: `payment_requested_${orderId}_${now}`,
          action: "Quote & Payment Pending Updated",
          details: `Updated fee to ${formattedAmount}${paymentLink ? " with verified HTTPS external payment link" : " (no external payment link)"}.${summaryParts.length ? ` (${summaryParts.join(" \xB7 ")})` : ""}${cleanReviewNotes ? ` Note: "${cleanReviewNotes}"` : ""}`,
          actorRole: "admin",
          actorEmail: adminCtx.claims.email,
          timestamp: now
        }
      );
      const normalizedQuote = Math.round(amount * 100) / 100;
      const columns = {
        quote_amount: normalizedQuote,
        currency,
        payment_link: paymentLink || null,
        payment_instructions: cleanInstructions || null,
        payment_status: "Pending Payment",
        status: "Payment Pending"
      };
      if (deliveryTime !== void 0) {
        columns.delivery_time = dtCheck.value || null;
      }
      if (numberOfRevisions !== void 0) {
        columns.number_of_revisions = revCheck.value;
      }
      const briefDataPatch = {
        quoteAmount: normalizedQuote,
        amount: normalizedQuote,
        currency,
        quoteBreakdown: cleanBreakdown,
        paymentLink,
        paymentUrl: paymentLink,
        paymentInstructions: cleanInstructions,
        paymentStatus: "Pending Payment",
        paymentRequestedAt: now,
        paymentRequestedBy: "Press Ready Studio",
        status: "Payment Pending",
        clientNotification: {
          type: "payment_pending",
          title: `Quote ready for ${brief.orderNumber}`,
          message: `Price set to ${formattedAmount}. Status moved to Payment Pending.`,
          createdAt: now
        },
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: "admin_panel"
      };
      const briefDataDeleteKeys = [];
      if (deliveryTime !== void 0) {
        briefDataPatch.turnaroundUrgency = dtCheck.value;
        briefDataPatch.deliveryTime = dtCheck.value;
      }
      if (numberOfRevisions !== void 0) {
        if (revCheck.value !== null) {
          briefDataPatch.numberOfRevisions = revCheck.value;
        } else {
          briefDataDeleteKeys.push("numberOfRevisions");
        }
      }
      if (cleanReviewNotes) {
        briefDataPatch.reviewNotes = cleanReviewNotes;
        briefDataPatch.clientReviewUpdate = cleanReviewNotes;
        briefDataPatch.reviewRecordedAt = now;
        briefDataPatch.reviewRecordedBy = "Press Ready Studio";
      }
      await adminCtx.adapter.updateBrief(orderId, {
        columns,
        briefDataPatch,
        briefDataDeleteKeys
      });
      await adminCtx.adapter.createNotification({
        recipientId: adminCtx.claims.uid,
        type: "status_change",
        title: `Order ${brief.orderNumber} moved to Payment Pending`,
        body: `Quote updated to ${formattedAmount}${paymentLink ? " with external payment link" : ""}.`,
        briefId: orderId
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
          error: "Server runtime lacks Supabase service permissions for quote update."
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
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;
    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: "Invalid orderId." });
      return;
    }
    try {
      const brief = await adminCtx.adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }
      const check = validatePaymentVerification({
        status: brief.status,
        paymentStatus: brief.paymentStatus,
        quoteAmount: brief.quoteAmount
      });
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }
      const raw = req.body && typeof req.body === "object" ? req.body : {};
      const cleanRef = typeof raw.paymentReference === "string" ? raw.paymentReference.trim().slice(0, 128) : "";
      const formattedAmount = formatCurrency(brief.quoteAmount, brief.currency);
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const updatedHistory = appendActivityEvent(
        brief.briefData.activityHistory,
        {
          eventKey: `payment_verified_${orderId}`,
          action: "Payment Manually Verified",
          details: `Studio Admin verified ${formattedAmount} received${cleanRef ? ` (Ref: ${cleanRef})` : ""}. Order moved to In Progress and Delivery & Revisions locked.`,
          actorRole: "admin",
          actorEmail: adminCtx.claims.email,
          timestamp: now
        }
      );
      await adminCtx.adapter.updateBrief(orderId, {
        columns: {
          payment_status: "Paid",
          payment_verified_at: now,
          payment_verified_by: adminCtx.claims.email || "Admin",
          status: "In Progress"
        },
        briefDataPatch: {
          paymentStatus: "Paid",
          paymentVerifiedAt: now,
          paymentReference: cleanRef,
          deliveryRevisionsUnlocked: false,
          status: "In Progress",
          clientNotification: {
            type: "payment_verified",
            title: `Payment verified for ${brief.orderNumber}`,
            message: `Payment of ${formattedAmount} confirmed. Artwork production is now In Progress.`,
            createdAt: now
          },
          activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
          updatedAt: now,
          lastSyncedBy: "admin_panel"
        }
      });
      await adminCtx.adapter.createNotification({
        recipientId: adminCtx.claims.uid,
        type: "payment_made",
        title: `Payment verified for ${brief.orderNumber}`,
        body: `Admin confirmed ${formattedAmount}. Production started (In Progress).`,
        briefId: orderId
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
          error: "Server runtime lacks Supabase service permissions for manual payment verification."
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
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;
    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: "Invalid orderId." });
      return;
    }
    try {
      const brief = await adminCtx.adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }
      const existingData = brief.briefData;
      const existingDeliverables = Array.isArray(existingData.deliverables) ? existingData.deliverables : [];
      const raw = req.body && typeof req.body === "object" ? req.body : {};
      const watermarkedProofUrl = typeof raw.watermarkedProofUrl === "string" ? raw.watermarkedProofUrl : typeof existingData.watermarkedProofUrl === "string" ? existingData.watermarkedProofUrl : "";
      const proofUrl = typeof raw.proofUrl === "string" ? raw.proofUrl : typeof existingData.proofUrl === "string" ? existingData.proofUrl : void 0;
      const finalFilesUrl = typeof raw.finalFilesUrl === "string" ? raw.finalFilesUrl : typeof existingData.finalFilesUrl === "string" ? existingData.finalFilesUrl : void 0;
      const finalPrintReadyUrls = Array.isArray(raw.finalPrintReadyUrls) ? raw.finalPrintReadyUrls : Array.isArray(existingData.finalPrintReadyUrls) ? existingData.finalPrintReadyUrls : [];
      const setReadyForReview = raw.setReadyForReview !== false;
      if (setReadyForReview && brief.status === "In Revision" && !Array.isArray(raw.deliverables) && !Array.isArray(raw.finalPrintReadyUrls) && !raw.watermarkedProofUrl && !raw.proofUrl) {
        const resubmitCheck = validateRevisionResubmit({
          status: brief.status,
          paymentStatus: brief.paymentStatus,
          deliverables: existingDeliverables
        });
        if (resubmitCheck.valid === false) {
          res.status(400).json({ success: false, error: resubmitCheck.error });
          return;
        }
      }
      const check = validateDeliverablesAndProofInput({
        order: {
          status: brief.status,
          paymentStatus: brief.paymentStatus,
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
      const paymentCleared = isPaymentCleared(brief.paymentStatus);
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
            uploadedBy: adminCtx.claims.email || "Admin",
            notes: "Final Print-Ready File"
          });
        });
      }
      const mergedDeliverables = extraDeliverables.length > 0 ? appendDeliverablesUnique(mergedFromIncoming, extraDeliverables) : mergedFromIncoming;
      const nextStatus = setReadyForReview ? "Delivered" : brief.status;
      const downloadUnlocked = paymentCleared && (nextStatus === "Completed" || Boolean(brief.acceptedAt));
      const resolutionNotes = typeof raw.resolutionNotes === "string" ? raw.resolutionNotes.trim().slice(0, 500) : void 0;
      const existingRevisions = Array.isArray(existingData.revisionHistory) ? existingData.revisionHistory : [];
      const nextRevisions = setReadyForReview && brief.status === "In Revision" ? resolveOpenRevisions(existingRevisions, "Studio Admin", resolutionNotes) : existingRevisions;
      const updatedHistory = appendActivityEvent(
        existingData.activityHistory,
        {
          action: setReadyForReview && brief.status === "In Revision" ? "Revised Delivery Sent" : setReadyForReview ? "Order Marked Delivered" : "Deliverables & Proof Updated",
          details: setReadyForReview ? `Watermarked proof preview and deliverables published for client review (${brief.orderNumber}).` : `Deliverables & proof metadata saved for ${brief.orderNumber}.`,
          actorRole: "admin",
          actorEmail: adminCtx.claims.email,
          timestamp: now
        }
      );
      const briefDataPatch = {
        deliverableSummaries: buildDeliverableSummaries(mergedDeliverables),
        deliverables: mergedDeliverables,
        finalPrintReadyUrls: paymentCleared ? check.finalPrintReadyUrls : [],
        downloadUnlocked,
        revisionHistory: nextRevisions,
        status: nextStatus,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: "admin_panel"
      };
      if (check.watermarkedProofUrl) {
        briefDataPatch.watermarkedProofUrl = check.watermarkedProofUrl;
      }
      if (typeof raw.watermarkedProofStoragePath === "string" && raw.watermarkedProofStoragePath.trim()) {
        briefDataPatch.watermarkedProofStoragePath = raw.watermarkedProofStoragePath.trim();
      }
      if (check.proofUrl !== void 0) {
        briefDataPatch.proofUrl = check.proofUrl;
      }
      if (check.finalFilesUrl !== void 0 && paymentCleared) {
        briefDataPatch.finalFilesUrl = check.finalFilesUrl;
      }
      if (setReadyForReview) {
        briefDataPatch.proofReadyAt = now;
        briefDataPatch.clientNotification = {
          type: "order_delivered",
          title: `Proof ready for review: ${brief.orderNumber}`,
          message: "Your watermarked delivery preview is ready. Review and accept delivery or request a revision.",
          createdAt: now
        };
      }
      await adminCtx.adapter.updateBrief(orderId, {
        columns: { status: nextStatus },
        briefDataPatch
      });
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
          error: "Server runtime lacks Supabase service permissions for delivery updates."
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
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;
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
    try {
      const brief = await adminCtx.adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }
      const check = validateStatusTransition(brief.status, targetStatus, brief.paymentStatus);
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const note = typeof raw.note === "string" ? raw.note.trim().slice(0, 2e3) : void 0;
      const updatedHistory = appendActivityEvent(
        brief.briefData.activityHistory,
        {
          action: `Status Changed to ${targetStatus}`,
          details: `Order moved from ${brief.status} to ${targetStatus}.`,
          actorRole: "admin",
          actorEmail: adminCtx.claims.email,
          timestamp: now
        }
      );
      await adminCtx.adapter.updateBrief(orderId, {
        columns: {
          status: targetStatus,
          ...note !== void 0 ? { admin_notes: note } : {}
        },
        briefDataPatch: {
          status: targetStatus,
          activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
          updatedAt: now,
          lastSyncedBy: "admin_panel"
        }
      });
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
          error: "Server runtime lacks Supabase service permissions for status transition."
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
    const verified = await verifyBearerTokenClaims(req, res, deps);
    if (!verified) return;
    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: "Invalid orderId." });
      return;
    }
    const adapter = deps.dataAdapter || createDefaultSupabaseDataAdapter(verified.bearerToken);
    try {
      const callerIsAdmin = await isAuthorizedAdmin(verified.claims, adapter, deps);
      const brief = await adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }
      if (!callerIsAdmin && !isCallerOrderOwner(verified.claims, brief)) {
        res.status(403).json({
          success: false,
          error: "Forbidden: you do not have access to accept this order."
        });
        return;
      }
      if (brief.status === "Completed" || Boolean(brief.acceptedAt)) {
        res.status(409).json({
          success: false,
          error: "This order has already been accepted and completed."
        });
        return;
      }
      if (!isPaymentCleared(brief.paymentStatus)) {
        res.status(403).json({
          success: false,
          error: "Payment must be Paid or Waived before accepting final delivery."
        });
        return;
      }
      if (brief.status !== "Delivered" && brief.status !== "In Revision") {
        res.status(400).json({
          success: false,
          error: "Order must be Delivered before accepting final deliverables."
        });
        return;
      }
      const raw = req.body && typeof req.body === "object" ? req.body : {};
      const cleanFeedback = typeof raw.feedback === "string" ? raw.feedback.trim().slice(0, 1e3) : "";
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const updatedHistory = appendActivityEvent(
        brief.briefData.activityHistory,
        {
          eventKey: `delivery_accepted_${orderId}_${now}`,
          action: "Delivery Accepted by Client",
          details: cleanFeedback ? `Client accepted final artwork deliverables: "${cleanFeedback}". Final unwatermarked downloads unlocked.` : "Client accepted final artwork deliverables. Final unwatermarked downloads unlocked.",
          actorRole: "client",
          actorEmail: verified.claims.email,
          timestamp: now
        }
      );
      const briefDataPatch = {
        status: "Completed",
        acceptedAt: now,
        downloadUnlocked: true,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: callerIsAdmin ? "admin_panel" : "client_action"
      };
      if (cleanFeedback) {
        briefDataPatch.clientAcceptanceNotes = cleanFeedback;
      }
      await adapter.updateBrief(orderId, {
        columns: {
          status: "Completed",
          accepted_at: now,
          accepted_by: verified.claims.uid
        },
        briefDataPatch
      });
      await adapter.createNotification({
        type: "order_completed",
        title: `Delivery Accepted: ${brief.orderNumber}`,
        body: `${brief.clientName} accepted final deliverables for "${brief.designName}". Order completed & print-ready downloads unlocked!`,
        briefId: orderId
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
          error: "Server runtime lacks Supabase service permissions for delivery acceptance."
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
      const verified = await verifyBearerTokenClaims(req, res, deps);
      if (!verified) return;
      const { orderId } = req.params;
      if (!isValidOrderIdParam(orderId)) {
        res.status(400).json({ success: false, error: "Invalid orderId." });
        return;
      }
      const adapter = deps.dataAdapter || createDefaultSupabaseDataAdapter(verified.bearerToken);
      try {
        const callerIsAdmin = await isAuthorizedAdmin(verified.claims, adapter, deps);
        const brief = await adapter.getBriefById(orderId);
        if (!brief) {
          res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
          return;
        }
        if (!callerIsAdmin && !isCallerOrderOwner(verified.claims, brief)) {
          res.status(403).json({
            success: false,
            error: "Forbidden: you do not have access to request a revision on this order."
          });
          return;
        }
        const raw = req.body && typeof req.body === "object" ? req.body : {};
        const existingRevisions = Array.isArray(brief.briefData.revisionHistory) ? brief.briefData.revisionHistory : [];
        const check = validateRevisionRequestInput({
          feedback: typeof raw.feedback === "string" ? raw.feedback : "",
          numberOfRevisions: brief.numberOfRevisions ?? void 0,
          revisionHistory: existingRevisions,
          orderStatus: brief.status
        });
        if (check.valid === false) {
          res.status(400).json({ success: false, error: check.error });
          return;
        }
        const now = (/* @__PURE__ */ new Date()).toISOString();
        const roundNumber = existingRevisions.length + 1;
        const newEntry = {
          id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          round: roundNumber,
          feedback: check.feedback,
          requestedAt: now,
          requestedBy: verified.claims.email || "Client",
          status: "open"
        };
        const nextRevisionHistory = [...existingRevisions, newEntry];
        const updatedHistory = appendActivityEvent(
          brief.briefData.activityHistory,
          {
            eventKey: `revision_requested_${orderId}_r${roundNumber}`,
            action: `Revision Round #${roundNumber} Requested`,
            details: `Client requested artwork changes: "${check.feedback.slice(0, 200)}"`,
            actorRole: "client",
            actorEmail: verified.claims.email,
            timestamp: now
          }
        );
        await adapter.updateBrief(orderId, {
          columns: {
            status: "In Revision",
            revision_note: check.feedback,
            revisions_used: roundNumber
          },
          briefDataPatch: {
            status: "In Revision",
            revisionNotes: check.feedback,
            revisionRequestedAt: now,
            revisionHistory: nextRevisionHistory,
            downloadUnlocked: false,
            activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
            updatedAt: now,
            lastSyncedBy: callerIsAdmin ? "admin_panel" : "client_action"
          }
        });
        await adapter.createNotification({
          type: "revision_requested",
          title: `Revision Requested: ${brief.orderNumber}`,
          body: `${brief.clientName} requested round #${roundNumber}: "${check.feedback.slice(0, 80)}"`,
          briefId: orderId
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
            error: "Server runtime lacks Supabase service permissions for revision request."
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
      const verified = await verifyBearerTokenClaims(req, res, deps);
      if (!verified) return;
      const { orderId, deliverableId } = req.params;
      if (!isValidOrderIdParam(orderId) || !isValidOrderIdParam(deliverableId)) {
        res.status(400).json({ success: false, error: "Invalid orderId or deliverableId." });
        return;
      }
      const adapter = deps.dataAdapter || createDefaultSupabaseDataAdapter(verified.bearerToken);
      try {
        const callerIsAdmin = await isAuthorizedAdmin(verified.claims, adapter, deps);
        const brief = await adapter.getBriefById(orderId);
        if (!brief) {
          res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
          return;
        }
        const callerIsOwner = isCallerOrderOwner(verified.claims, brief);
        if (!callerIsAdmin && !callerIsOwner) {
          res.status(403).json({
            success: false,
            error: "Forbidden: you do not have access to this order."
          });
          return;
        }
        const paymentCleared = isPaymentCleared(brief.paymentStatus);
        const unlocked = paymentCleared && (brief.status === "Completed" || Boolean(brief.acceptedAt));
        if (!unlocked) {
          res.status(403).json({
            success: false,
            code: "DOWNLOAD_LOCKED",
            error: "Final unwatermarked deliverable downloads remain locked until payment is verified AND the client accepts final delivery."
          });
          return;
        }
        const deliverables = Array.isArray(brief.briefData.deliverables) ? brief.briefData.deliverables : [];
        const target = deliverables.find((item) => item && item.id === deliverableId);
        if (!target) {
          res.status(404).json({ success: false, error: `Deliverable ${deliverableId} not found.` });
          return;
        }
        const storagePath = typeof target.storagePath === "string" ? target.storagePath.trim() : "";
        const fallbackUrl = typeof target.url === "string" ? target.url.trim() : "";
        const fileName = typeof target.name === "string" ? target.name : "deliverable";
        const belongsToOrderStorage = storagePath.startsWith(`orders/${orderId}/`) || storagePath.startsWith(`briefs/${orderId}/`) || storagePath.startsWith(`${orderId}/`);
        if (isValidOrderStoragePath(storagePath) && belongsToOrderStorage) {
          const signFn = deps.getSignedDownloadUrl || (adapter.getSignedDownloadUrl ? (p) => adapter.getSignedDownloadUrl(p, STORAGE_BUCKET_DELIVERABLES) : void 0);
          if (signFn) {
            try {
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
                    error: "Server runtime lacks Supabase Storage permissions to mint signed URLs."
                  });
                  return;
                }
                throw signErr;
              }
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
            error: "Server runtime lacks Supabase service permissions for deliverable verification."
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
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;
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
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;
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
  DEFAULT_SUPABASE_ANON_KEY,
  DEFAULT_SUPABASE_URL,
  PRIMARY_ADMIN_EMAIL,
  SUPABASE_PROJECT_ID,
  createApiApp,
  resolveAllowedAdminEmails,
  startServer,
  validateInvitationPayload
};
