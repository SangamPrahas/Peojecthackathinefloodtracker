# ReliefMesh AI — Autonomous Emergency Response & Supply Chain Logistics Swarm
PromptWars × NIAT_KKH · PS 02 · *Every request matters. Every resource counts. Every delivery saves time.*

> **Safety:** ReliefMesh AI does not replace India's emergency number **112**. AI output is advisory; every allocation and dispatch requires human approval.

## What exists today (honest status)
Backend vertical slice, **tested end-to-end (9 tests, `pytest`)**. The frontend, PostGIS/Redis, Alembic, and the external-provider adapters are **not built yet** — see the table.

| Area | Status |
|---|---|
| Auth: PBKDF2 hashing, JWT access+refresh, 9 roles, backend RBAC, rate limiting, Indian phone validation | ✅ tested |
| Citizen SOS (10 categories, lifecycle, cancel, tracking, 112 disclaimer) | ✅ tested |
| 10-agent swarm: schemas, tool allow-lists, retries, task log, approval flags, deterministic fallback | ✅ tested (agents are deterministic; see limits) |
| Deterministic priority score + demand estimate + fairness cap | ✅ unit-tested |
| Inventory: CRUD, stock history, low-stock alerts, nearest search, verification, DB CHECK + atomic reservation (no oversubscription) | ✅ tested |
| Allocation → human approval → reservation → dispatch → mission lifecycle → evidence upload (magic-byte validated) → verification → completion → stock decrement | ✅ tested |
| Guardian: per-mission consent, location (LIVE/STALE/SIMULATED), check-ins, HELP escalation, responder SOS, missed check-in scan (verification, not injury claim), location-access audit, purge on completion | ✅ tested |
| Hash-chained append-only audit + `/audit/verify`; immutable Delivery rows | ✅ tested |
| Notifications PENDING→SENT→DELIVERED→READ; en/hi/te templates; external channels stay PENDING (never claimed sent) | ✅ tested (in-app only) |
| Digital twin: Telangana flood simulation, isolated from live data, pause/resume/step/reset/log | ✅ tested (no map animation yet) |
| WebSocket `/ws` (JWT, per-role visibility) + `/events` polling fallback | ✅ basic test |
| Dashboard API (live vs simulation) | ✅ tested |
| **React/TS/Tailwind frontend, Leaflet map, responder mobile UI, analytics charts** | ❌ not started |
| **PostgreSQL+PostGIS, Redis, Alembic migrations** | ❌ SQLAlchemy models run on SQLite/Postgres; distances use haversine, not PostGIS |
| Claude **tool-use** loop | ❌ Claude is only used (optionally) to narrate summaries; agent logic is deterministic |
| Weather/hazard adapters (IMD/CWC/NDMA), FCM/email, OSRM alternatives | ❌ none integrated; OSRM adapter exists but is untested against a live server |
| Hazard zones, geofencing, hospital/shelter layers, route-deviation & connectivity alerts, team chat, responder profiles/skills | ❌ not built |
| Docker, remaining docs (ARCHITECTURE, API, DB schema, SECURITY, TESTING) | ❌ not written |

## Run
```bash
cd backend && pip install -r requirements.txt
cp ../.env.example .env   # set ADMIN_EMAIL / ADMIN_PASSWORD / JWT_SECRET
export $(grep -v '^#' .env | sed 's/ *#.*//' | xargs)
uvicorn app.main:app --reload       # API docs at http://localhost:8000/docs
pytest -q tests                      # 9 tests
```
Public sign-up creates **citizens only**; the admin creates every other role via `POST /admin/users`.

## Demo flow (API)
1. Admin creates `command`, `warehouse_manager`, `responder` users → warehouse manager adds stock → command verifies it → command adds a vehicle.
2. Citizen `POST /sos` → command `POST /sos/{id}/orchestrate` (5 agents, proposals only).
3. Command `POST /allocations/{id}/approve` (atomic reservation) → `/dispatch` (fleet + route agents → mission).
4. Responder: `/guardian/consent`, `/guardian/location`, `/guardian/checkin`, `/missions/{id}/transition` (ACCEPTED→IN_TRANSIT→ARRIVED), `/evidence`.
5. Citizen (recipient) or command `POST /missions/{id}/verify` → command `/complete` → stock decremented, SOS RESOLVED, audit chain valid.
6. Digital twin: `POST /simulation/start`, repeat `POST /simulation/step`, `GET /dashboard?mode=simulation`.

## Known limitations
Routes are straight-line×1.3 estimates unless OSRM is configured, and are always labelled **not verified safe**. Demand is rule-based (no trained model, none claimed). `JWT_SECRET` must be set for multi-process deployments. In-memory event log and rate limiter are single-process.
