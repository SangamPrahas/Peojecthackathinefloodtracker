# ReliefMesh AI — Database Schema

Managed by SQLAlchemy ORM (`backend/app/models.py`) and Alembic migrations (`backend/alembic/`).

| Table | Purpose | Key Constraints / Notes |
|---|---|---|
| `users` | Two-role accounts (`admin`, `user`) | Unique `email`, PBKDF2 `pw_hash`, `lang` (`en`/`hi`/`te`), `is_simulated` |
| `responder_profiles` | Skills, organization, verification flag | Unique `user_id` FK → `users.id` |
| `sos` | Citizen/volunteer & simulated requests | `priority_score`, `priority_label`, `triage` JSON, `is_simulated` |
| `sos_photos` | Optional SOS photo uploads | `sha256`, magic-byte validated PNG/JPEG/WebP |
| `inventory` | Depots, hospitals, shelters, NGO stock | `CHECK (quantity >= 0 AND reserved >= 0 AND reserved <= quantity)` |
| `stock_moves` | Ledger of every inventory delta | `inventory_id` FK, `delta`, `reason`, `user_id` |
| `allocations` | Proposed/approved/dispatched stock plans | `sos_id`, `inventory_id`, `explanation` JSON, `approved_by` |
| `vehicles` | Fleet units & capacity | Unique `plate`, `category`, `available`, `is_simulated` |
| `closures` | Road closure circles | `lat`, `lon`, `radius_km`, `verified`, `is_simulated` |
| `hazard_zones` | Operator-drawn hazard polygons | `polygon` JSON `[[lat, lon], ...]`, `kind`, `is_simulated` |
| `missions` | Dispatched delivery missions | `allocation_id`, `vehicle_id`, `responder_id`, `route` JSON |
| `mission_messages` | Team chat messages per mission | `mission_id`, `user_id`, `sender_name`, `body` |
| `evidence` | Delivery photo metadata | `mission_id`, `sha256`, `content_type` |
| `deliveries` | **Immutable** verified delivery records | SQLAlchemy `before_update` / `before_delete` raise `ValueError` |
| `consents` | Per-mission Guardian location consent | Purged/deactivated on mission end |
| `locations` | Responder GPS pings | **Deleted** on mission completion/cancellation |
| `checkins` | Responder `OK`/`HELP` check-ins | `mission_id`, `status` |
| `notifications` | In-app notifications (`en`/`hi`/`te`) | `PENDING → SENT → DELIVERED → READ` |
| `agent_tasks` | Execution log of every agent run | `task_id`, `agent_id`, `confidence`, `evidence`, `warnings`, `duration_ms` |
| `chat_messages` | Per-user assistant conversation history | `role`, `content`, `tools_used` JSON, `basic_mode` |
| `audit` | **Append-only, SHA-256 hash-chained** audit trail | `prev_hash`, `hash`; immutable via ORM listeners |
