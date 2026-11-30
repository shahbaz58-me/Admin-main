# Press Ready Art: Critical Security and Workflow Remediation

## Current critical risks identified from source inspection

1. **Shared client/admin Firestore document:** The client-readable `/briefs/{briefId}` document can contain private admin fields (internal notes and payment verification metadata). Firestore rules cannot hide individual fields from a reader of that document.
2. **Shared Storage bucket + conflicting rules files:** Both app repositories point to the same Firebase project/bucket. Deploying rules from either repository replaces the rules for that resource; do not deploy both independently.
3. **Admin API false-success risk:** The admin app's API helper previously treated a non-JSON HTTP 200 response (e.g., Hosting SPA fallback) as success. Fixed on this branch to require JSON and `success: true`.
4. **Message schema drift:** Client message schema uses `senderUid`, admin schema expects `senderId`. Fixed the normalization mapper on this branch to recognize `senderUid`.
5. **Server port:** Admin server now respects `PORT` rather than hardcoding port 3000.

## Changes made on branch `fix/critical-security-chat-delivery`

- `src/context/OrderContext.tsx`: reject non-JSON and unconfirmed success API responses.
- `server.ts`: honor deployment `PORT`.
- `functions/src/syncMappers.ts`: normalize client `senderUid` into admin `senderId`.

These changes are source changes only. They have not been deployed to Firebase or tested against production data.

## Immediate security design decision

**Do not deploy a replacement Firestore or Storage rules file from either repository in isolation.** Both apps currently share the Firebase project, Firestore database, and bucket. There must be one coordinated ruleset for each resource.

The safer end-state is separate Firebase projects:
- Admin Firebase project: private canonical orders, payment verification, internal notes, original artwork, private files, audit logs.
- Client Firebase project: a client-safe projection only (brief, quote/payment instructions, watermarked proof, client-visible chat/status/revisions, accepted delivery access).
- A server-side bridge/Cloud Function with explicit allowlisted fields, verified identity/ownership, validation, rate limits, idempotency, and audit records.

## Stop-gap field separation (before project migration)

Move internal-only fields out of client-readable `/briefs` documents into an admin-only document, such as `/adminPrivateOrders/{briefId}`, protected by admin-only rules. Migrate the existing internal fields first and update admin UI/API reads/writes. This is not complete separation while both apps still share a Firebase project; it is only a containment step. Ensure the client-readable document no longer includes internal notes, payment verification metadata, private storage paths, original file URLs, or internal audit data.

## Firebase/Gemini review prompt

Paste this prompt into Firebase Studio/Gemini with rules and project files attached:

> Perform a READ-ONLY security audit of this Press Ready Art Firebase project. Do not edit, deploy, delete, or migrate anything. Client and Admin websites currently use the same Firebase project, named database, and Storage bucket. Inspect the actual deployed Firestore rules, Storage rules, Authentication settings, Functions, database configuration, and all paths used by the two applications. Identify client-readable documents containing admin-only fields; rules that allow client writes to status/payment/acceptance; public or bearer-token tracking exposing payment links or file URLs; Storage rules that permit client access to final files before payment and acceptance; cross-client access; message schema mismatches; and rule deployment conflicts between repositories. For every finding, provide exact file/path/line evidence, severity, an exploit scenario, and a safe remediation. Do not claim a rule is deployed or secure unless verified from the Firebase console. Provide a unified ruleset design that accommodates both apps during migration and a separate-project end-state. Preserve existing data and workflows. Output a prioritized test plan for client A/client B/admin, chat, status, payment, proof, revision, acceptance, and final downloads.

## Google AI Studio — Admin website prompt

> Review this Admin Panel source for the Press Ready Art workflow. Make changes only in the code; do not deploy Firebase or alter production data. Preserve the current UI design and existing order history. Make sure client-visible data is never written into private admin-only fields, and do not expose internal notes, payment-verification references, private file paths, original files, admin logs, or admin notifications to the client. Make API operations fail visibly when the server/API is missing, returning SPA HTML, malformed JSON, or an unconfirmed success. Do not treat a non-JSON HTTP 200 as success. Normalize chat messages across the client/admin schema (`senderUid`/`senderId`, `text`/`content`, timestamps, attachments, read receipts) without losing identity or order ID. Ensure messages for the canonical brief collection are mirrored/handled, not just legacy `/orders`. For status updates, payment verification, final delivery, revision resubmission, and acceptance, use validated backend operations with authorization and audit logging; avoid direct client-side writes to privileged fields. Check ownership and payment/acceptance gates before final downloads. Add tests and report changed files, tests, unresolved risks, and any Firebase console actions required. Do not assume the client/admin are separate Firebase projects; flag that shared-resource rules need a coordinated deployment.

## Google AI Studio — Client website prompt

> Review the Press Ready Art client portal. Make code changes only; do not deploy or edit production data. A client must only see their own brief, client-visible messages, status, revision history, quote/payment instructions, watermarked proof, and final files only after verified payment and recorded acceptance. Never show internal admin notes, verification metadata, admin-only activity logs, private file paths, raw originals, or other clients' data. Ensure client identity is verified and every read/write is bound to the authenticated UID or verified email and immutable brief ID. Normalize client chat schema to preserve `senderUid`, sender role, message text, attachment metadata, timestamps, and read receipts. Client acceptance must be an explicit authenticated action; it must not allow changing payment state or arbitrary order status. Revision requests must be validated and tied to the owned brief. Use server-checked authorization for final file access, with temporary signed links where applicable, and do not embed permanent private download URLs in publicly accessible documents. Fail closed on errors. Add tests for two clients, wrong-owner access, chat, revisions, acceptance, payment-unpaid downloads, and accepted/paid downloads. Report exact code changes and Firebase console/deployment steps, but do not deploy.

## Firebase rules change protocol

Before installing any replacement rules:
1. Export/backup current deployed rules and data; record project/database/bucket IDs.
2. Choose a **single coordinated Firestore rules file** and a **single Storage rules file** for the shared resources. Do not independently deploy rules from both repositories.
3. Use the Emulator Suite and automated rules tests for client A, client B, admin, and unauthenticated users.
4. Verify sensitive fields are physically removed from client-readable documents; rules cannot field-mask.
5. Test chat, status, quote, payment verification, proof, revision, acceptance, and file gates.
6. Deploy only after review; keep a rollback copy. Project separation is the recommended long-term architecture.
