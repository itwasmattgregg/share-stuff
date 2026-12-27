# ShareStuff Deployment Guide

## Fly.io Deployment

This project is configured for deployment on Fly.io with the following setup:

### Prerequisites

1. Install the Fly CLI: `curl -L https://fly.io/install.sh | sh`
2. Sign up for a Fly.io account: `fly auth signup`
3. Login to Fly.io: `fly auth login`
4. Ensure you have Node.js 20+ installed locally (for development)

### Database Setup

This app is configured to use **SQLite** on Fly.io, backed by a **persistent volume** mounted at `/data`.

```bash
# Create a persistent volume for SQLite
fly volumes create data --size 1 --region sjc --app share-stuff
```

### Environment Variables

Set the required environment variables:

```bash
# Set a secure session secret
fly secrets set SESSION_SECRET="your-super-secret-session-key-here"

# Generate a secure session secret (optional - you can use this command)
openssl rand -base64 32

# Set DATABASE_URL to the mounted SQLite file
fly secrets set DATABASE_URL="file:/data/sqlite.db"

# Optional: Cloudflare R2 for item photo uploads
fly secrets set R2_ACCOUNT_ID="your-cloudflare-account-id"
fly secrets set R2_ACCESS_KEY_ID="your-r2-access-key-id"
fly secrets set R2_SECRET_ACCESS_KEY="your-r2-secret-access-key"
fly secrets set R2_BUCKET_NAME="share-stuff-photos"

# Optional: TMDB for DVD/Blu-ray title lookup on Quick Add
fly secrets set TMDB_API_KEY="your-tmdb-api-key"
```

Create an R2 bucket in the Cloudflare dashboard, then create an API token with read/write access to that bucket. Photos are served through authenticated app routes, so the bucket can stay private.

Get a free TMDB API key from [themoviedb.org/settings/api](https://www.themoviedb.org/settings/api). Book ISBN lookup uses Open Library and does not need a key.

### Public origin (`APP_ORIGIN`)

Links in verification, password reset and notification emails are built from `APP_ORIGIN`, never from the incoming request, so a forged `Host` header can't redirect them. `fly.toml` sets it to `https://share-stuff.com`.

Any app deployed from the same `fly.toml` under a different hostname, including staging, must override it. A Fly secret takes precedence over `[env]`:

```bash
fly secrets set APP_ORIGIN="https://share-stuff-staging.fly.dev" --app share-stuff-staging
```

If `APP_ORIGIN` is empty, the request's hostname is used when it is listed in `APP_HOSTNAMES` (comma-separated; falls back to `TURNSTILE_HOSTNAMES`). In production, a request that matches neither fails instead of sending an untrusted link.

### Rate limits

| Form | Per IP + email | Per IP |
| --- | --- | --- |
| Login | 10 per 15 minutes (reset by a successful login) | 50 per 15 minutes |
| Signup, forgot password, resend verification (combined) | 5 per hour | 20 per hour |

Counts are kept in memory (`app/utils/rate-limit.server.ts`), so they reset on every deploy or restart and are not shared between machines. That works because the app runs on one machine; running more would need a shared store.

### Cloudflare Turnstile (signup spam protection)

`/join` requires a successful Turnstile siteverify before creating an account. If `TURNSTILE_SITEKEY`, `TURNSTILE_SECRET` or `TURNSTILE_HOSTNAMES` is missing, the page says signup is temporarily unavailable and the server logs a `[join]` warning once.

1. Widget sitekey is already set in `fly.toml` as `TURNSTILE_SITEKEY` (public).
2. Set the widget secret (never commit it):

```bash
fly secrets set TURNSTILE_SECRET="your-turnstile-secret"
```

3. Production hostnames are in `fly.toml` as `TURNSTILE_HOSTNAMES=share-stuff.com,share-stuff.fly.dev` (do not add `localhost` or `example.com` here).
4. Locally / in CI, `.env.example` uses Cloudflare's [always-pass testing keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) so Cypress and local signup work without a real challenge. Replace those with your real keys only when intentionally testing production widgets.

### Email (Resend)

ShareStuff sends transactional email for **signup verification**, **password reset** and **notifications** (borrow requests, approvals, returns and so on). The app uses [Resend](https://resend.com) via SMTP (no extra npm packages).

#### 1. Create a Resend account

Sign up at [resend.com](https://resend.com). The free tier includes 3,000 emails/month.

#### 2. Verify your sending domain

In the Resend dashboard, go to **Domains → Add domain** and add the domain you want to send from (e.g. `yourdomain.com`). Resend will give you DNS records (SPF, DKIM, etc.) to add at your DNS provider. Wait until the domain shows as verified.

For early testing only, Resend allows sending from `onboarding@resend.dev` to the email address you signed up with—before your domain is verified.

#### 3. Create an API key

Go to **API Keys → Create API Key**. Name it (e.g. `share-stuff-production`) and give it **Sending access**. Copy the key immediately—it starts with `re_` and is only shown once.

#### 4. Set Fly secrets

Use your verified domain in `EMAIL_FROM`:

```bash
fly secrets set \
  RESEND_API_KEY="re_your_api_key_here" \
  EMAIL_FROM="ShareStuff <noreply@yourdomain.com>"
```

Fly redeploys automatically after secrets change.

#### 5. Verify it works

1. Sign up on production with a real email address.
2. Check `fly logs` — you should **not** see `[email] To: ...` console output.
3. Confirm the verification email arrives (check spam if needed).
4. Test **Forgot password** as well.

#### Local development

Add the same values to your local `.env` (see `.env.example`). If neither `RESEND_API_KEY` nor `SMTP_HOST` is set, email links are printed to the terminal instead of sent.

#### Alternative: explicit SMTP env vars

If you prefer to set SMTP credentials directly instead of `RESEND_API_KEY`:

```bash
fly secrets set \
  SMTP_HOST="smtp.resend.com" \
  SMTP_PORT="587" \
  SMTP_SECURE="false" \
  SMTP_USER="resend" \
  SMTP_PASS="re_your_api_key_here" \
  EMAIL_FROM="ShareStuff <noreply@yourdomain.com>"
```

Use port `465` with `SMTP_SECURE="true"` only if port 587 is blocked by your host.

#### Notification emails

These use the same Resend or SMTP settings; there is nothing extra to configure. They go to every user with a verified address who hasn't turned them off under **Profile → Notifications**.

- Links use `APP_ORIGIN`. If it is empty, notification emails are sent without links.
- They add to your email volume, so check your Resend plan's daily and monthly limits.
- Delivery runs in the background and is not retried. Failures are logged with `[notifications]`, and the in-app notification is always kept.
- A staging app running on a copy of production data emails real people. Leave `RESEND_API_KEY` and `SMTP_HOST` unset there.

### Push notifications (optional)

Push is off until all three `VAPID_*` values are set. Until then the option is hidden from the profile page and nothing is sent.

1. Generate a key pair. Do this once per app, and use a separate pair for staging:

```bash
npx web-push generate-vapid-keys
```

2. Set the values:

| Variable | Secret? | Value |
| --- | --- | --- |
| `VAPID_PUBLIC_KEY` | No, browsers receive it. Can go in `fly.toml` under `[env]` | The generated public key |
| `VAPID_PRIVATE_KEY` | **Yes**, never commit it | The generated private key |
| `VAPID_SUBJECT` | No | `mailto:` address the push services can contact |

```bash
fly secrets set \
  VAPID_PUBLIC_KEY="your-public-key" \
  VAPID_PRIVATE_KEY="your-private-key" \
  VAPID_SUBJECT="mailto:you@yourdomain.com"
```

3. Open **Profile → Notifications**, choose **Enable push notifications on this device**, and have someone request one of your items.

Keep the key pair: replacing it stops push on every device until each person enables it again. On iPhone and iPad, push needs iOS 16.4 or later and ShareStuff added to the Home Screen. Failures are logged with `[push]`.

### Deployment

1. **First deployment:**

   ```bash
   fly deploy
   ```

2. **Run database migrations:**

   ```bash
   # Migrations run automatically when the machine starts (start.sh)
   # If you need to run them manually:
   fly ssh console -C "npx prisma migrate deploy"
   ```

   Don't run the seed script in production: it creates a verified account with a publicly known password.

3. **Open your app:**

   ```bash
   fly open
   ```

### Configuration Details

The `fly.toml` file includes:

- **App name**: `share-stuff`
- **Primary region**: San Jose, California (`sjc`)
- **Port**: 8080 (internal)
- **Memory**: 1GB RAM
- **CPU**: 1 shared CPU
- **Auto-scaling**: One Machine kept running (`min_machines_running = 1`); extras can stop when idle
- **Health checks**: `/healthcheck` with a 60s startup grace period (migrate runs on boot because the SQLite volume is only on the app Machine)
- **HTTPS**: Force enabled
- **Release command**: Runs `prisma migrate deploy` before the release; the migrations that count run on boot, where the volume is attached

### Monitoring

- View logs: `fly logs`
- SSH into app: `fly ssh console`
- Check status: `fly status`
- Scale app: `fly scale memory 2048`. Keep a single machine: the SQLite volume and the rate limits are per machine

### Security Notes

- The `robots.txt` file blocks all search engines from indexing your site
- Environment variables are encrypted using Fly secrets
- HTTPS is enforced for all connections
- Database connections are secured with connection strings

### Troubleshooting

- If deployment fails, check logs: `fly logs`
- If database connection fails, verify `DATABASE_URL` secret
- If health checks fail, ensure the `/healthcheck` route is working
- For intermittent **"App is not listening to the expected port" / 502** errors:
  - Confirm `HOST=0.0.0.0` and `PORT=8080` match `internal_port`
  - Cold starts need time for Prisma migrate (SQLite volume) before bind — grace period is 60s
  - Keep `min_machines_running = 1` so the Machine is not stopped between requests
  - Check logs around the failure for swap/migrate errors before `remix-serve` starts
- For performance issues, give the machine more memory or CPU (`fly scale memory`, `fly scale vm`) rather than adding machines
