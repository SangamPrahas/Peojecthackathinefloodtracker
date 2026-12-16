# ReliefMesh AI — API Reference

All endpoints are mounted at both `/` and `/api` (used by Vite dev proxy and Vercel Services). Protected endpoints require `Authorization: Bearer <access_token>`. Public registration creates `user` accounts only.

## Auth & Users
- `POST /api/auth/register` — Create `user` account (rate-limited, optional Indian phone validation, `en|hi|te`)
- `POST /api/auth/login` — Obtain access + refresh JWTs (case/whitespace-trimmed email)
- `POST /api/auth/refresh` — Rotate access + refresh JWTs
- `GET /api/me` — Current authenticated user profile
- `GET /api/admin/users`, `POST /api/admin/users` — List/provision `admin` or `user` accounts (`admin` only)

## SOS & Triage
- `POST /api/sos` — Submit help request (`category`, `description`, `lat`, `lon`, `people`, `medical`, `vulnerable`, `isolated`) with 112 disclaimer
- `GET /api/sos/mine` — Current user's SOS requests + linked delivery summaries
- `GET /api/sos?mode=live|simulation` — List SOS requests (`admin`)
- `GET /api/sos/{id}` — SOS detail + uploaded photos (owner or `admin`)
- `POST /api/sos/{id}/photo`, `GET /api/sos/{id}/photo/{pid}` — Magic-byte validated image attachment (≤2 MB)
- `POST /api/sos/{id}/cancel` — Cancel `RECEIVED`/`TRIAGED` SOS
- `POST /api/sos/{id}/orchestrate` — Run advisory triage & supply planning agents

## Inventory, Fleet, Map & Hazards
- `POST /api/inventory`, `GET /api/inventory`, `PATCH /api/inventory/{id}`, `DELETE /api/inventory/{id}`, `PATCH /api/inventory/{id}/quantity`, `GET /api/inventory/{id}/history`, `POST /api/inventory/{id}/verify`, `POST /api/inventory/{id}/reject`, `GET /api/inventory/nearest/search`
- `POST /api/vehicles`, `GET /api/vehicles`
- `POST /api/closures`, `GET /api/closures`
- `GET /api/hazards`, `POST /api/hazards` — Operator-drawn polygon hazard zones (`source="manual"`)
- `GET /api/map/layers?mode=live|simulation` — Unified map layers with `source` and `last_updated` (consented `responders` returned for `admin` only)
- `GET /api/weather?lat=&lon=` — 120s-cached external weather observation (`NOT_CONFIGURED` if no API key)

## Allocations, Missions & Team Chat
- `GET /api/allocations?mode=&status=`
- `POST /api/allocations/{id}/approve` — Atomic SQL `UPDATE` stock reservation
- `POST /api/allocations/{id}/reject`
- `GET /api/allocations/{id}/suggest`, `POST /api/allocations/{id}/dispatch` — Suggests & creates Delivery Task
- `GET /api/missions?mode=`, `GET /api/missions/{id}`
- `POST /api/missions/{id}/transition` — `ACCEPTED → IN_TRANSIT → ARRIVED` (assigned user) or `CANCELLED`/`FAILED` (`admin`)
- `POST /api/missions/{id}/evidence`, `GET /api/missions/{id}/evidence`, `GET /api/evidence/{eid}/file`
- `POST /api/missions/{id}/verify`, `POST /api/missions/{id}/complete`
- `GET /api/missions/{id}/messages`, `POST /api/missions/{id}/messages` — Delivery Team Chat

## Guardian Safety & Responder Profiles
- `POST /api/guardian/consent` — Per-task GPS opt-in/revoke
- `POST /api/guardian/location` — GPS ping + battery % (requires active consent + active mission)
- `POST /api/guardian/checkin` — `OK` or `HELP`
- `POST /api/guardian/sos` — Escalate emergency SOS to admin
- `GET /api/guardian/responders` — Active consented locations (`LIVE`/`STALE`/`SIMULATED`)
- `POST /api/guardian/scan` — Raises `missed_checkin` and `connectivity_loss` alerts
- `GET/PUT /api/responders/me/profile`, `GET /api/responders`, `POST /api/responders/{uid}/verify`

## Chatbot (SSE)
- `POST /api/chat` — Server-Sent Events stream (`meta`, `tool`, `token`, `done`) using read-only role-scoped tools or deterministic `(Basic mode)` fallback
- `GET /api/chat/history`, `DELETE /api/chat/history`

## Digital Twin, Audit, Notifications & Realtime
- `POST /api/simulation/start|step|pause|resume|reset`, `GET /api/simulation/log`
- `GET /api/dashboard?mode=live|simulation`, `GET /api/agents/tasks`
- `GET /api/audit`, `GET /api/audit/verify`
- `GET /api/notifications`, `POST /api/notifications/{id}/read`
- `GET /api/events?since=`, `WS /api/ws?token=`, `GET /api/health`
