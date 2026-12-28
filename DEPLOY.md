# Deploying RitualFlow (GitHub → Cloudflare Workers + D1)

RitualFlow deploys automatically from GitHub via **Cloudflare Workers Builds**, using a serverless D1 SQLite database and Workers Static Assets. No server to manage, no Docker, no persistent disk volume, and free-tier friendly for personal / small-group use.

## Setup for a new Cloudflare account
1. Create a D1 database:
   ```bash
   npx wrangler d1 create ritualflow-db
   ```
2. Put the printed `database_id` into `wrangler.jsonc`.
3. Apply the schema (`migrations/0001_init.sql`):
   ```bash
   npm run cf:db:init
   ```
4. In **Cloudflare Dashboard → Workers & Pages → Create**, connect your GitHub repository.
5. Set the Worker **Name** to **`ritualflow`** (must match `"name"` in `wrangler.jsonc`).
6. Leave **Build command** blank, keep **Deploy command** as `npx wrangler deploy`, and set build env var **`SKIP_DEPENDENCY_INSTALL=true`** (the Worker has zero npm runtime dependencies).
7. Click **Save and Deploy**. Every future push to `main` deploys automatically.

*(Optional manual CLI fallback: `npx wrangler login && npm run cf:deploy`.)*

## Moving local Node data over (optional)
Because the local Node server uses `scrypt` password hashes and Cloudflare Workers uses Web Crypto `PBKDF2`, migrate via JSON:
1. Run `npm start` locally, sign in, open **Time Machine → Export JSON**.
2. Open your deployed Workers URL, create your account, and click **Time Machine → Import JSON**.

## Configuration notes
- **Multi-user signups:** `ALLOW_REGISTRATION = "true"` is set in `wrangler.jsonc` so new users can create their own isolated profiles (rate-limited to 10 signups per IP per 15 min in D1). Set it to `"false"` and push to close signups.
- **Observability:** Workers Logs (100% sampling), Traces (5% sampling), and Issues are enabled in `wrangler.jsonc`, with structured JSON error logging in `worker/index.js`.
- **Local Node/Express server:** Still works via `npm start` (uses `data/ritualflow.db`).
- **Schema updates later:** Add/update SQL under `migrations/` and run `npm run cf:db:init` (or `npx wrangler d1 migrations apply ritualflow-db --remote`).
