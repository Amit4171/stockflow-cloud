# 19. Go-live checklist and credentials

Detailed documents:

- [../integrations/credentials-checklist.md](../integrations/credentials-checklist.md):
  every account, approval and key, with lead times;
- [../deployment/README.md](../deployment/README.md);
- [../user-guides/billing-and-plans.md](../user-guides/billing-and-plans.md)
  §11.

**Never send passwords or keys in chat or email.** Type them only into Render
> Environment, or (for customer keys) the app's Integrations screen, which
stores them encrypted.

## A. Before the first paying customer

| Done | Item | Gives you |
|---|---|---|
| ☐ | Push the code to your GitHub (from your PC) | the repo Render deploys from |
| ☐ | MongoDB Atlas cluster, **Flex or M10** (M0 has no backups); Network Access allows Render | `MONGO_URI` |
| ☐ | Render account; Blueprint from `render.yaml` (Starter, Singapore) | hosting |
| ☐ | Domain and DNS (for example `app.your-domain.in`) pointed at Render; https on | `APP_URL` (https) |
| ☐ | Encryption key made on your PC and **saved in a password manager** | `ENCRYPTION_KEY` |
| ☐ | Your team's emails for the owner screens | `PLATFORM_ADMINS` |
| ☐ | Business email with SMTP (Zoho, Google Workspace or Brevo), plus SPF and DKIM DNS records | `SMTP_*`, `MAIL_FROM` |
| ☐ | Your GSTIN, legal name and state for invoices | `SELLER_GSTIN`, `SELLER_NAME`, `SELLER_STATE` |
| ☐ | Razorpay account with KYC (PAN, bank, GST certificate, a website with pricing, refund and terms pages) | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` |
| ☐ | Razorpay webhook `https://<app>/api/billing/webhook`: `payment.captured`, `payment.failed`, `order.paid` | `RAZORPAY_WEBHOOK_SECRET` |
| ☐ | Sentry project (optional, recommended) | `SENTRY_DSN` |
| ☐ | Public website: privacy policy, terms, refund policy, contact | needed by Razorpay, Shopify, Amazon, Meta |

## B. Staging run (one day)

| Done | Check |
|---|---|
| ☐ | Second Render service plus its own Atlas database, with `APP_ENV=staging` and `ALLOW_MOCK_PAYMENTS=true` |
| ☐ | `/api/health` is ok; migrations logged `[migrate] ... done` |
| ☐ | Sign up a test company; add a unit, a user, items, a stock import; run PO to GRN, production, transfer, sale and invoice |
| ☐ | Sign out, then sign in again (cookie session); try a second browser |
| ☐ | Pay a plan with the test gateway; check the invoice and the email |
| ☐ | Platform page opens for a `PLATFORM_ADMINS` login; publish a test price book draft, then discard it or keep it |
| ☐ | Run a backup with `scripts/backup.sh`, then **restore it on staging** |
| ☐ | Simulated mode: create a Shopify connection, sync items, place a pretend order, see the reservation |

## C. Production launch

| Done | Step |
|---|---|
| ☐ | Production service with `APP_ENV=production`, `SEED_ON_START=false` and `RUN_MIGRATIONS_ON_START=true`; no `ALLOW_MOCK_PAYMENTS` |
| ☐ | Razorpay **test** keys first: make a ₹1 purchase end to end (checkout, webhook, invoice, email) |
| ☐ | Switch to **live** keys and the live webhook secret |
| ☐ | Send a test email from the Platform page; check that it doesn't land in spam |
| ☐ | First backup taken and copied off the server; daily backup scheduled (your PC's Task Scheduler or cron, or Atlas backups) |
| ☐ | Sentry alert received for a test error (optional) |
| ☐ | First customer onboarded ([section 17](17-user-guides.md) quick start) |

## D. Integrations (when a customer needs them)

| Integration | You need | Lead time |
|---|---|---|
| Tally | a Windows PC with TallyPrime (release 4+) in server mode on port 9000; Node.js 18.17+; outgoing HTTPS; a pilot customer | days |
| Shopify | Partner account and app (`SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`), compliance webhooks, protected customer data level 1, or the customer's own custom app | days to weeks |
| Amazon | SP-API developer registration, app with LWA (`AMAZON_SP_APP_ID`, `AMAZON_LWA_CLIENT_ID`, `AMAZON_LWA_CLIENT_SECRET`) | weeks |
| Flipkart | Seller API app (`FLIPKART_APP_ID`, `FLIPKART_APP_SECRET`; sandbox pair optional) | days to weeks |
| WhatsApp | each customer's own Meta Business account, a WhatsApp number, approved templates | days (template approval) |

Each connection leaves **Pending External Configuration** only after Live
mode and a successful sync with the real account.

## E. Still to do on your side from this project

- Push commits 29-32 of the original `stockflow` repository from your PC.
- Put `stockflow-cloud` in a private GitHub repository, and connect Render to
  it.
