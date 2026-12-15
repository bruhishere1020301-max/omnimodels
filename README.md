# OmniModels

Public self-service portal for **9router**:
- Visitors click **Get API Key** to mint their own `sk-...` key (rate-limited per IP; admin password never leaves the server)
- Built-in **AI Image Studio** (`/v1/images/generations`) & **Chat Tester** (`/v1/chat/completions`)
- Clean model catalog (no `:free`, `[1m]`, or vendor prefixes)
- Gemini-style **"Credits over — top up or switch model"** status banners

## Deploy on blitz.cloud / Northflank

1. Deploy `9router` (`decolua/9router:0.6.1` or `latest`) with `INITIAL_PASSWORD` and `NINE_ROUTER_PASSWORD` set.
2. Deploy **OmniModels** from GitHub (`Node.js`, start command `node server.js`, port `3000`).
3. Set these **Environment Variables** on OmniModels:
   - `NINE_ROUTER_URL` — your 9router URL (e.g. `https://9router.yourname.prod.page`)
   - `NINE_ROUTER_PASSWORD` — the dashboard password you set on 9router
   - `PORT=3000`
   - Optional: `PORTAL_INVITE_CODE` (require an invite code), `KEY_COOLDOWN_SEC=60`, `KEY_MAX_PER_HOUR=3`
4. Keep **OmniModels** on `Anyone with the link` — it only hands out keys via `/api/get-key` and never exposes your admin password.
5. **Verified-working filter (on by default):** if `working-models.json` sits next to `server.js`, the model picker only shows those verified-live models (47 models / 17 providers as of the last sweep). Override the path with `OMNIMODELS_WORKING_FILE=./working-models.json`; delete the file to show the full 9router catalog.

