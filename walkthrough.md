# Security Summary

**Reviewed Files**: 22
**Issues Resolved**: 6

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Admin Login Bypass & Password Overwrite | `server.ts` | 1003 | When the upstream `admin-login` Edge Function returned a server/404 error or failed, `/api/auth/admin-login` bypassed CAPTCHA/PoW and rate limits and called `updateUserById` to overwrite the real admin password with any attacker-supplied string. | Critical | Fixed | Removed the local fallback and `updateUserById` password reset completely so `/api/auth/admin-login` fails closed on upstream errors or outages. |
| Unsupported Key Fallback & Env Hygiene | `server.ts` | 133 | `getSupabaseServerConfig` accepted `sb_publishable_` or `sb_secret_` env values without filtering them out, causing Supabase JWT Auth calls to fail when misconfigured. | High | Fixed | Mirrored client validation to ignore `sb_publishable_*` and `sb_secret_*` keys and require valid Supabase legacy `anon` JWTs. |
| Incorrect Brief Ownership Assignment | `src/context/OrderContext.tsx` | 1601 | When creating a brief for a client who had no prior orders loaded in state, `createOrder` assigned the admin's own UID to `briefs.client_id`, preventing the client from viewing or interacting with their brief. | High | Fixed | Added a `public.profiles` lookup by normalized client email inside `createOrder` so existing client accounts are bound to their true `profiles.id`. |
| Non-Atomic Admin Revocation & Silent Errors | `src/components/AdminAllowlistView.tsx` | 239 | `confirmRevokeAdmin` updated `admins.is_active` and `profiles.role` sequentially without rolling back `admins.is_active` if updating `profiles` failed, and directory load failures were only logged to console. | Medium | Fixed | Added rollback restoring `admins.is_active = true` on `profiles` failure and surfaced directory load errors in the UI banner. |
| Static Hosting Email Dispatch & Key Docs | `src/lib/emailjs.ts`, `src/components/NewOrderModal.tsx`, `src/components/HostingGuideModal.tsx` | 312 | Brief invitations always called Express-only `/api/briefs/send-invitation`, crashing with raw HTML parse errors on Cloudflare Pages, and `HostingGuideModal` showed an unusable `sb_publishable_*` key example. | Medium | Fixed | Added direct EmailJS dispatch for brief invitations, graceful static-host detection on `/api/*` HTML/404 fallbacks, and updated hosting docs to require legacy `anon` JWTs. |
| Unbounded Proxy Buffering & Missing Headers | `functions/_supabase/[[path]].js`, `public/_headers` | 135 | The `/_supabase` Pages Function buffered arbitrary request body sizes into Worker memory and lacked `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy` headers on static responses. | Medium | Fixed | Enforced a 55 MiB payload limit (`413 Payload Too Large`) before and after buffering and added hardened security headers to both `public/_headers` and proxy responses. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Privileged Admin APIs | `server.ts` | Validates Supabase Bearer JWTs, blocks service-role tokens as user sessions, requires verified email + active `public.admins` membership, and isolates internal notes/payment refs in `brief_admin_private`. |
| Supabase Proxy Allowlist | `functions/_supabase/[[path]].js` | Restricts forwarding strictly to `gjafmjbsnkkoofxhybky.supabase.co` and allow-listed `/auth/v1/*`, `/rest/v1/*`, `/storage/v1/*`, and `/functions/v1/admin-login` paths while stripping cookies and origin/referer headers. |
| Origin & CORS Enforcement | `server.ts`, `src/lib/allowedOrigins.ts` | Enforces exact HTTPS origin allowlists with `X-Frame-Options: DENY` and rate-limiting across `/api/*` routes. |
| Deliverable Storage Cleanup | `src/context/OrderContext.tsx` | Updates `deliverables` and `brief_data` database records before removing underlying private Storage objects during deliverable deletion. |

## PoC Verification

### 1. Admin Login Password Overwrite & Fallback Bypass

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Verification & Arbitrary Credential Overwrite |
| Impact | Critical |
| Affected File | `server.ts:941` |
| Test Scenario | `POST /api/auth/admin-login` with `{"username":"pressadmin","password":"attacker-chosen-password"}` when upstream Edge Function returns `500`/`404` or throws a connection error. |

#### How It Was Fixed
Removed the entire unauthenticated local fallback handler (including `adminClient.auth.admin.updateUserById`) so `/api/auth/admin-login` acts strictly as a fail-closed proxy to the Supabase `admin-login` Edge Function.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/auth/admin-login` enters `server.ts:941` and validates body object shape and allowed Origin. | Untrusted JSON/origin rejected |
| 2 | Forwards sanitized credentials and PoW/Turnstile fields to `${url}/functions/v1/admin-login` at `server.ts:984`. | Upstream Edge Function invoked |
| 3 | Upstream returns `404`/`500` or throws; handler executes `res.status(upstream.status).json(jsonBody)` or returns `502` at `server.ts:1002-1004`. | **Handled Safely** — No session minted, no password modified |

#### Conclusion
**Fix Verified** - Even when the upstream `admin-login` Edge Function is unavailable or fails, `server.ts` cannot bypass PoW/Turnstile/rate-limits or overwrite an administrator's password.

---

### 2. Client Brief Ownership Mismatch on First-Time Brief Creation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Broken Object-Level Authorization Mapping |
| Impact | High |
| Affected File | `src/context/OrderContext.tsx:1601` |
| Test Scenario | Admin creates a new brief for registered client `client@example.com` whose prior briefs are absent from local state. |

#### How It Was Fixed
Added a `public.profiles` lookup (`ilike('email', normalizedClientEmail).maybeSingle()`) in `OrderContext.createOrder` so the created `briefs.client_id` row binds directly to the client's real UUID rather than falling back to the admin's UID.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Admin submits `NewOrderModal` for `client@example.com`. | Enters `createOrder` |
| 2 | `OrderContext.tsx:1611-1626` queries `public.profiles` by lowercase `clientEmail` and resolves `matchedProfile.id`. | Real client UUID retrieved |
| 3 | `buildNewBriefSupabasePayload` sets `briefInsert.client_id` and `documentData.clientUid` to the client's UUID before `briefs.insert(...)`. | **Handled Safely** — Client owns brief under RLS |

#### Conclusion
**Fix Verified** - First-time briefs for existing portal accounts immediately bind to the client's UID so portal access and messaging RLS operate properly.

---

### 3. Oversized Payload Exhaustion in `/_supabase` Proxy

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unbounded Request Body Buffering |
| Impact | Medium |
| Affected File | `functions/_supabase/[[path]].js:135` |
| Test Scenario | `POST /_supabase/storage/v1/object/deliverables/file.zip` with `Content-Length: 58720256` or a `> 55 MiB` `Uint8Array` body. |

#### How It Was Fixed
Added pre-read `Content-Length` validation and post-buffer `rawBody.byteLength` enforcement capped at `MAX_REQUEST_BODY_BYTES` (55 MiB), returning `413 Payload Too Large` before contacting upstream.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request arrives at `onRequest` (`functions/_supabase/[[path]].js:72`). | Path/method validated |
| 2 | `declaredContentLength > MAX_REQUEST_BODY_BYTES` triggers at lines `136-147` (or `rawBody.byteLength > MAX_REQUEST_BODY_BYTES` at lines `151-159`). | `jsonError(..., 413)` returned |
| 3 | Execution returns immediately without calling `fetch(...)` against Supabase. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Oversized payloads are rejected deterministically with `413` and security headers (`nosniff`, `Referrer-Policy`) before upstream forwarding.
