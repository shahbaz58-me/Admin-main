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
    case "order delivered":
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
function normalizePaymentStatus(rawPaymentStatus) {
  if (typeof rawPaymentStatus !== "string") return "Unquoted";
  const normalized = rawPaymentStatus.trim().toLowerCase().replace(/[_\-]+/g, " ").replace(/\s+/g, " ");
  switch (normalized) {
    case "unquoted":
      return "Unquoted";
    case "quote sent":
      return "Quote Sent";
    case "pending payment":
    case "payment pending":
    case "pending":
      return "Pending Payment";
    case "paid":
    case "verified":
      return "Paid";
    case "waived":
      return "Waived";
    case "refunded":
      return "Refunded";
    default:
      return "Unquoted";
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
function isValidReferenceStoragePath(storagePath, options = {}) {
  if (!storagePath || typeof storagePath !== "string") return false;
  const trimmed = storagePath.trim().replace(/^\/+/, "");
  if (!trimmed || trimmed.length > 512) return false;
  if (trimmed.includes("..") || trimmed.includes("\\") || /[?#\x00-\x1f\x7f]/.test(trimmed)) {
    return false;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return false;
  }
  const segments = trimmed.split("/");
  const allowSingle = options.allowSingleSegment !== false;
  if (!allowSingle && segments.length < 2) {
    return false;
  }
  return segments.every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}
function extractSupabaseStorageLocation(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const supabaseProtoMatch = trimmed.match(/^supabase:\/\/([a-z0-9][a-z0-9._-]{1,62})\/(.+)$/i);
  if (supabaseProtoMatch) {
    const bucket2 = supabaseProtoMatch[1];
    let storagePath2 = supabaseProtoMatch[2].split(/[?#]/)[0];
    try {
      storagePath2 = decodeURIComponent(storagePath2);
    } catch {
    }
    if (isValidReferenceStoragePath(storagePath2)) {
      return { bucket: bucket2, storagePath: storagePath2.replace(/^\/+/, "") };
    }
    return null;
  }
  let pathname = "";
  if (trimmed.startsWith("/storage/v1/")) {
    pathname = trimmed.split(/[?#]/)[0];
  } else {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
      const host = parsed.hostname.toLowerCase();
      if (!host.endsWith(".supabase.co") && !host.endsWith(".supabase.in")) {
        return null;
      }
      pathname = parsed.pathname;
    } catch {
      return null;
    }
  }
  const match = pathname.match(
    /^\/storage\/v1\/(?:object|render\/image)\/(?:public|authenticated|sign)\/([a-z0-9][a-z0-9._-]{1,62})\/(.+)$/i
  );
  if (!match) return null;
  const bucket = match[1];
  let storagePath = match[2];
  try {
    storagePath = decodeURIComponent(storagePath);
  } catch {
  }
  storagePath = storagePath.replace(/^\/+/, "");
  if (!isValidReferenceStoragePath(storagePath)) return null;
  return { bucket, storagePath };
}
function validatePaymentRequestInput(input) {
  const statusStr = String(input.orderStatus || "").trim();
  const paymentStr = String(input.paymentStatus || "").trim().toLowerCase();
  if (statusStr === "Completed" || statusStr === "Order Completed") {
    return { valid: false, error: "Order is already completed and locked." };
  }
  if (statusStr === "In Progress" || statusStr === "Order In Progress" || statusStr === "Delivered" || statusStr === "Order Delivered" || statusStr === "Ready for Review" || statusStr === "In Revision" || statusStr === "Revision" || statusStr === "Revision Requested") {
    return {
      valid: false,
      error: "Cannot update quote or revert to Payment Pending after production has started."
    };
  }
  if (paymentStr === "paid" || paymentStr === "verified" || paymentStr === "waived") {
    return {
      valid: false,
      error: "Payment has already been verified or waived for this order."
    };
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
  const normalizedStatus = String(order.status || "").trim();
  const normalizedPayment = String(order.paymentStatus || "").trim().toLowerCase();
  if (normalizedStatus === "Completed" || normalizedStatus === "Order Completed") {
    return { valid: false, error: "Order is already completed." };
  }
  if (order.paymentStatus === "Paid" || order.paymentStatus === "Waived" || normalizedPayment === "verified" || normalizedPayment === "paid" || normalizedPayment === "waived") {
    return { valid: false, error: "Payment has already been verified or waived for this order." };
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
function validateReviewNote(note) {
  const clean = typeof note === "string" ? note.trim() : "";
  if (clean.length > 2e3) {
    return { valid: false, error: "Review update must be 2,000 characters or fewer." };
  }
  return { valid: true, value: clean };
}
function canDeleteBriefOrder(order) {
  if (!order) {
    return { allowed: false, reason: "Brief not found." };
  }
  const normalizedStatus = normalizeOrderStatus(order.status);
  if (normalizedStatus === "Completed") {
    return { allowed: true, reason: "completed" };
  }
  const normalizedPayment = normalizePaymentStatus(order.paymentStatus);
  const hasVerifiedTimestamp = typeof order.paymentVerifiedAt === "string" && Boolean(order.paymentVerifiedAt.trim());
  if (!isPaymentCleared(normalizedPayment) && !hasVerifiedTimestamp) {
    return { allowed: true, reason: "payment_unverified" };
  }
  return {
    allowed: false,
    reason: "Only Completed tasks or briefs with unverified payment can be deleted."
  };
}

// src/lib/syncMappers.ts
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
function cleanString(value, maxLength) {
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
  const to = cleanString(rawEmail, 128).toLowerCase();
  if (!isValidRecipientEmail(to)) {
    return null;
  }
  const rawFrom = cleanString(params.fromEmail, 128).toLowerCase();
  const from = isValidRecipientEmail(rawFrom) ? rawFrom : "no-reply@pressreadyart.com";
  const orderNumber = cleanString(params.orderData.orderNumber || params.orderData.briefNumber, 32) || `PRA-${params.orderId.substring(0, 4).toUpperCase()}`;
  const clientName = cleanString(
    params.orderData.clientName || params.orderData.name || params.orderData.fullName,
    100
  ) || "Client";
  const designName = cleanString(
    params.orderData.designName || params.orderData.artworkTitle || params.orderData.projectTitle || params.orderData.title,
    128
  ) || "Artwork Project";
  const paymentStatus = cleanString(params.orderData.paymentStatus, 32);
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
var DEFAULT_SUPABASE_URL = "https://gjafmjbsnkkoofxhybky.supabase.co";
var DEFAULT_SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdqYWZtamJzbmtrb29meGh5Ymt5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxMjczMjgsImV4cCI6MjExMTcwMzMyOH0.PCGIqdRXkyy85nAjLCBy1RKQ371fs2Nap-d24wLQPNg";
var configuredUrl = import.meta.env?.VITE_SUPABASE_URL?.trim() || "";
var SUPABASE_PROJECT_URL = configuredUrl || DEFAULT_SUPABASE_URL;
var configuredAnonKey = import.meta.env?.VITE_SUPABASE_ANON_KEY?.trim() || "";
var hasUnsupportedBrowserKey = configuredAnonKey.startsWith("sb_publishable_") || configuredAnonKey.startsWith("sb_secret_");
var SUPABASE_ANON_KEY = configuredAnonKey && !hasUnsupportedBrowserKey ? configuredAnonKey : SUPABASE_PROJECT_URL === DEFAULT_SUPABASE_URL ? DEFAULT_SUPABASE_ANON_KEY : "";
if (!SUPABASE_ANON_KEY) {
  throw new Error(
    `Supabase is not configured. Set VITE_SUPABASE_URL and a legacy anon JWT for that project.`
  );
}
var DEFAULT_SUPABASE_ORIGIN = new URL(DEFAULT_SUPABASE_URL).origin;
var supabaseBrowserFetch = async (input, init) => {
  const request = new Request(input, init);
  if (typeof window === "undefined" || SUPABASE_PROJECT_URL !== DEFAULT_SUPABASE_URL) {
    return fetch(request);
  }
  const requestUrl = new URL(request.url);
  const isAuthApiRequest = requestUrl.pathname.startsWith("/auth/v1/");
  const isDatabaseApiRequest = requestUrl.pathname.startsWith("/rest/v1/");
  const isStorageApiRequest = requestUrl.pathname.startsWith("/storage/v1/");
  const isAdminLoginFunctionRequest = requestUrl.pathname === "/functions/v1/admin-login";
  if (requestUrl.origin !== DEFAULT_SUPABASE_ORIGIN || !isAuthApiRequest && !isDatabaseApiRequest && !isStorageApiRequest && !isAdminLoginFunctionRequest) {
    return fetch(request);
  }
  const proxyUrl = new URL(
    `/_supabase${requestUrl.pathname}${requestUrl.search}`,
    window.location.origin
  );
  const proxyRequest = new Request(proxyUrl, request.clone());
  return fetch(proxyRequest);
};
var localStorageAdapter = typeof window !== "undefined" && typeof window.localStorage !== "undefined" ? {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: (key) => window.localStorage.removeItem(key)
} : void 0;
var supabase = SUPABASE_PROJECT_URL && SUPABASE_ANON_KEY ? createClient(SUPABASE_PROJECT_URL, SUPABASE_ANON_KEY, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
    storageKey: "pra-admin-auth-v1",
    ...localStorageAdapter ? { storage: localStorageAdapter } : {}
  },
  global: {
    fetch: supabaseBrowserFetch
  }
}) : null;

// src/lib/supabaseStorage.ts
var STORAGE_BUCKET_DELIVERABLES = "deliverables";
var MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
var DEFAULT_LONG_SIGNED_URL_SECONDS = 60 * 60 * 24 * 7;

// src/lib/completedOrderRetention.ts
var COMPLETED_ORDER_RETENTION_DAYS = 10;
var COMPLETED_ORDER_RETENTION_MS = COMPLETED_ORDER_RETENTION_DAYS * 24 * 60 * 60 * 1e3;
var ORDER_STORAGE_BUCKETS = [
  "deliverables",
  "brief-references",
  "payment-proofs",
  "order-files"
];
var BRIEF_DATA_REFERENCE_ARRAY_KEYS = [
  "referenceFiles",
  "files",
  "attachments",
  "reference_files",
  "referenceArtwork",
  "reference_artwork",
  "artworkFiles",
  "artwork_files",
  "uploadedFiles",
  "uploaded_files"
];
var BRIEF_DATA_EMPTY_ARRAY_ON_PURGE_KEYS = [
  ...BRIEF_DATA_REFERENCE_ARRAY_KEYS,
  "deliverables",
  "deliverableSummaries",
  "finalPrintReadyUrls"
];
function readFirstString(record, keys) {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return "";
}
function collectOrderStorageLocations(params) {
  const seen = /* @__PURE__ */ new Set();
  const objects = [];
  const pushTarget = (bucket, rawPath) => {
    const cleanBucket = bucket.trim();
    const cleanPath = rawPath.trim().replace(/^\/+/, "");
    if (!cleanBucket || !cleanPath) return;
    if (!isValidReferenceStoragePath(cleanPath, { allowSingleSegment: true })) return;
    for (const knownBucket of ORDER_STORAGE_BUCKETS) {
      if (cleanPath.startsWith(`${knownBucket}/`)) {
        const stripped = cleanPath.slice(knownBucket.length + 1);
        if (stripped) {
          const strippedKey = `${knownBucket}::${stripped}`;
          if (!seen.has(strippedKey)) {
            seen.add(strippedKey);
            objects.push({ bucket: knownBucket, storagePath: stripped });
          }
        }
      }
    }
    const key = `${cleanBucket}::${cleanPath}`;
    if (seen.has(key)) return;
    seen.add(key);
    objects.push({ bucket: cleanBucket, storagePath: cleanPath });
  };
  const inspectEntry = (entry, fallbackBuckets) => {
    if (typeof entry === "string" && entry.trim()) {
      const raw = entry.trim();
      const extracted = extractSupabaseStorageLocation(raw);
      if (extracted) {
        pushTarget(extracted.bucket, extracted.storagePath);
        return;
      }
      if (isValidReferenceStoragePath(raw, { allowSingleSegment: false })) {
        for (const bucket of fallbackBuckets) {
          pushTarget(bucket, raw);
        }
      }
      return;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return;
    }
    const rec = entry;
    const explicitBucket = readFirstString(rec, [
      "bucket",
      "storageBucket",
      "storage_bucket",
      "bucketName",
      "bucket_name",
      "bucketId",
      "bucket_id"
    ]);
    const rawStoragePath = readFirstString(rec, [
      "storagePath",
      "storage_path",
      "path",
      "filePath",
      "file_path",
      "objectPath",
      "object_path",
      "storageKey",
      "storage_key",
      "key"
    ]);
    const rawUrl = readFirstString(rec, [
      "url",
      "downloadUrl",
      "download_url",
      "fileUrl",
      "file_url",
      "signedUrl",
      "signed_url",
      "publicUrl",
      "public_url"
    ]);
    if (rawStoragePath) {
      const targetBuckets = explicitBucket ? [explicitBucket] : fallbackBuckets;
      for (const bucket of targetBuckets) {
        pushTarget(bucket, rawStoragePath);
      }
    }
    if (rawUrl) {
      const extracted = extractSupabaseStorageLocation(rawUrl);
      if (extracted) {
        pushTarget(extracted.bucket, extracted.storagePath);
      } else if (isValidReferenceStoragePath(rawUrl, { allowSingleSegment: false })) {
        const targetBuckets = explicitBucket ? [explicitBucket] : fallbackBuckets;
        for (const bucket of targetBuckets) {
          pushTarget(bucket, rawUrl);
        }
      }
    }
  };
  const briefData = params.briefData && typeof params.briefData === "object" && !Array.isArray(params.briefData) ? params.briefData : {};
  for (const arrayKey of BRIEF_DATA_REFERENCE_ARRAY_KEYS) {
    const items = briefData[arrayKey];
    if (Array.isArray(items)) {
      for (const item of items) {
        inspectEntry(item, ["brief-references", "order-files"]);
      }
    }
  }
  if (Array.isArray(briefData.deliverables)) {
    for (const deliv of briefData.deliverables) {
      inspectEntry(deliv, ["deliverables"]);
    }
  }
  if (Array.isArray(briefData.finalPrintReadyUrls)) {
    for (const url of briefData.finalPrintReadyUrls) {
      inspectEntry(url, ["deliverables"]);
    }
  }
  const singlePathCandidates = [
    [readFirstString(briefData, ["watermarkedProofStoragePath", "watermarked_proof_storage_path"]), ["deliverables"]],
    [readFirstString(briefData, ["watermarkedProofUrl", "watermarked_proof_url"]), ["deliverables"]],
    [readFirstString(briefData, ["proofUrl", "proof_url"]), ["deliverables"]],
    [readFirstString(briefData, ["finalFilesUrl", "final_files_url"]), ["deliverables"]]
  ];
  for (const [val, buckets] of singlePathCandidates) {
    if (val) {
      inspectEntry(val, buckets);
    }
  }
  if (Array.isArray(params.deliverables)) {
    for (const row of params.deliverables) {
      inspectEntry(row, ["deliverables"]);
    }
  }
  if (Array.isArray(params.paymentProofs)) {
    for (const row of params.paymentProofs) {
      inspectEntry(row, ["payment-proofs"]);
    }
  }
  if (Array.isArray(params.messages)) {
    for (const msg of params.messages) {
      if (Array.isArray(msg.attachments)) {
        for (const att of msg.attachments) {
          inspectEntry(att, ["brief-references", "order-files", "deliverables"]);
        }
      }
    }
  }
  const cleanOrderId = params.orderId.trim();
  const folderPrefixes = cleanOrderId ? [
    `briefs/${cleanOrderId}/deliverables`,
    `briefs/${cleanOrderId}/proofs`,
    `briefs/${cleanOrderId}/references`,
    `briefs/${cleanOrderId}/attachments`,
    `briefs/${cleanOrderId}`,
    cleanOrderId
  ] : [];
  return { objects, folderPrefixes };
}

// src/lib/briefDeletion.ts
var MISSING_RELATION_CODES = /* @__PURE__ */ new Set(["42P01", "PGRST205"]);
var RLS_PERMISSION_CODES = /* @__PURE__ */ new Set(["42501", "PGRST301"]);
function getErrorCode(err) {
  if (!err || typeof err !== "object") return "";
  const code = err.code;
  return typeof code === "string" ? code.trim() : "";
}
function getErrorMessage(err) {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const msg = err.message;
    if (typeof msg === "string") return msg;
  }
  return String(err || "");
}
function isMissingRelationError(err) {
  const code = getErrorCode(err);
  if (MISSING_RELATION_CODES.has(code)) return true;
  const msg = getErrorMessage(err).toLowerCase();
  return msg.includes("does not exist") || msg.includes("could not find the table");
}
function isMissingStorageResourceError(err) {
  const statusCode = String(err?.statusCode ?? err?.status ?? "");
  const msg = getErrorMessage(err).toLowerCase();
  return statusCode === "404" || msg.includes("bucket not found") || msg.includes("object not found") || msg.includes("not found");
}
function isRlsDeniedError(err) {
  const code = getErrorCode(err);
  if (RLS_PERMISSION_CODES.has(code)) return true;
  const msg = getErrorMessage(err).toLowerCase();
  return msg.includes("permission denied") || msg.includes("row-level security");
}
async function listPathsUnderPrefix(client, bucket, prefix, depth = 0) {
  if (depth > 3 || !prefix) return [];
  const { data, error } = await client.storage.from(bucket).list(prefix, {
    limit: 1e3,
    sortBy: { column: "name", order: "asc" }
  });
  if (error) {
    if (isMissingStorageResourceError(error) || isRlsDeniedError(error)) {
      return [];
    }
    return [];
  }
  const collected = [];
  for (const item of data || []) {
    if (!item?.name || item.name === ".emptyFolderPlaceholder") continue;
    const fullPath = `${prefix}/${item.name}`.replace(/\/+/g, "/");
    if (item.id === null) {
      const nested = await listPathsUnderPrefix(client, bucket, fullPath, depth + 1);
      collected.push(...nested);
    } else {
      collected.push(fullPath);
    }
  }
  return collected;
}
async function deleteBriefAndStorageCompletely(client, orderId) {
  const cleanOrderId = orderId.trim();
  if (!cleanOrderId) {
    throw Object.assign(new Error("Invalid brief ID."), { status: 400 });
  }
  const { data: briefRow, error: briefError } = await client.from("briefs").select("id, status, payment_status, payment_verified_at, brief_data").eq("id", cleanOrderId).maybeSingle();
  if (briefError) {
    throw briefError;
  }
  if (!briefRow) {
    throw Object.assign(new Error(`Order ${cleanOrderId} not found.`), {
      code: "BRIEF_NOT_FOUND",
      status: 404
    });
  }
  const briefData = briefRow.brief_data && typeof briefRow.brief_data === "object" && !Array.isArray(briefRow.brief_data) ? briefRow.brief_data : {};
  const eligibility = canDeleteBriefOrder({
    status: briefRow.status,
    paymentStatus: typeof briefRow.payment_status === "string" && briefRow.payment_status ? briefRow.payment_status : briefData.paymentStatus,
    paymentVerifiedAt: briefRow.payment_verified_at ?? (typeof briefData.paymentVerifiedAt === "string" ? briefData.paymentVerifiedAt : null)
  });
  if (eligibility.allowed === false) {
    throw Object.assign(new Error(eligibility.reason), {
      code: "BRIEF_DELETE_NOT_ELIGIBLE",
      status: 409
    });
  }
  const [delivRes, proofsRes, msgsRes] = await Promise.all([
    client.from("deliverables").select("storage_path, name").eq("brief_id", cleanOrderId),
    client.from("payment_proofs").select("storage_path").eq("brief_id", cleanOrderId),
    client.from("messages").select("attachments").eq("brief_id", cleanOrderId)
  ]);
  if (delivRes.error && !isMissingRelationError(delivRes.error)) {
    throw delivRes.error;
  }
  if (proofsRes.error && !isMissingRelationError(proofsRes.error)) {
    throw proofsRes.error;
  }
  if (msgsRes.error && !isMissingRelationError(msgsRes.error)) {
    throw msgsRes.error;
  }
  const locations = collectOrderStorageLocations({
    orderId: cleanOrderId,
    briefData,
    deliverables: delivRes.data ?? [],
    paymentProofs: proofsRes.data ?? [],
    messages: msgsRes.data ?? []
  });
  const pathsByBucket = /* @__PURE__ */ new Map();
  for (const obj of locations.objects) {
    if (!pathsByBucket.has(obj.bucket)) {
      pathsByBucket.set(obj.bucket, /* @__PURE__ */ new Set());
    }
    pathsByBucket.get(obj.bucket).add(obj.storagePath);
  }
  for (const bucket of ORDER_STORAGE_BUCKETS) {
    for (const prefix of locations.folderPrefixes) {
      const listed = await listPathsUnderPrefix(client, bucket, prefix);
      if (listed.length > 0) {
        if (!pathsByBucket.has(bucket)) {
          pathsByBucket.set(bucket, /* @__PURE__ */ new Set());
        }
        const bucketSet = pathsByBucket.get(bucket);
        for (const p of listed) {
          bucketSet.add(p);
        }
      }
    }
  }
  let deletedFilesCount = 0;
  for (const [bucket, pathSet] of pathsByBucket.entries()) {
    const allPaths = Array.from(pathSet).filter(Boolean);
    for (let i = 0; i < allPaths.length; i += 100) {
      const chunk = allPaths.slice(i, i + 100);
      const { data: removed, error: removeErr } = await client.storage.from(bucket).remove(chunk);
      if (removeErr) {
        if (isMissingStorageResourceError(removeErr)) {
          continue;
        }
        throw removeErr;
      }
      deletedFilesCount += Array.isArray(removed) ? removed.length : chunk.length;
    }
  }
  const strictChildTables = [
    "notifications",
    "messages",
    "brief_admin_private"
  ];
  for (const table of strictChildTables) {
    const { error } = await client.from(table).delete().eq("brief_id", cleanOrderId);
    if (error && !isMissingRelationError(error)) {
      throw error;
    }
  }
  const cascadeChildTables = [
    "deliverables",
    "payment_proofs",
    "order_events"
  ];
  for (const table of cascadeChildTables) {
    const { error } = await client.from(table).delete().eq("brief_id", cleanOrderId);
    if (error && !isMissingRelationError(error) && !isRlsDeniedError(error)) {
      throw error;
    }
  }
  const { data: deletedBriefs, error: deleteBriefError } = await client.from("briefs").delete().eq("id", cleanOrderId).select("id");
  if (deleteBriefError) {
    throw deleteBriefError;
  }
  if (!deletedBriefs || deletedBriefs.length === 0) {
    throw new Error("Brief could not be deleted from database.");
  }
  return {
    orderId: cleanOrderId,
    reason: eligibility.reason,
    deletedFilesCount
  };
}

// src/lib/allowedOrigins.ts
var DEFAULT_PRODUCTION_ORIGINS = [
  "https://pressreadyart.com",
  "https://www.pressreadyart.com",
  "https://admin.pressreadyart.com"
];
var DEFAULT_LOCAL_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000"
];
var AI_STUDIO_PREVIEW_HOST_REGEX = /^ais-(?:dev|pre)-[a-z0-9-]+-\d+\.[a-z0-9-]+\.run\.app$/i;
var AUTHORIZED_PROD_HOST_REGEX = /^(?:[a-z0-9-]+\.)*pressreadyart\.com$/i;
function isLocalOriginHostname(hostname) {
  const lower = hostname.trim().toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]";
}
function extractExactOrigin(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes("*")) return null;
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === "https:";
    const isLocalHttp = parsed.protocol === "http:" && isLocalOriginHostname(parsed.hostname);
    if (!isHttps && !isLocalHttp) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}
function parseConfiguredOrigins(rawConfig) {
  if (!rawConfig || typeof rawConfig !== "string") return [];
  const results = [];
  for (const part of rawConfig.split(",")) {
    const origin = extractExactOrigin(part);
    if (origin && !results.includes(origin)) {
      results.push(origin);
    }
  }
  return results;
}
function isTrustedCloudRunPreviewOrigin(originUrl) {
  return originUrl.protocol === "https:" && !originUrl.port && AI_STUDIO_PREVIEW_HOST_REGEX.test(originUrl.hostname);
}
function isAuthorizedProductionOrigin(originUrl) {
  return originUrl.protocol === "https:" && !originUrl.port && AUTHORIZED_PROD_HOST_REGEX.test(originUrl.hostname);
}
function buildConfiguredOriginsFromEnv(env) {
  const collected = [
    ...parseConfiguredOrigins(env.ADMIN_ALLOWED_ORIGINS),
    ...parseConfiguredOrigins(env.ADMIN_PREVIEW_ORIGINS)
  ];
  for (const singleUrl of [env.APP_URL, env.VITE_APP_URL, env.ADMIN_PANEL_ORIGIN]) {
    const origin = extractExactOrigin(singleUrl);
    if (origin && !collected.includes(origin)) {
      collected.push(origin);
    }
  }
  return collected;
}
function getAllowedOriginsSet(extraOrigins = [], options = {}) {
  const set = new Set(DEFAULT_PRODUCTION_ORIGINS);
  if (options.includeLocalDefaults) {
    for (const localOrigin of DEFAULT_LOCAL_ORIGINS) {
      set.add(localOrigin);
    }
  }
  for (const extra of extraOrigins) {
    const normalized = extractExactOrigin(extra);
    if (normalized) {
      set.add(normalized);
    }
  }
  return set;
}
function isAllowedOrigin(originHeader, options = {}) {
  if (!originHeader || typeof originHeader !== "string") {
    return true;
  }
  const cleanOrigin = extractExactOrigin(originHeader);
  if (!cleanOrigin) {
    return false;
  }
  const includeLocalDefaults = options.isProduction !== true;
  const allowedSet = getAllowedOriginsSet(options.configuredOrigins, {
    includeLocalDefaults
  });
  if (allowedSet.has(cleanOrigin)) {
    return true;
  }
  try {
    const parsed = new URL(cleanOrigin);
    const originHostLower = parsed.host.toLowerCase();
    if (options.isProduction !== true && isLocalOriginHostname(parsed.hostname)) {
      return true;
    }
    const rawHost = typeof options.hostHeader === "string" ? options.hostHeader.trim().toLowerCase() : "";
    const rawForwardedHost = typeof options.forwardedHostHeader === "string" ? options.forwardedHostHeader.split(",")[0].trim().toLowerCase() : "";
    const rawForwardedProto = typeof options.forwardedProtoHeader === "string" ? options.forwardedProtoHeader.split(",")[0].trim().toLowerCase() : "";
    const matchesHost = Boolean(rawHost && originHostLower === rawHost);
    const matchesForwardedHost = Boolean(
      rawForwardedHost && originHostLower === rawForwardedHost && (!rawForwardedProto || rawForwardedProto === "https")
    );
    if (matchesHost || matchesForwardedHost) {
      if (isAuthorizedProductionOrigin(parsed) || isTrustedCloudRunPreviewOrigin(parsed)) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

// server.ts
var SUPABASE_PROJECT_ID = "gjafmjbsnkkoofxhybky";
var DEFAULT_SUPABASE_URL2 = "https://gjafmjbsnkkoofxhybky.supabase.co";
var DEFAULT_SUPABASE_ANON_KEY2 = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdqYWZtamJzbmtrb29meGh5Ymt5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxMjczMjgsImV4cCI6MjExMTcwMzMyOH0.PCGIqdRXkyy85nAjLCBy1RKQ371fs2Nap-d24wLQPNg";
var SENSITIVE_BRIEF_DATA_KEYS = [
  "internalAdminNotes",
  "admin_notes",
  "paymentReference",
  "payment_reference"
];
function getSupabaseServerConfig() {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL2).replace(/\/+$/, "");
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const configuredAnonKey2 = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || "").trim();
  const hasUnsupportedAnonKey = configuredAnonKey2.startsWith("sb_publishable_") || configuredAnonKey2.startsWith("sb_secret_");
  const anonKey = configuredAnonKey2 && !hasUnsupportedAnonKey ? configuredAnonKey2 : url === DEFAULT_SUPABASE_URL2 ? DEFAULT_SUPABASE_ANON_KEY2 : "";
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
function createUserScopedSupabaseClient(bearerToken) {
  const { url, anonKey } = getSupabaseServerConfig();
  if (!url || !anonKey) {
    throw Object.assign(new Error("Supabase auth credentials are not configured."), {
      code: "SERVER_IAM_NOT_CONFIGURED"
    });
  }
  return createClient2(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    },
    global: {
      headers: {
        Authorization: `Bearer ${bearerToken}`
      }
    }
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
    paymentStatus: normalizePaymentStatus(
      typeof row.payment_status === "string" && row.payment_status ? row.payment_status : briefData.paymentStatus
    ),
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
      const cleanEmail = email.trim().toLowerCase();
      if (!uid || !cleanEmail) return false;
      try {
        const [{ data: profile }, { data: adminRecord }] = await Promise.all([
          client.from("profiles").select("id, email, role").eq("id", uid).maybeSingle(),
          client.from("admins").select("user_id, email, is_active, role").eq("user_id", uid).maybeSingle()
        ]);
        if (!profile || profile.id !== uid) return false;
        if (String(profile.email || "").trim().toLowerCase() !== cleanEmail) return false;
        if (String(profile.role || "").trim().toLowerCase() !== "admin") return false;
        if (!adminRecord || adminRecord.user_id !== uid) return false;
        if (adminRecord.is_active !== true) return false;
        const adminRole = String(adminRecord.role || "").trim().toLowerCase();
        if (adminRole !== "admin" && adminRole !== "superadmin") return false;
        const adminEmail = String(adminRecord.email || "").trim().toLowerCase();
        if (adminEmail !== cleanEmail) return false;
        if (bearerToken) {
          const userScopedClient = createUserScopedSupabaseClient(bearerToken);
          const { data: isDbAdmin, error: rpcErr } = await userScopedClient.rpc("is_admin");
          if (rpcErr || isDbAdmin !== true) {
            return false;
          }
        }
        return true;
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
      for (const sensitiveKey of SENSITIVE_BRIEF_DATA_KEYS) {
        delete nextBriefData[sensitiveKey];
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
    async upsertAdminPrivateData(orderId, data) {
      const payload = {
        brief_id: orderId,
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      };
      if (data.paymentReference !== void 0) {
        payload.payment_reference = data.paymentReference;
      }
      if (data.internalAdminNotes !== void 0) {
        payload.internal_admin_notes = data.internalAdminNotes;
      }
      if (data.updatedBy !== void 0) {
        payload.updated_by = data.updatedBy;
      }
      const { error } = await client.from("brief_admin_private").upsert(payload, { onConflict: "brief_id" });
      if (error) {
        throw error;
      }
    },
    async createNotification(input) {
      let recipientId = input.recipientId || "";
      if (!recipientId) {
        const { data: activeAdmin } = await client.from("admins").select("user_id").eq("is_active", true).in("role", ["admin", "superadmin"]).limit(1).maybeSingle();
        recipientId = activeAdmin?.user_id || "";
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
    },
    async deleteBriefCompletely(orderId) {
      const result = await deleteBriefAndStorageCompletely(client, orderId);
      return { deletedFilesCount: result.deletedFilesCount };
    }
  };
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
  const client = createUserScopedSupabaseClient(token);
  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user?.id) {
    throw new Error(error?.message || "Invalid or expired Supabase access token.");
  }
  const user = data.user;
  if (user.banned_until) {
    const bannedTs = Date.parse(user.banned_until);
    if (Number.isFinite(bannedTs) && bannedTs > Date.now()) {
      throw new Error("Account access is suspended.");
    }
  }
  if (String(user.role || "").trim().toLowerCase() === "service_role") {
    throw new Error("Service role tokens cannot be used as user sessions.");
  }
  return {
    uid: user.id,
    email: user.email || void 0,
    email_verified: Boolean(user.email_confirmed_at || user.confirmed_at),
    role: user.role || void 0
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
  if (!decoded.uid || String(decoded.role || "").trim().toLowerCase() === "service_role") {
    res.status(403).json({
      success: false,
      error: "Authenticated non-service user session required."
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
  if (!claims.uid || !email || claims.email_verified !== true) return false;
  if (String(claims.role || "").trim().toLowerCase() === "service_role") return false;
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
function isAllowedApiOrigin(originHeader, hostHeader, forwardedHostHeader, forwardedProtoHeader) {
  return isAllowedOrigin(originHeader, {
    configuredOrigins: buildConfiguredOriginsFromEnv(process.env),
    hostHeader,
    forwardedHostHeader,
    forwardedProtoHeader,
    isProduction: process.env.NODE_ENV === "production"
  });
}
function createApiApp(deps = {}) {
  const app = express();
  app.set("trust proxy", 1);
  const apiRateWindowMs = 6e4;
  const apiRateBuckets = /* @__PURE__ */ new Map();
  app.use("/api", (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    const originHeader = String(req.headers.origin || "").trim();
    const hostHeader = String(req.headers.host || "").trim();
    const forwardedHost = String(req.headers["x-forwarded-host"] || "").trim();
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "").trim();
    if (originHeader) {
      if (!isAllowedApiOrigin(originHeader, hostHeader, forwardedHost, forwardedProto)) {
        res.status(403).json({ success: false, error: "Origin not allowed." });
        return;
      }
      res.setHeader("Access-Control-Allow-Origin", originHeader);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    const clientIp = String(req.headers["cf-connecting-ip"] || "").trim().slice(0, 64) || String(req.headers["x-forwarded-for"] || "").split(",")[0]?.trim().slice(0, 64) || req.ip || "unknown";
    const bucketKey = `${clientIp}:${req.method}:${req.path.split("/").slice(0, 4).join("/")}`;
    const now = Date.now();
    const maxRequests = req.method === "POST" || req.method === "DELETE" ? 60 : 120;
    const entry = apiRateBuckets.get(bucketKey);
    if (apiRateBuckets.size > 2e3) {
      for (const [key, val] of apiRateBuckets.entries()) {
        if (val.resetAt <= now) apiRateBuckets.delete(key);
      }
    }
    if (!entry || entry.resetAt <= now) {
      apiRateBuckets.set(bucketKey, { count: 1, resetAt: now + apiRateWindowMs });
    } else if (entry.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1e3));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        success: false,
        error: "Too many requests. Please wait before retrying."
      });
      return;
    } else {
      entry.count += 1;
    }
    next();
  });
  app.use("/_supabase", express.raw({ type: "*/*", limit: "50mb" }), async (req, res) => {
    const upstreamPath = req.url || "/";
    const isAuthApiRequest = upstreamPath.startsWith("/auth/v1/");
    const isDatabaseApiRequest = upstreamPath.startsWith("/rest/v1/");
    const isStorageApiRequest = upstreamPath.startsWith("/storage/v1/");
    const isAdminLoginFunctionRequest = upstreamPath === "/functions/v1/admin-login" || upstreamPath.startsWith("/functions/v1/admin-login?");
    if (!isAuthApiRequest && !isDatabaseApiRequest && !isStorageApiRequest && !isAdminLoginFunctionRequest) {
      res.status(404).send("Not found");
      return;
    }
    const allowedMethods = /* @__PURE__ */ new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
    if (!allowedMethods.has(req.method)) {
      res.setHeader("Allow", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
      res.status(405).send("Method not allowed");
      return;
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    const { url } = getSupabaseServerConfig();
    if (!url) {
      res.status(503).json({ message: "Supabase Auth proxy is not configured." });
      return;
    }
    try {
      const upstreamUrl = new URL(upstreamPath, url).toString();
      const forwardHeaders = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (!value) continue;
        const lower = key.toLowerCase();
        if (lower === "host" || lower === "content-length" || lower === "origin" || lower === "referer" || lower === "connection") {
          continue;
        }
        if (Array.isArray(value)) {
          for (const item of value) {
            forwardHeaders.append(key, item);
          }
        } else {
          forwardHeaders.set(key, value);
        }
      }
      const methodHasBody = !["GET", "HEAD"].includes(req.method);
      const rawBody = methodHasBody && Buffer.isBuffer(req.body) && req.body.length > 0 ? new Uint8Array(req.body) : void 0;
      const upstreamResp = await fetch(upstreamUrl, {
        method: req.method,
        headers: forwardHeaders,
        body: rawBody,
        redirect: "manual"
      });
      res.status(upstreamResp.status);
      upstreamResp.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (lower === "transfer-encoding" || lower === "content-encoding" || lower === "content-length" || lower === "connection") {
          return;
        }
        res.setHeader(key, value);
      });
      res.setHeader("Cache-Control", "no-store");
      const responseBuffer = Buffer.from(await upstreamResp.arrayBuffer());
      res.send(responseBuffer);
    } catch {
      res.status(502).json({
        message: "Supabase Auth proxy could not reach the authentication service."
      });
    }
  });
  app.use(express.json({ limit: "128kb" }));
  app.post("/api/auth/admin-login", async (req, res) => {
    const raw = req.body;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      res.status(400).json({ error: "Invalid request body." });
      return;
    }
    const { url, anonKey } = getSupabaseServerConfig();
    if (!url || !anonKey) {
      res.status(503).json({ error: "Authentication service is not configured." });
      return;
    }
    const bodyRecord = raw;
    const forwardBody = bodyRecord.action === "challenge" ? { action: "challenge" } : {
      ...typeof bodyRecord.action === "string" ? { action: bodyRecord.action } : {},
      ...typeof bodyRecord.username === "string" ? { username: bodyRecord.username } : {},
      ...typeof bodyRecord.password === "string" ? { password: bodyRecord.password } : {},
      ...typeof bodyRecord.otp === "string" ? { otp: bodyRecord.otp } : {},
      ...typeof bodyRecord.captchaToken === "string" ? { captchaToken: bodyRecord.captchaToken } : {},
      ...bodyRecord.powChallenge && typeof bodyRecord.powChallenge === "object" ? { powChallenge: bodyRecord.powChallenge } : {},
      ...typeof bodyRecord.powNonce === "string" ? { powNonce: bodyRecord.powNonce } : {}
    };
    const forwardHeaders = {
      "Content-Type": "application/json",
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`
    };
    const cfIp = String(req.headers["cf-connecting-ip"] || "").trim();
    const xff = String(req.headers["x-forwarded-for"] || "").trim();
    const ua = String(req.headers["user-agent"] || "").trim();
    if (cfIp) forwardHeaders["cf-connecting-ip"] = cfIp.slice(0, 64);
    if (xff) forwardHeaders["x-forwarded-for"] = xff.slice(0, 128);
    else if (req.ip) forwardHeaders["x-forwarded-for"] = req.ip.slice(0, 64);
    if (ua) forwardHeaders["user-agent"] = ua.slice(0, 256);
    try {
      const upstream = await fetch(`${url}/functions/v1/admin-login`, {
        method: "POST",
        headers: forwardHeaders,
        body: JSON.stringify(forwardBody)
      });
      const retryAfter = upstream.headers.get("retry-after");
      if (retryAfter) {
        res.setHeader("Retry-After", retryAfter);
      }
      const text = await upstream.text();
      let jsonBody;
      try {
        jsonBody = text ? JSON.parse(text) : {};
      } catch {
        jsonBody = { error: "Unexpected upstream authentication response." };
      }
      res.status(upstream.status).json(jsonBody);
    } catch {
      res.status(502).json({ error: "Authentication service is temporarily unreachable." });
    }
  });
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
        paymentStatus: brief.paymentStatus,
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
        payment_status: "pending",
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
      console.error("Quote update error:", err instanceof Error ? err.message : "unknown");
      res.status(500).json({
        success: false,
        error: "Failed to update quote and move to Payment Pending."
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
          details: `Studio Admin verified ${formattedAmount} received. Order moved to In Progress and Delivery & Revisions locked.`,
          actorRole: "admin",
          actorEmail: adminCtx.claims.email,
          timestamp: now
        }
      );
      if (cleanRef && adminCtx.adapter.upsertAdminPrivateData) {
        await adminCtx.adapter.upsertAdminPrivateData(orderId, {
          paymentReference: cleanRef,
          updatedBy: adminCtx.claims.uid
        });
      }
      await adminCtx.adapter.updateBrief(orderId, {
        columns: {
          // Store canonical database values, not the Admin UI display labels.
          payment_status: "verified",
          payment_verified_at: now,
          // This column is UUID-typed; never store an email address here.
          payment_verified_by: adminCtx.claims.uid,
          status: "Order In Progress"
        },
        briefDataPatch: {
          paymentStatus: "Paid",
          paymentVerifiedAt: now,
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
        },
        briefDataDeleteKeys: [...SENSITIVE_BRIEF_DATA_KEYS]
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
      console.error("Payment verification error:", err instanceof Error ? err.message : "unknown");
      res.status(500).json({
        success: false,
        error: "Failed to verify payment."
      });
    }
  });
  const handleCompleteBriefDelete = async (req, res) => {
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
      const eligibility = canDeleteBriefOrder({
        status: brief.status,
        paymentStatus: brief.paymentStatus,
        paymentVerifiedAt: brief.paymentVerifiedAt
      });
      if (eligibility.allowed === false) {
        res.status(409).json({ success: false, error: eligibility.reason });
        return;
      }
      if (!adminCtx.adapter.deleteBriefCompletely) {
        res.status(503).json({
          success: false,
          code: "SERVER_IAM_NOT_CONFIGURED",
          error: "Server runtime lacks Supabase permissions to completely delete briefs."
        });
        return;
      }
      const result = await adminCtx.adapter.deleteBriefCompletely(orderId);
      res.status(200).json({
        success: true,
        orderId,
        reason: eligibility.reason,
        deletedFilesCount: result.deletedFilesCount
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: "SERVER_IAM_NOT_CONFIGURED",
          error: "Server runtime lacks Supabase service permissions to delete briefs completely."
        });
        return;
      }
      const errStatus = err?.status;
      if (errStatus === 404 || errStatus === 409) {
        res.status(errStatus).json({
          success: false,
          error: err instanceof Error ? err.message : "Cannot delete this brief."
        });
        return;
      }
      console.error("Brief delete error:", err instanceof Error ? err.message : "unknown");
      res.status(500).json({
        success: false,
        error: "Failed to delete brief and associated backend data."
      });
    }
  };
  app.delete(["/api/orders/:orderId", "/api/briefs/:orderId"], handleCompleteBriefDelete);
  app.post(["/api/orders/:orderId/delete", "/api/briefs/:orderId/delete"], handleCompleteBriefDelete);
  app.post(["/api/orders/:orderId/deliver", "/api/briefs/:orderId/deliver"], async (_req, res) => {
    res.status(410).json({
      success: false,
      code: "LEGACY_DELIVERY_ENDPOINT_DISABLED",
      error: "URL-based delivery is disabled. Upload files through the Admin Panel private delivery workflow."
    });
  });
  app.post(["/api/orders/:orderId/status", "/api/briefs/:orderId/status"], async (_req, res) => {
    res.status(410).json({
      success: false,
      code: "LEGACY_STATUS_ENDPOINT_DISABLED",
      error: "Direct status updates are disabled. Use the protected Supabase workflow RPC."
    });
  });
  app.post(["/api/orders/:orderId/accept", "/api/briefs/:orderId/accept"], async (_req, res) => {
    res.status(410).json({
      success: false,
      code: "LEGACY_ACCEPT_ENDPOINT_DISABLED",
      error: "Delivery acceptance must be performed through the authenticated Client Portal."
    });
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
      const brief = await adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: "Order not found." });
        return;
      }
      const isOwner = isCallerOrderOwner(verified.claims, brief);
      const isAdn = await isAuthorizedAdmin(verified.claims, adapter, deps);
      if (!isOwner && !isAdn) {
        res.status(403).json({ success: false, error: "Forbidden: caller is not order owner." });
        return;
      }
      res.status(410).json({
        success: false,
        code: "LEGACY_REVISION_ENDPOINT_DISABLED",
        error: "Revision requests must be submitted through the authenticated Client Portal."
      });
    }
  );
  app.get(
    [
      "/api/orders/:orderId/deliverables/:deliverableId/download",
      "/api/briefs/:orderId/deliverables/:deliverableId/download"
    ],
    async (_req, res) => {
      res.status(410).json({
        success: false,
        code: "LEGACY_DOWNLOAD_ENDPOINT_DISABLED",
        error: "Use the authenticated portal to request a short-lived private Storage download link."
      });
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
        error: status < 500 && err instanceof Error ? err.message : "Unexpected API error."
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
  DEFAULT_SUPABASE_ANON_KEY2 as DEFAULT_SUPABASE_ANON_KEY,
  DEFAULT_SUPABASE_URL2 as DEFAULT_SUPABASE_URL,
  SUPABASE_PROJECT_ID,
  createApiApp,
  isAllowedApiOrigin,
  startServer,
  validateInvitationPayload
};
