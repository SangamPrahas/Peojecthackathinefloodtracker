# Agent & Assistant Architecture

## 10-Agent Swarm (`backend/app/agents.py`)
Agents are **read-only**: they receive a `ToolBox` limited to their allow-list (`PermissionError` otherwise), return `(output, confidence, evidence, warnings, needs_approval)`, and the `Orchestrator` wraps every run with retries (2), an `AgentTask` log row, and a Pydantic `AgentResult` (`agent_id`, `task_id`, `status`, `input_summary`, `output`, `confidence`, `evidence`, `warnings`, `requires_human_approval`, `fallback`, `created_at`). Persistence of proposals and every state change happens in permission-checked endpoints behind human approval.

| Agent | Tools | Pipeline |
|---|---|---|
| `sos_triage`, `demand_prediction`, `humanitarian_comms`, `verification_audit` | none / DB passed in ctx | `/sos/{id}/orchestrate`, `/missions/{id}/verify` |
| `disaster_intel` | `nearby_sos` (+ `weather.get_weather`) | orchestrate |
| `resource_discovery` | `search_inventory` (PostGIS on Postgres, haversine on SQLite) | orchestrate |
| `fair_allocation` | `open_sos_count` | orchestrate (requires approval) |
| `fleet_coordination` | `vehicles`, `responders`, `last_location` | `/allocations/{id}/dispatch` |
| `route_intelligence` | `closures` | dispatch (never claims "safe") |
| `orchestrator` | n/a | `Orchestrator.plan_sos` |

## Read-Only Role-Scoped Chatbot (`backend/app/chatbot.py`)
- Streams SSE events over `POST /chat`.
- When `ANTHROPIC_API_KEY` is configured, executes an Anthropic Claude tool-use loop with 6 strictly read-only, role-scoped tools (`get_my_sos_status`, `explain_priority`, `search_nearest_resources`, `dashboard_summary`, `list_open_missions`, `explain_allocation`).
- RBAC and ownership checks are enforced in Python inside `execute_tool`, never in prompts. Every tool invocation is logged to the hash-chained `Audit` table.
- When `ANTHROPIC_API_KEY` is unset, falls back to a deterministic rule-based bot and marks replies `(basic mode)`.
