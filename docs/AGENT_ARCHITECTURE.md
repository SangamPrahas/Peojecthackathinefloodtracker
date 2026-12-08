# Agent architecture
Agents are **read-only**: they receive a `ToolBox` limited to their allow-list (`PermissionError` otherwise), return `(output, confidence, evidence, warnings, needs_approval)`, and the `Orchestrator` wraps every run with retries (2), an `AgentTask` log row, and a Pydantic `AgentResult` (agent_id, task_id, status, input_summary, output, confidence, evidence, warnings, requires_human_approval, fallback, created_at). Persistence of proposals and every state change happens in permission-checked endpoints behind human approval.

| Agent | Tools | Pipeline |
|---|---|---|
| sos_triage, demand_prediction, humanitarian_comms, verification_audit | none / DB passed in ctx | `/sos/{id}/orchestrate`, `/missions/{id}/verify` |
| disaster_intel | nearby_sos | orchestrate |
| resource_discovery | search_inventory | orchestrate |
| fair_allocation | open_sos_count | orchestrate (requires approval) |
| fleet_coordination | vehicles, responders, last_location | `/allocations/{id}/dispatch` |
| route_intelligence | closures | dispatch (never claims "safe") |
| orchestrator | n/a | `Orchestrator.plan_sos` |

Current implementation is deterministic. `llm.summarize` optionally asks Claude to narrate results; it never decides anything.
