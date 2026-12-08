# ReliefMesh AI — Testing Guide

## 1. Backend Tests (`pytest`)
Covers end-to-end workflows, atomic inventory reservation, RBAC, deterministic priority scoring, immutable audit/delivery records, rate limiting, simulation isolation, WebSocket + polling, map layers, hazard polygons, weather adapter, responder profiles, team messages, and chatbot permission boundaries.

```bash
cd backend
.venv/bin/python -m pytest -q tests
```

## 2. Frontend Unit & Component Tests (`Vitest` + Testing Library)
Covers AuthGate, i18n (`en`/`hi`/`te`), and ChatDrawer role chips / 112 notice.

```bash
cd frontend
npm test
```

## 3. End-to-End Browser Tests (`Playwright`)
Runs the full lifecycle against the live server (`http://127.0.0.1:8000`):
Citizen SOS + Chatbot → Command 5-agent orchestrate → Approve & Reserve → Dispatch → Responder consent/check-in/arrived/evidence upload → Citizen verify → Command complete + Audit hash-chain verify, plus responsive screenshots at `375px`, `768px`, and `1440px`.

```bash
cd frontend
npm run test:e2e
```
