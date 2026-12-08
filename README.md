# ReliefMesh AI
Emergency response and supply coordination platform with **two roles only**: `admin` and `user`.

> **Safety:** In immediate danger, call **112**. AI suggestions and chatbot replies are read-only/advisory; Admin approves every allocation and delivery assignment.

## Roles
- **Admin (`admin`)**: Sees everything, runs analysis, approves supplies/allocations, assigns delivery tasks, verifies deliveries, manages demo mode and audit logs.
- **User (`user`)**: Requests help (`Help`), tracks requests (`My Requests`), offers supplies (`Supplies`), and delivers assigned tasks (`Tasks`, shown only when assigned).

Public sign-up creates `user` accounts only. `admin` accounts are created from `.env` or by an existing `admin`.

## Status: Real vs Demo vs Needs API Key

| Feature | Status | Details |
|---|---|---|
| Auth, JWT, 2-role RBAC (`admin` / `user`), rate limiting | ✅ Real & tested | `POST /auth/register`, `/auth/login`, `/admin/users` |
| Help requests, priority scoring, 5-agent analysis | ✅ Real & tested | `POST /sos`, `POST /sos/{id}/orchestrate` |
| Supplies (offer, edit/remove, Admin approve/reject, atomic stock) | ✅ Real & tested | DB CHECK + atomic reservation |
| Delivery assignment (suggested + Admin editable), lifecycle, photo proof | ✅ Real & tested | `GET /allocations/{id}/suggest`, `POST /allocations/{id}/dispatch` |
| Location sharing (per-task consent switch, auto-purge on end, check-ins) | ✅ Real & tested | `POST /guardian/consent|location|checkin|sos|scan` |
| Chatbot (`Ask` button, SSE streaming, read-only role-scoped tools) | ✅ Real (`Basic mode` without key; Claude with `ANTHROPIC_API_KEY`) | `POST /chat` |
| Demo simulation (Telangana flood data flagged `is_simulated=True`) | 🟡 Demo mode | Bannered `DEMO DATA — NOT REAL EMERGENCIES` |
| Alembic migrations & Postgres+PostGIS helper | ✅ Real (SQLite tested; Postgres via Docker Compose) | `backend/alembic/` |
| External APIs: Claude (`ANTHROPIC_API_KEY`), Weather (`WEATHER_API_KEY`), OSRM (`OSRM_URL`) | 🔑 Needs API key / external server | Falls back cleanly when unset |

## Setup & Run (Local)
```bash
# 1. Backend
cd backend
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp ../.env.example .env   # set ADMIN_EMAIL, ADMIN_PASSWORD, JWT_SECRET
.venv/bin/alembic upgrade head
.venv/bin/python seed_demo.py       # 1 Admin, 3 Users, supplies, demo records
.venv/bin/python -m pytest -q tests

# 2. Frontend
cd ../frontend
npm install
npm run build
npm test

# 3. Start unified server (http://localhost:8000, API docs at /docs)
cd ../backend
.venv/bin/uvicorn app.main:app --env-file .env --reload
```

## Demo Walkthrough
1. Sign in as **User** (`user@reliefmesh.local` / `DemoPass123!`) → submit a request on **Help** → ask the **Ask** assistant about your request.
2. Sign in as **Admin** (`admin@reliefmesh.local` / `AdminPass123!`) → open **Requests** → select the request → click **Run analysis** → **Approve** → pick or keep the suggested delivery user & vehicle → **Assign delivery**.
3. Sign in as the assigned User (`ravi@reliefmesh.local` / `DemoPass123!`) → open **Tasks** → turn on **Location** consent → **Accept** → **On the way** → **Arrived** → **Add photo**.
4. Sign in as the requesting **User** → **My Requests** → click **I received it**.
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
