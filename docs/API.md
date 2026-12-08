# ReliefMesh AI — API Reference

All protected endpoints require `Authorization: Bearer <access_token>`. Public registration creates `citizen` accounts only.

## Auth & Users
- `POST /auth/register` — Create `citizen` account (rate-limited, Indian phone validation, `en|hi|te`)
- `POST /auth/login` — Obtain access + refresh JWTs
- `POST /auth/refresh` — Rotate access + refresh JWTs
- `GET /me` — Current authenticated user profile
- `GET /admin/users`, `POST /admin/users` — List/provision users (Admin/Command)

## SOS & Triage
- `POST /sos` — Submit citizen/volunteer SOS with 112 disclaimer
- `GET /sos/mine` — Citizen's own SOS requests + linked mission summaries
- `GET /sos?mode=live|simulation` — List SOS requests (Command/NGO/Hospital)
- `GET /sos/{id}` — SOS detail + uploaded photos (owner or Command/NGO/Hospital)
- `POST /sos/{id}/photo`, `GET /sos/{id}/photo/{pid}` — Magic-byte validated image attachment (≤2 MB)
- `POST /sos/{id}/cancel` — Cancel `RECEIVED`/`TRIAGED` SOS
- `POST /sos/{id}/orchestrate` — Run 5-agent swarm (`sos_triage`, `disaster_intel`, `demand_prediction`, `resource_discovery`, `fair_allocation`)

## Inventory, Fleet, Map & Hazards
- `POST /inventory`, `GET /inventory`, `PATCH /inventory/{id}/quantity`, `GET /inventory/{id}/history`, `POST /inventory/{id}/verify`, `GET /inventory/nearest/search`
- `POST /vehicles`, `GET /vehicles`
- `POST /closures`, `GET /closures`
- `GET /hazards`, `POST /hazards` — Operator-drawn polygon hazard zones (`source="manual"`)
- `GET /map/layers?mode=live|simulation` — Unified map layers with `source` and `last_updated` (consented `responders` returned for `command`/`admin` only)
- `GET /weather?lat=&lon=` — External weather observation (`NOT_CONFIGURED` if no API key)

## Allocations, Missions & Team Chat
- `GET /allocations?mode=&status=`
- `POST /allocations/{id}/approve` — Atomic SQL `UPDATE` stock reservation
- `POST /allocations/{id}/reject`
- `POST /allocations/{id}/dispatch` — Runs `FleetCoordination` + `RouteIntelligence`, creates Mission
- `GET /missions?mode=`, `GET /missions/{id}`
- `POST /missions/{id}/transition` — `ACCEPTED → IN_TRANSIT → ARRIVED` (responder) or `CANCELLED`/`FAILED` (command)
- `POST /missions/{id}/evidence`, `GET /missions/{id}/evidence`, `GET /evidence/{eid}/file`
- `POST /missions/{id}/verify`, `POST /missions/{id}/complete`
- `GET /missions/{id}/messages`, `POST /missions/{id}/messages`

## Guardian Safety & Responder Profiles
- `POST /guardian/consent` — Per-mission opt-in/revoke
- `POST /guardian/location` — GPS ping + battery % (requires active consent + active mission)
- `POST /guardian/checkin` — `OK` or `HELP`
- `POST /guardian/sos` — Escalate responder emergency SOS to command
- `GET /guardian/responders` — Active consented responder locations (`LIVE`/`STALE`/`SIMULATED`)
- `POST /guardian/scan` — Raises `missed_checkin` and `connectivity_loss` verification alerts
- `GET/PUT /responders/me/profile`, `GET /responders`, `POST /responders/{uid}/verify`

## Chatbot (SSE)
- `POST /chat` — Server-Sent Events stream (`meta`, `tool`, `token`, `done`) using read-only role-scoped tools or deterministic `(basic mode)` fallback
- `GET /chat/history`, `DELETE /chat/history`

## Digital Twin, Audit, Notifications & Realtime
- `POST /simulation/start|step|pause|resume|reset`, `GET /simulation/log`
- `GET /dashboard?mode=live|simulation`, `GET /agents/tasks`
- `GET /audit`, `GET /audit/verify`
- `GET /notifications`, `POST /notifications/{id}/read`
- `GET /events?since=`, `WS /ws?token=`, `GET /health`
