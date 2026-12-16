# ReliefMesh AI
Emergency response and supply coordination platform with **two roles only**: `admin` and `user`.

> **Safety:** In immediate danger, call **112**. AI suggestions and chatbot replies are read-only/advisory; Admin approves every allocation and delivery assignment.

## Roles
- **Admin (`admin`)**: Sees everything, runs multi-agent analysis, approves supplies/allocations, assigns delivery tasks, monitors Guardian safety & target alerts, verifies deliveries, manages demo simulation and hash-chained audit logs.
- **User (`user`)**: Requests help (`Help` with map pin, triage tags & photo), tracks delivery steppers (`My Requests`), offers supplies (`Supplies`), and delivers assigned tasks (`Tasks` with opt-in GPS consent, proof upload, check-ins, and live Team Chat when assigned).

Public sign-up creates `user` accounts only. `admin` accounts are created from `.env` or by an existing `admin`.

## Status: Real vs Demo vs Needs API Key

| Feature | Status | Details |
|---|---|---|
| Auth, JWT, 2-role RBAC (`admin` / `user`), rate limiting | ✅ Real & tested | `POST /api/auth/register`, `/api/auth/login`, `/api/admin/users` |
| Executive Light-first UI, 3-step Quick Guide, Split Vite bundles | ✅ Real & tested | Light/Dark theme toggle, `en`/`hi`/`te` i18n, chunked Vite build |
| Help requests, triage flags, priority scoring, 5-agent analysis | ✅ Real & tested | `POST /api/sos`, `POST /api/sos/{id}/orchestrate` |
| Tactical Maps (`Streets`/`Terrain`/`Satellite`), Target Alerts, Nearest Depot Link | ✅ Real & tested | OpenStreetMap/OpenTopoMap/Esri + optional Google HD (`VITE_GOOGLE_MAPS_API_KEY`) |
| 1-second event-diffed live telemetry + WebSocket (`250ms` push loop) | ✅ Real & tested | `WS /api/ws`, `GET /api/events?since=`, SQLite WAL + payload diffing |
| Supplies (offer, edit/remove, Admin approve/reject, atomic stock) | ✅ Real & tested | DB CHECK + atomic reservation |
| Delivery assignment, lifecycle, photo proof, Team Chat | ✅ Real & tested | `GET /api/allocations/{id}/suggest`, `POST /api/allocations/{id}/dispatch`, `/missions/{id}/messages` |
| Location sharing (per-task consent, auto-purge on end, Guardian Scan) | ✅ Real & tested | `POST /api/guardian/consent|location|checkin|sos|scan` |
| Chatbot (`Ask` drawer, SSE streaming, read-only role-scoped tools) | ✅ Real (`(Basic mode)` without key; Claude with `ANTHROPIC_API_KEY`) | `POST /api/chat` |
| Demo simulation (Telangana flood data flagged `is_simulated=True`) | 🟡 Demo mode | Bannered `DEMO DATA — NOT REAL EMERGENCIES` |
| Alembic migrations & Postgres+PostGIS helper | ✅ Real | SQLite WAL locally; Postgres+PostGIS via `DATABASE_URL` |
| External APIs: Claude (`ANTHROPIC_API_KEY`), Weather (`WEATHER_API_KEY`), OSRM (`OSRM_URL`), Google Maps (`VITE_GOOGLE_MAPS_API_KEY`) | 🔑 Optional API keys | Automatic deterministic/OSM fallback when unset |

## Setup & Run (Local)
```bash
# 1. Backend
cd backend
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp ../.env.example .env   # set ADMIN_EMAIL, ADMIN_PASSWORD, JWT_SECRET
.venv/bin/alembic upgrade head
.venv/bin/python -m pytest -q tests

# 2. Frontend
cd ../frontend
npm install
# Optional: echo "VITE_GOOGLE_MAPS_API_KEY=your_key" > .env.local
npm run build
npm test

# 3. Start unified server (http://localhost:8000, API docs at /docs)
cd ../backend
.venv/bin/uvicorn app.main:app --env-file .env --reload
```

## Deploy on Vercel (Multi-Service Monorepo)
Configured via root [vercel.json](vercel.json) using Vercel Services:
- `frontend`: Vite SPA (`frontend/`, mounted at `/(.*)`) calling relative `/api/...` routes.
- `backend`: FastAPI (`backend/`, entrypoint `app.main:app`, mounted at `/api/(.*)`).

Set these **Environment Variables** in your Vercel Project:
- **Required**: `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DATABASE_URL` (PostgreSQL/PostGIS recommended for persistent storage; without it, `/tmp/reliefmesh.db` SQLite is ephemeral per serverless instance)
- **Optional**: `ANTHROPIC_API_KEY`, `CLAUDE_MODEL`, `WEATHER_API_KEY`, `OSRM_URL`, `RATE_LIMIT_PER_MIN`, `CORS_ORIGINS`, `VITE_GOOGLE_MAPS_API_KEY` (requires Billing + Maps JS API enabled in Google Cloud Console; otherwise automatically falls back to OpenStreetMap)

## Demo Walkthrough
1. Sign in as **User** (`user@reliefmesh.local` / `DemoPass123!`, or Sign Up) → use **Quick Guide** or **Help** to submit a request with location pin and medical/vulnerable tags → ask **Ask** about your request.
2. Sign in as **Admin** (`admin@reliefmesh.local` / `AdminPass123!`) → review **Overview** (`Target Alerts`, sector map, charts, audit status) → click **Requests** → **Run analysis** → **Approve** → pick or keep suggested driver/vehicle → **Assign delivery**.
3. Sign in as assigned **User** → open **Tasks** → enable **Location** consent → **Accept** → **On the way** → **Arrived** → send **Delivery Team Chat** update → **Add photo**.
4. Sign in as requesting **User** → **My Requests** → confirm **I received it**.
5. Sign in as **Admin** → **Deliveries** → **Complete** → open **Settings** to confirm **Chain valid**.

## Docker Compose
```bash
cp .env.example backend/.env
docker compose up --build
```
Frontend: `http://localhost:3000` · Backend API: `http://localhost:8000/docs`

## Documentation
- [Architecture](docs/ARCHITECTURE.md)
- [API Reference](docs/API.md)
- [Database Schema](docs/DATABASE_SCHEMA.md)
- [Agent & Chatbot Architecture](docs/AGENT_ARCHITECTURE.md)
- [Security](docs/SECURITY.md)
- [Testing](docs/TESTING.md)
