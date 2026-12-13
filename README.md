# Ledger District

Independent Next.js App Router application built from the owner-approved website HTML. The main visual layout, logo, colors, typography, career proof and service content were preserved. Both visible Dallas–Fort Worth / virtual-services location badges were removed. Service headings now link to individual static pages. The original structured inquiry dialog submits through a bounded, validated server endpoint and offers an explicit email fallback if delivery cannot be confirmed. The approved $150 consultation rate is unchanged; no free consultations or unapproved fixed prices are advertised.

## Local commands (Node 22.15+; Node 24 recommended)

    npm ci
    npm test
    npm run test:providers
    npm run lint
    npm run build
    npm run typecheck
    npm run start -- --hostname 127.0.0.1 --port 3175

Open http://127.0.0.1:3175. The package intentionally does not include installed dependencies. The full production build must pass on the owner's Windows computer before deployment.

## Integrations (not activated)

Copy `.env.example` to `.env.local` only when configuring approved separate Ledger District accounts; keep values private. Do not copy any MDG environment variables or live credentials. Do not deploy a sandbox to a public audience. `LD_PUBLIC_INDEXING` defaults to false. On the approved public deployment, test checkout/scheduling is disabled even if sandbox variables remain set.

- Inquiry: `CONSULTATION_WEBHOOK_URL` must point to an authorized HTTPS receiver (loopback HTTP only for local testing). The receiver must deliver to the independently verified Ledger District business inbox; its HTTP success acknowledges acceptance, not actual email delivery. Configure `CONSULTATION_WEBHOOK_TOKEN` if required. Configure dedicated `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` and `LD_INTEGRATION_NAMESPACE` for bounded rate limits and payment event state.
- Express Services: only enable after owner approves exact prices and scopes, create corresponding Stripe test-mode products/prices/payment links, and set `LD_APPROVED_EXPRESS_CHECKOUTS` to a JSON array of entries with `service`, `priceId`, `paymentLinkId`, `amountCents`. Valid service IDs: `quickbooks-health`, `cash-flow`, `financial-health`, `systems-assessment`. `STRIPE_TEST_SECRET_KEY` and `STRIPE_TEST_WEBHOOK_SECRET` must be test values. Configure test webhook `/api/stripe/webhook` for checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.async_payment_failed and checkout.session.expired. Configure payment-link redirect to the test site's `/checkout/status?session_id={CHECKOUT_SESSION_ID}`. The app rechecks link configuration, line items, amounts and signed events. It does not create payouts or live charges.
- Paid scheduling: configure a dedicated Calendly event for 60 minutes, USD $150. Owner must independently verify the provider really uses Stripe sandbox payments before enabling `LD_CALENDLY_PAID_TEST_VERIFIED=true`; leave false otherwise. If the provider cannot support that test configuration, retain inquiry fallback and do not activate. Set `CALENDLY_API_TOKEN`, `LD_CALENDLY_EVENT_TYPE_ID`, and `CALENDLY_WEBHOOK_SIGNING_KEY`; configure signed webhook `/api/calendly/webhook` for invitee.created and invitee.canceled. Provider-hosted links prevent this site from claiming a confirmed appointment. Payment and booking events are reconciled in shared state. This does not include live booking or live checkout activation.
- Gate 3 test checkout: configure preview-only values from a Stripe test secret: `STRIPE_TEST_SECRET_KEY`, `STRIPE_TEST_WEBHOOK_SECRET`, `LD_DIAGNOSTIC_TEST_PAYMENT_LINK_URL`, `LD_DIAGNOSTIC_TEST_PAYMENT_LINK_ID`, `LD_CONSULTATION_TEST_PAYMENT_LINK_URL`, and `LD_CONSULTATION_TEST_PAYMENT_LINK_ID`. Run `npm run stripe:test-prepare` to reuse or create test-only products and prices for the exact $99 diagnostic and $150 consultation. The script will not use live keys or EXPRESS pricing. Configure Stripe test webhook `/api/stripe/webhook` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`; configure Calendly test webhook `/api/calendly/webhook` for `invitee.created` and `invitee.canceled`. Live activation remains blocked until owner approval.
- `GET /api/availability` exposes only verified test-mode payment links and available booking slots; the website hides the actions when provider configuration is absent. `POST /api/conversion` accepts only named conversion events; no sensitive payload. No tracking scripts from MDG are copied.

Owner alert emails are controlled by `LD_OWNER_EMAIL_ALERTS_ENABLED`. Keep it `false` to pause alerts for readiness checks, service requests, diagnostic payments and live checkout payments. Customer payment confirmations continue to send. Set it to `true` only when owner alerts should resume.

## SEO

Unique metadata, canonicals, Organization/Person/Service/BreadcrumbList JSON-LD, sitemap, robots and static service pages are native Next.js implementations. All public indexable URLs use the new domain. Preview/noindex is the default. Verify production canonical DNS/HTTPS and Search Console/Bing ownership before setting LD_PUBLIC_INDEXING=true; rebuild after configuration. Never include authenticated portal or checkout pages in the sitemap. Independent SEO audit is included outside the application. No ranking guarantees.

## Portal and launch

The secure Ledger District Connect portal is not implemented or active. It remains gated on a selected authentication/database/storage/realtime provider, tenant isolation, MFA, private document access and independent security testing. Do not accept confidential records through the public site. The existing website's approved description accurately identifies the portal as in development. No production deployment, payment, DNS change, email account creation or external provider activation is included in this package.

## Live checkout

The server pins both approved product and price IDs in `lib/live-checkout-config.mjs`. New Checkout Sessions require `LD_LIVE_PAYMENTS_ENABLED=true` and `LD_TEST_CHECKOUTS_ENABLED=false` on Vercel Production, plus the existing Stripe live server key and webhook secret, production Neon writer, inquiry-rate secret, and Resend sender. Leave the live flag false until the owner approves activation.

Apply `db/live-checkout.sql` as the Ledger District Production database owner. The migration reuses the existing CRM and calendar tables and gives `ld_prod_web` only function access to the checkout store. Then apply `db/consultation-availability.sql`: it publishes Executive Consultation openings automatically from the approved weekly hours (America/Chicago; Mon–Thu 9–12 and 1–4, Fri 9–12 and 1–3, Sat 10–12), with 60-minute appointments, 15-minute buffers, two-hour notice and a rolling 30-day window, all mirrored in `lib/consultation-policy.mjs`. To block a time for an owner calendar conflict, set that slot's status to `cancelled`. A verified Stripe event releases an expired reservation or confirms a paid appointment. Review any unresolved hold against Stripe before releasing it.

The live Stripe event destination listens on `/api/stripe/webhook`. The checkout status page and diagnostic access endpoint read confirmed receipts. The signed webhook verifies the Stripe Session, records the payment and CRM receipt, confirms an eligible held appointment, and sends customer confirmations. Owner payment alerts follow `LD_OWNER_EMAIL_ALERTS_ENABLED`. Review payments marked `review` and email retries that exceed the deduplication window. Send virtual meeting joining details after a confirmed appointment.

Run `npm test` and `npm run test:providers` for the application and isolated checkout fixtures.

## Command Center platform (`/platform`)

Client, owner and professional workspaces: cascading registration with deterministic classification,
automated staff handoff (work queue + owner notifications), Compliance360 evidence review and obligation
register, Texas Comptroller public-record lookups, three-signer close control, marketing pipeline, and a
hash-chained audit log. Rules-first; no AI. Closed (`/platform` says "not open yet", the API returns 503)
until every item below is done.

Security model: invitation-only accounts, scrypt passwords, mandatory TOTP on every sign-in with replay
protection, 5-failure lockout, hashed server-side sessions in `__Host-` cookies, a fresh TOTP within
15 minutes for sensitive actions, and Postgres row-level security under the dedicated `ld_platform_web`
role so each request sees only its own organization's or assigned engagements.

Activation (owner):
1. Run `db/checks/payment-readiness.sql` (read-only) in Neon, then apply `db/platform.sql` as the database
   owner after `db/live-checkout.sql`. Rollback: `db/rollback/platform.down.sql`.
2. `ALTER ROLE ld_platform_web LOGIN PASSWORD '<24+ random characters>';`
3. In Vercel production set `LD_PLATFORM_DB_PASSWORD`, `LD_PLATFORM_DATA_KEY` (64 hex characters,
   e.g. `openssl rand -hex 32`; encrypts MFA seeds) and, when issued, `TEXAS_COMPTROLLER_API_KEY`.
   Set `LD_PLATFORM_ENABLED=true` last.
4. `node scripts/platform-bootstrap-owner.mjs <email> "<name>"`, run the printed SQL in Neon and open the
   printed single-use link to set your password and authenticator. Invite everyone else from Team & clients.

The financial rules in `lib/platform/rules.mjs` are a draft: client scores stay withheld and close periods
cannot open until a qualified professional approves them (status `approved`, `approved_by`, `effective_from`).
