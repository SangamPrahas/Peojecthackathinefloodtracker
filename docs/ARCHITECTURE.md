# ReliefMesh AI — System Architecture

## Overview
ReliefMesh AI is a full-stack emergency response and humanitarian supply-chain coordination platform with strict human-in-the-loop governance and a clean two-role model (`admin` and `user`).

```
[ React + Vite + TS + Leaflet/Google HD + Recharts SPA ]
   │  REST (/api/*, JWT Bearer) + WebSocket (/api/ws) + SSE (/api/chat) + event-diffed 1s sync
   ▼
[ FastAPI Application (backend/app/main.py — mounted at "" and "/api") ]
   ├── Auth & RBAC (core.py) ────────► 2 roles (admin/user), PBKDF2-SHA256, JWT access+refresh
   ├── Deterministic Rules (rules.py) ► Priority score, demand rate, fair-share cap
   ├── Agent Swarm (agents.py) ──────► Read-only ToolBox, AgentTask log, retries
   ├── AI Chatbot (chatbot.py) ──────► Read-only SSE tool-use loop / (Basic mode) fallback
   ├── Weather Adapter (weather.py) ─► 120s TTL cached external feed (NOT_CONFIGURED if no key)
   └── Persistence (models.py, db.py) ► SQLAlchemy + Alembic (SQLite WAL / Postgres+PostGIS)
```

## Key Architectural Guarantees
1. **Advisory AI, Human Authority**: Agents (`agents.py`) and the assistant (`chatbot.py`) are strictly read-only. Stock reservations, mission dispatches, and state transitions only occur inside permission-checked FastAPI endpoints after explicit operator or recipient action.
2. **Data Provenance Labelling**: Map layers and responses distinguish `verified`, `user_reported`, `manual`, `external`, and `simulated` records.
3. **Simulation Isolation**: Digital Twin records carry `is_simulated = True` and are filtered out of all live queries and dashboards.
4. **Low-Lag Real-Time Transport**: Primary updates push over authenticated WebSocket (`/api/ws?token=...`, `250ms` check loop) plus lightweight `/api/events?since=...` checks (`<1ms` in-memory deque) and snapshot-diffed state updates (`prevSnapRef`) to avoid idle re-renders and Leaflet map flicker.
5. **Geo & Map Layering**: Uses PostGIS `ST_Distance` on PostgreSQL+PostGIS and haversine / ray-casting on SQLite. Frontend maps default to OpenStreetMap/OpenTopoMap/Esri (`Streets`/`Terrain`/`Satellite`) with optional **Google HD + Live Traffic** and automatic fallback if billing/auth fails.
6. **Multi-Service Deployment**: Configured for Vercel Services (`vercel.json` routing `/api/(.*)` → FastAPI `backend` and `/(.*)` → Vite `frontend`) as well as Docker Compose and single-process FastAPI static serving.
