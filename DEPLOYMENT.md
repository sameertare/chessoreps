# Deploying ChessOpreps ($0 Free Stack + Custom Domain)

If cold starts (~30–60s after 15 min idle on the API) are fine, you can run ChessOpreps for **$0/month** with your own domain:

1. **PostgreSQL + `pgvector`**: **Neon Free** ($0/mo, 1 GB, no 30-day expiry) or **Supabase Free** ($0/mo, 500 MB)
2. **FastAPI Backend (`apps/api`)**: **Render Free** (`plan: free` in `render.yaml`, $0/mo)
3. **Next.js Frontend (`apps/web`)**: **Vercel Hobby** ($0/mo, custom domain + SSL included)

---

## 1. Database (Neon Free Recommended for $0 Always-Stored DB)

1. Create a free project on **Neon** (recommended over Render's free Postgres, which expires after 30 days) or **Supabase**.
2. Copy the PostgreSQL connection URI (with `?sslmode=require`).
3. FastAPI automatically runs `apps/api/migrations/001_init.sql`..`004_users_auth.sql` (`pgvector` + HNSW + auth) on first boot, and `db.py` disables server-side prepared statements for PgBouncer compatibility.

---

## 2. Backend API (`apps/api` on Render Free)

Root `render.yaml` is pre-configured with `plan: free`, `rootDir: apps/api`, and `healthCheckPath: /health`.

1. Push this repo to GitHub.
2. In Render, choose **New -> Blueprint** and select the repo (`render.yaml`).
3. Set these environment variables:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Your Neon/Supabase Postgres URI |
| `CHESSOPREPS_AUTH_SECRET` | Auto-generated or strong random secret |
| `CORS_ORIGINS` | `https://yourdomain.com,https://www.yourdomain.com` |
| `CORS_ORIGIN_REGEX` | `https://.*\.vercel\.app` |
| `CHESSOPREPS_COACH_PROVIDER` | `auto` (or `neuro-symbolic` for $0 LLM cost, or `gemini` with `GEMINI_API_KEY`) |
| `GEMINI_API_KEY` | Optional Gemini key |
| `REDIS_URL` | Leave blank ($0; coaching cache still uses Postgres) |

---

## 3. Frontend Web (`apps/web` on Vercel Hobby) + Custom Domain

1. In **Vercel**, import the repo with **Root Directory** = `apps/web` (uses `apps/web/vercel.json` and `apps/web/next.config.ts` COOP/COEP headers for Stockfish WASM).
2. Add environment variable:
   - `NEXT_PUBLIC_API_URL` = your Render API URL (e.g. `https://chessopreps-api.onrender.com`, or `https://api.yourdomain.com` if you add a custom domain in Render)
3. Deploy! During `npm install`, `apps/web/scripts/sync-engines.mjs` automatically populates `public/engines/stockfish-19-lite-single.{js,wasm}` and `public/engines/ort/*` from `node_modules`.
4. **Attach your custom domain in Vercel** (*Project Settings -> Domains*):
   - Apex domain (`yourdomain.com`): add the `A` record shown by Vercel (or `ALIAS`/`ANAME`).
   - `www` subdomain (`www.yourdomain.com`): add the `CNAME` record pointing to `cname.vercel-dns.com` (or the Vercel-provided target).
   - Optional API subdomain (`api.yourdomain.com`): add in Render *Settings -> Custom Domains* with a `CNAME` pointing to your `*.onrender.com` host, and set `NEXT_PUBLIC_API_URL=https://api.yourdomain.com` on Vercel.
5. **Maia-2 ONNX weights (`maia2-rapid.fp16.onnx`, ~41 MB)**: This file is listed in `.gitignore`. Either deploy from local via the Vercel CLI (`vercel --prod` includes local `public/engines/maia2-rapid.fp16.onnx`) or remove `apps/web/public/engines/*.onnx` from `.gitignore` before pushing if using Git-based auto-deploy.
