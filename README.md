# NPS Intelligent Service Hub — connected pilot
The existing Networths branded HTML/CSS/JS frontend now uses a Cloudflare Worker API, Supabase database and staff authentication. The former browser-only request workflow is removed. Cloudflare Workers serves the built static assets and API from the same origin.

## Local checks
Node 24 recommended. `npm test` tests the Worker API against mock Supabase responses; `npm run build` copies only public assets into dist. Neither requires secrets or network. To run the actual Worker, install dependencies with `npm install`, create private `.dev.vars` based on `.dev.vars.example`, then `npm run dev`. No deployed database or live email is implied by the local tests.

## Pilot setup (organisation-controlled accounts)
1. Create a free Supabase project for testing. Run `supabase/001_initial.sql` and `supabase/002_seed.sql` once, in order, in SQL Editor. These migrations deny browser database access and expose restricted RPCs only to the service role.
2. Review the seeded proposed services; only after approval, activate individual services with `update public.services set active=true where id='marketing';` and equivalent approved IDs. Add approved FAQs to service_faqs. Never import browser demo records.
3. In Authentication, disable public sign-up and create/invite a nominated staff user. Verify the email, configure secure passwords and recovery. Insert the corresponding Auth user UUID into staff_profiles with role admin or reviewer using SQL Editor. Do not expose database privileged keys.
4. GitHub Actions deploys the pilot branch to the dedicated Cloudflare Worker with a Worker-scoped API token held in encrypted repository secrets. Configure SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY, RATE_LIMIT_SECRET (random >=32 chars), AUTOMATION_TOKEN (random >=32 chars), STAFF_NOTIFICATION_EMAIL as Worker secrets. Do not commit credentials.
5. Keep INTAKE_MODE=off (default) until the backend works. For controlled private staging use Cloudflare Access or an equivalent access restriction around the entire pilot, then change INTAKE_MODE=pilot and redeploy. Pilot screens explicitly ask for fictional information. Do not accept real client data until management approves the published privacy notice, catalogue, retention and production environment. INTAKE_MODE=live is deliberately not the default.
6. Set AI_MODEL to a currently eligible Workers AI chat model and test model responses before launch. Leaving it empty disables actual inference but maintains explicitly labelled guided matching. Model responses are constrained to approved service IDs; the assistant is not an authorised quotation service. Common email/phone identifiers are redacted, not all possible personal information.
7. Paste automation/Code.gs into the NPS-controlled Google Apps Script project. Set API_ORIGIN to the staging Worker origin and AUTOMATION_TOKEN to its private secret in Script Properties. Run processNotifications manually and authorise MailApp; then add a time-driven trigger every 5–10 minutes. Use only controlled test email addresses. Check notification_outbox for sent/failed/uncertain jobs. An uncertain job must be reconciled by staff rather than blindly resent. Do not assume an accepted email was delivered.
8. Run the acceptance checklist below. Promote to production only after security/privacy review, full tests and management approval. Free infrastructure is quota-limited and may pause/fail; don't enable paid upgrades without approval.

## Acceptance checklist
- Verify database migration applied on a real Supabase project; confirm anon/authenticated direct table and RPC access denied.
- Open two separate browser sessions. Submit a fictional request and verify matching reference/record in staff session. Retry same request key and verify one record and two jobs.
- Test reviewer/admin permissions, disabled accounts, role changes, invalid inputs, request assignment and internal notes. Check request_events audit history.
- Confirm actual Workers AI mode with a configured model, valid/invalid goals, quota failure, and graceful fallback. Test prompt injection and PII handling.
- Verify two test emails arrive and failed/uncertain notifications are visible in database. Check actual rate and resource limits. Test backup/restore, retention, privacy and production deployment before real intake.

## Known limitations in this iteration
- Pilot is deployed at https://nps-service-hub.destinykevin005.workers.dev/. SQL migrations and the initial Worker build are verified; live database connection, staff login, AI inference, and email automation must be individually verified before intake opens.
- Admin service/FAQ/staff management is currently via Supabase SQL/dashboard, not in-app CMS. Staff login is password-based with an in-memory token; session expiration requires re-login. MFA/account recovery setup and verification pending.
- Staff records are paged (100 per page); search, counts and CSV export are current-page only. Reviewer can view shared requests; only admins assign and export. No client portal or booking integration. Notification reconciliation is manual in database.
- Rate limiting is DB-backed; configure periodic cleanup for expired rate_buckets. Production abuse protection, global analytics, notification status UI, audit export, secure privacy policy and deployment review remain outstanding.
- No paid subscriptions or provider resources are provisioned by committing this branch.

### Private assistant test with intake closed
With `INTAKE_MODE=off`, sign in as active staff and open AI assistant without refreshing the page. The assistant authenticates the staff session and labels AI inference versus fallback. If no services have been approved, only this protected preview may use the draft catalogue (never public recommendations). Use fictional goals; public request submission stays closed. The configured model is `@cf/meta/llama-3.1-8b-instruct-fp8-fast`; check eligibility and free-tier limits before launch.
