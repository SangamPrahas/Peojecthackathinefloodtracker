# ReliefMesh AI — Testing Guide

## 1. Backend Tests (`pytest`)
13 passing tests covering end-to-end two-role workflows, atomic inventory reservation, RBAC, deterministic priority scoring, immutable audit/delivery records, concurrent audit hash-chain serialization, login normalization, rate limiting, simulation isolation, WebSocket + `/api/*` prefix routes, map layers, hazard polygons, weather adapter, responder profiles, team messages, and chatbot permission boundaries.

```bash
cd backend
.venv/bin/python -m pytest -q tests
```

## 2. Frontend Unit & Component Tests (`Vitest` + Testing Library)
3 passing tests covering `AuthGate` (two-role quick-fill buttons + 112 disclaimer), `i18n` (`en`/`hi`/`te`), and `ChatDrawer` role chips / 112 notice.

```bash
cd frontend
npm test
```

## 3. End-to-End Browser Tests (`Playwright`)
2 full browser specs running against the live server (`http://127.0.0.1:8000`):
1. Mobile (`375px`) User Help request with triage tags + Chatbot → Desktop (`1440px`) Admin analysis, approval, and Ravi dispatch → Tablet (`768px`) User Task consent, check-ins, live Delivery Team Chat, and photo proof → Recipient confirmation → Admin completion & valid audit chain check.
2. User Dashboard & Supplies CRUD → Admin Overview telemetry, Quick Guide, `1s Live Sync ON`, Guardian Scan, Weather feed badge, Map style switcher (`Streets`/`Terrain`/`Satellite`), Target Alerts focus, Deliveries, Light/Dark toggle, and Demo simulation (`Start → Step → Reset`).

```bash
cd frontend
npm run build
npm run test:e2e
```
