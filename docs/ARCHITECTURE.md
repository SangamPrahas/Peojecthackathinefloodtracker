# ReliefMesh AI — System Architecture

## Overview
ReliefMesh AI is a full-stack emergency response and humanitarian supply-chain coordination platform with strict human-in-the-loop governance.

```
[ React + Vite + TS + Leaflet + Recharts SPA ]
   │  REST (JWT Bearer) + WebSocket (/ws) + SSE (/chat) + /events polling fallback
   ▼
[ FastAPI Application (backend/app/main.py) ]
   ├── Auth & RBAC (core.py) ────────► 9 roles, PBKDF2-SHA256, JWT access+refresh
   ├── Deterministic Rules (rules.py) ► Priority score, demand rate, fair-share cap
   ├── 10-Agent Swarm (agents.py) ────► Read-only ToolBox, AgentTask log, retries
   ├── AI Chatbot (chatbot.py) ───────► Read-only SSE tool-use loop / basic mode
   ├── Weather Adapter (weather.py) ──► External feed (NOT_CONFIGURED if no key)
   └── Persistence (models.py, db.py) ► SQLAlchemy + Alembic (SQLite / Postgres+PostGIS)
```

## Key Architectural Guarantees
1. **Advisory AI, Human Authority**: Agents (`agents.py`) and the assistant (`chatbot.py`) are strictly read-only. Stock reservations, mission dispatches, and state transitions only occur inside permission-checked FastAPI endpoints after explicit operator or recipient action.
2. **Data Provenance Labelling**: Map layers and responses distinguish `verified`, `user_reported`, `manual`, `external`, and `simulated` records.
3. **Simulation Isolation**: Digital Twin records carry `is_simulated = True` and are filtered out of all live queries and dashboards.
4. **Real-Time Transport**: Primary updates push over authenticated WebSocket (`/ws?token=...`); clients automatically fall back to `/events?since=...` polling and display `REFRESHED` instead of `LIVE`.
5. **Geo Queries**: Uses PostGIS `ST_Distance` when `DATABASE_URL` points to PostgreSQL+PostGIS, and falls back to haversine / ray-casting on SQLite.
