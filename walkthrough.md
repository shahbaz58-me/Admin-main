# Security Summary

**Reviewed Files**: 22
**Issues Resolved**: 4 (code-level fixes); 2 external configuration items documented as Follow-Up

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Missing Sign-In Check & Fake Success Stub | `server.ts` | 73–97 | `POST /api/briefs/send-invitation` accepted unauthenticated requests without verifying Firebase ID tokens, lacked payload validation, and returned `200 OK` without sending an email whenever an env flag was set. | High | Fixed | Enforced `Authorization: Bearer <Firebase ID token>` with `email_verified` check, strict payload/HTTPS link validation, HTML escaping, and real SendGrid/Mailgun API dispatch (or honest `503` when unconfigured). |
| Unsafe Payment Link Rendering | `src/components/OrderDetailModal.tsx` | 817 | Saved `order.paymentLink` was rendered directly into an `<a href>` link in Brief & Specs view without checking protocol safety. | Medium | Fixed | Guarded `<a href>` rendering with `isSafeExternalUrl(order.paymentLink)` to block non-HTTP(S) schemes. |
| Status Workflow Bypass Guard | `src/context/OrderContext.tsx` | 424 | Direct status dropdown updates allowed transitioning from `Under Review` / `Payment Pending` into `In Progress` without verifying payment status, or modifying `Completed` orders. | Medium | Fixed | Added `validateStatusTransition()` requiring `Paid` or `Waived` before entering `In Progress` and locking `Completed` orders. |
| Dependency Advisory (`@grpc/grpc-js`) | `package.json` / `bun.lock` | — | `bun audit` flagged transitive `@grpc/grpc-js` advisories inside `firebase` / `firebase-admin`. | Low | Needs Follow-Up | Transitive inside official Firebase SDK packages; no direct exposure in browser client or Express routes. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Admin & Client Access Control | `firestore.rules` | Default-deny catch-all, verified email requirement, allowlisted admin checks, client isolation by verified email, immutable client payment lock, and `Completed` terminal lock. |
| Storage Upload & Read Isolation | `storage.rules` | Admin-only deliverable uploads/deletes, owning client read-only access, max size caps, and active blocking of `.html`/`.js` file extensions and MIME types. |
| Secrets & Env Handling | `.env.example`, `server.ts` | Server-only API secrets loaded strictly from `process.env` and never bundled into Vite client code. |
| Sync Audit Logging | `src/lib/syncLogs.ts`, `firestore.rules` | Admin-only `/sync_logs` with immutable direction/source metadata and bounded string/retry counters. |

## PoC Verification

### Unauthenticated Access to Brief Invitation Email Endpoint
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Sign-In Check & Input Validation |
| Impact | High |
| Affected File | `server.ts:70-96`, `server.ts:241-265` |
| Test Scenario | `POST /api/briefs/send-invitation` without an `Authorization: Bearer <token>` header, and invalid `paymentLink: "javascript:alert(1)"` payload. |

#### How It Was Fixed
Added `verifyBearerAdminToken()` to validate Firebase ID tokens and require `email_verified === true` before processing `POST /api/briefs/send-invitation`, plus `validateInvitationPayload()` to enforce valid email syntax and `https://` URLs.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unauthenticated POST arrives at `server.ts:242` | Enters `verifyBearerAdminToken` |
| 2 | Missing Bearer token detected at `server.ts:74-80` | Returns `401 Unauthorized` immediately |
| 3 | Malicious `javascript:alert(1)` link passed to `validateInvitationPayload` at `server.ts:52` | Blocked by `isValidHttpsUrl()` returning `400 Bad Request` |

#### Conclusion
**Fix Verified** - Unauthenticated callers are rejected with `401` and unsafe link payloads are rejected with `400` before reaching any email provider logic.
