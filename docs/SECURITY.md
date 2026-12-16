# ReliefMesh AI — Security Model

## Authentication & Passwords
- Passwords hashed with PBKDF2-HMAC-SHA256 (`200,000` iterations, 16-byte random salt).
- Short-lived JWT access tokens (`60m`) and refresh tokens (`7d`) signed with HS256 (`JWT_SECRET`).
- Public `/auth/register` (and `/api/auth/register`) strictly creates `user` accounts; `admin` accounts require `.env` initialization (`ADMIN_EMAIL` / `ADMIN_PASSWORD`) or an existing `admin` calling `POST /admin/users`.
- No API keys or credentials are committed to Git; local dev secrets live only in `.env` and `frontend/.env.local` (both git-ignored).

## Role-Based Access Control (RBAC)
- Enforced server-side on every endpoint via `require(...)` dependencies and ownership checks (`own_or_cmd`, `my_mission`, `s.user_id == u.id`).
- **Chatbot Permission Boundaries**: Enforced in Python inside `chatbot.execute_tool(db, user, ...)`, never delegated to LLM prompt instructions. Users cannot inspect other users' SOS priority, admin dashboard metrics, allocations, or unassigned missions. The assistant has zero write/mutation tools.

## Data Integrity & Privacy
- **Atomic Stock Reservation**: `UPDATE inventory SET reserved = reserved + qty WHERE id = :id AND quantity - reserved >= qty` plus DB `CHECK` constraint prevents race-condition oversubscription.
- **Immutable Audit & Delivery**: `Audit` rows form a concurrency-serialized SHA-256 hash chain verifiable via `GET /audit/verify`. Both `Audit` and `Delivery` block updates/deletes via SQLAlchemy listeners.
- **Location Minimisation**: Guardian GPS tracking requires explicit per-mission consent (`POST /guardian/consent`). All `Location` rows for a mission are deleted when the mission completes, cancels, or fails, and every operator location read logs `location.access` to `Audit`.
- **Upload Safety**: Evidence & SOS photos are capped at 2 MB and validated via magic bytes (`PNG`, `JPEG`, `WebP`) rather than trusting filenames.
- **Rate Limiting**: In-memory sliding-window rate limiter on auth, SOS, and chat endpoints (`RATE_LIMIT_PER_MIN`).
