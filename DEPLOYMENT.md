# Deploying ChessOpreps (All on Vercel $0 Stack + `preps.openfilechess.app`)

This setup hosts **both** the Next.js frontend (`apps/web`) and the FastAPI backend (`apps/api`) in one Vercel project using **Vercel Services (Beta)**, backed by **Neon Postgres (`pgvector`)** from the Vercel Marketplace — keeping `openfilechess.app` untouched while serving ChessOpreps at **`https://preps.openfilechess.app`**.

---

## 1. Architecture (Root `vercel.json`)

- `frontend` (`apps/web`, Next.js + Stockfish 19 WASM + Maia-2 ONNX + COOP/COEP headers)
- `backend` (`apps/api`, FastAPI `app/main.py`)
- Traffic routing:
  - `/api/(.*)` and `/health` → `backend`
  - `/(.*)` → `frontend`

---

## 2. Database (Neon Postgres via Vercel Marketplace, $0/mo)

1. In your Vercel **chessopreps** project, open **Storage → Connect Store / Browse Marketplace → Neon** (free tier: 1 GB storage, `pgvector` included) so `DATABASE_URL` is injected automatically.
2. On first request/cold start, FastAPI automatically applies `apps/api/migrations/001_init.sql`–`004_users_auth.sql`.

---

## 3. Environment Variables on Vercel

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Injected automatically by Neon Marketplace integration |
| `CHESSOPREPS_AUTH_SECRET` | Strong random secret |
| `CORS_ORIGINS` | `https://preps.openfilechess.app` |
| `CORS_ORIGIN_REGEX` | `https://.*\.vercel\.app` |
| `CHESSOPREPS_COACH_PROVIDER` | `auto` (or `neuro-symbolic` for $0 LLM cost; add `GEMINI_API_KEY` if desired) |
| `NEXT_PUBLIC_API_URL` | Empty / unset (frontend calls same-origin `/api/*` automatically) |

---

## 4. Cloudflare DNS for `preps.openfilechess.app`

In Cloudflare DNS for `openfilechess.app`, add the `CNAME` record for `preps` pointing to the Vercel DNS target shown in **Vercel Project → Settings → Domains** (leaving your root `openfilechess.app` records untouched). Use **DNS only** (grey cloud) or Full (strict) SSL so Vercel issues and renews SSL cleanly.

---

## 5. Maia-2 ONNX Model (`maia2-rapid.fp16.onnx`, ~42.5 MB)

Because `apps/web/public/engines/*.onnx` is in `.gitignore`, either:
- Deploy from local with `vercel --prod` (uploads local `apps/web/public/engines/maia2-rapid.fp16.onnx`), **or**
- Remove `apps/web/public/engines/*.onnx` from `.gitignore` before pushing if deploying via GitHub.
