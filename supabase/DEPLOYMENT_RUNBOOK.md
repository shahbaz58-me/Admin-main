# Admin Panel Supabase Migration & Edge Function Runbook

**Target Supabase Project:** `gjafmjbsnkkoofxhybky`  
**Important:** Do NOT run production SQL or deploy Edge Functions without explicit approval.

---

## 1. Migration Plan for Missing `admin_get_my_profile()` RPC (SEC-02)

### Root Cause
`POST /rest/v1/rpc/admin_get_my_profile` currently returns HTTP `404` (`PGRST202`) on live Supabase because migration `20261202200000_harden_admin_auth_rpc_workflow_and_isolation.sql` (and `20261202210000_audit_fix_rls_notifications_briefs_messages_and_admins.sql`) have not been applied to the live database.

### Pre-Flight Dependency Check (Confirmed Safe)
1. `public.set_updated_at()` exists from `20261201180000` / `20261201220000`.
2. `public.admins` uses `user_id` as primary key (`email`, `username`, `role`, `is_active`).
3. Existing admin account (`txrespect6@gmail.com` / `PressAdmin`) already passes `is_admin()`, meaning `auth.users`, `public.profiles`, and `public.admins` have matching verified emails.
4. `admins_role_allowed_chk` is added with `NOT VALID` so existing rows never block schema application.
5. `REVOKE ALL ON FUNCTION public.admin_get_my_profile() FROM PUBLIC, anon;` and `GRANT EXECUTE ... TO authenticated, service_role;` restrict access strictly to authenticated sessions.

### Safe Execution Steps (After Approval)
1. **Take a pre-migration verification snapshot (read-only SQL):**
   ```sql
   SELECT p.id, p.email, p.role, a.user_id, a.username, a.role AS admin_role, a.is_active, a.email AS admin_email
   FROM public.profiles p
   JOIN public.admins a ON a.user_id = p.id;
   ```
2. **Apply pending migrations in chronological order via Supabase CLI (`supabase db push`) or SQL Editor inside a transaction:**
   - `supabase/migrations/20261202200000_harden_admin_auth_rpc_workflow_and_isolation.sql`
   - `supabase/migrations/20261202210000_audit_fix_rls_notifications_briefs_messages_and_admins.sql`
3. **Reload PostgREST schema cache immediately:**
   ```sql
   NOTIFY pgrst, 'reload schema';
   ```
4. **Post-Application Verification:**
   - Confirm function exists and grants are accurate:
     ```sql
     SELECT proname, prosecdef, proconfig
     FROM pg_proc
     WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('admin_get_my_profile', 'is_admin', 'is_superadmin', 'admin_resolve_login_target');
     ```
   - Test `POST /rest/v1/rpc/admin_get_my_profile` with:
     - **Active admin Bearer JWT:** Expect HTTP `200` returning `[{ id, username: 'PressAdmin', role }]`.
     - **Client Bearer JWT:** Expect HTTP `200` returning `[]` (empty array).
     - **Anon key without JWT:** Expect HTTP `401` / `403` permission denied.
5. **Follow-up cleanup:** Once verified in production, the `PGRST202` temporary warning fallback in `src/context/AuthContext.tsx` can be removed if desired.

---

## 2. Edge Function Environment Variables & Deployment (`admin-login`)

Configure secrets in **Supabase Dashboard -> Edge Functions -> Secrets** (or `supabase secrets set`):

| Variable | Required | Description |
| --- | --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes (auto-managed by Supabase) | Service role key for server-side rate limiting and `admin_resolve_login_target`. |
| `ADMIN_ALLOWED_ORIGINS` | Recommended | Comma-separated exact HTTPS origins permitted by CORS (no `*` wildcards). Defaults already include `https://pressreadyart.com`, `https://www.pressreadyart.com`, `https://admin.pressreadyart.com`. |
| `ADMIN_PREVIEW_ORIGINS` | Optional | Comma-separated exact deployment preview origins (e.g. Cloud Run preview URLs). |
| `ADMIN_PANEL_ORIGIN` | Optional | Single explicit Admin Panel origin URL. |
| `ADMIN_ENVIRONMENT` | Optional (`production` default) | Set to `development` only on staging/local Edge environments to allow `http://localhost:3000`. |
| `TURNSTILE_SECRET_KEY` | Optional | Enables Cloudflare Turnstile verification instead of PoW fallback. |
| `ADMIN_LOGIN_CHALLENGE_SECRET` | Optional | Dedicated HMAC secret for signing single-use PoW login challenges. |

Deploy Edge Function after approval:
```bash
supabase functions deploy admin-login --project-ref gjafmjbsnkkoofxhybky
```
