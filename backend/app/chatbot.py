"""Read-only, role-scoped ReliefMesh AI assistant with Anthropic Claude tool-use loop
and deterministic rule-based fallback ("basic mode"). Never mutates state.
"""
import json
import os
import re
from typing import Any, Generator

from sqlalchemy.orm import Session

from . import agents as ag, models as m, rules
from .core import COMMAND, audit

DISCLAIMER_112 = {
    "en": "Call 112 for immediate danger.",
    "hi": "तत्काल खतरे के लिए 112 पर कॉल करें।",
    "te": "తక్షణ ప్రమాదం ఉంటే 112కు కాల్ చేయండి.",
}

SYSTEM_PROMPT = """You are the ReliefMesh AI Assistant.
Rules you MUST follow:
1. Reply in the user's preferred language ({lang_name}, code={lang}).
2. Always include "{call_112}" when discussing any emergency or SOS situation.
3. You are strictly READ-ONLY. You can NEVER approve allocations, dispatch vehicles, reserve stock, cancel requests, or modify data. If the user asks to perform an action, explain the exact UI step and which screen/role is required.
4. Only state facts returned by your read-only tools. Never invent SOS IDs, stock counts, ETAs, weather alerts, or locations. If a tool returns nothing or an empty list, say "I don't know" (or the localized equivalent) and suggest what to check.
5. Clearly label simulated records as [SIMULATED — NOT LIVE DATA].
6. Keep responses clear, calm, concise, and helpful under stress."""

LANG_NAMES = {"en": "English", "hi": "Hindi", "te": "Telugu"}

TOOL_SPECS = [
    {
        "name": "get_my_sos_status",
        "description": "Get the current user's own submitted SOS requests, priority, and delivery status.",
        "input_schema": {"type": "object", "properties": {}, "required": []},
    },
    {
        "name": "explain_priority",
        "description": "Explain how priority score and triage breakdown were calculated for a specific SOS ID. Citizens may only inspect their own SOS.",
        "input_schema": {
            "type": "object",
            "properties": {"sos_id": {"type": "integer", "description": "Numeric SOS ID"}},
            "required": ["sos_id"],
        },
    },
    {
        "name": "search_nearest_resources",
        "description": "Search verified unreserved relief inventory nearest to coordinates for a resource category (water, food, medicine, firstaid, shelter, blanket).",
        "input_schema": {
            "type": "object",
            "properties": {
                "category": {"type": "string"},
                "lat": {"type": "number"},
                "lon": {"type": "number"},
                "limit": {"type": "integer", "default": 5},
            },
            "required": ["category", "lat", "lon"],
        },
    },
    {
        "name": "dashboard_summary",
        "description": "Get overall command-centre KPI counts and stock summary (command/admin only).",
        "input_schema": {
            "type": "object",
            "properties": {"mode": {"type": "string", "enum": ["live", "simulation"], "default": "live"}},
            "required": [],
        },
    },
    {
        "name": "list_open_missions",
        "description": "List active/open delivery missions visible to the user's role (responders see only their assigned missions; command/admin see all).",
        "input_schema": {
            "type": "object",
            "properties": {"mode": {"type": "string", "enum": ["live", "simulation"], "default": "live"}},
            "required": [],
        },
    },
    {
        "name": "explain_allocation",
        "description": "Explain why a proposed/approved allocation selected a source and quantity, including fairness cap (command/admin only).",
        "input_schema": {
            "type": "object",
            "properties": {"allocation_id": {"type": "integer"}},
            "required": ["allocation_id"],
        },
    },
]


def _source_label(is_simulated: bool, verified: bool = False) -> str:
    if is_simulated:
        return "simulated"
    return "verified" if verified else "user_reported"


# ---------------- READ-ONLY ROLE-SCOPED TOOLS ----------------
def tool_get_my_sos_status(db: Session, user: m.User, **_) -> tuple[dict, str]:
    rows = db.query(m.Sos).filter_by(user_id=user.id).order_by(m.Sos.id.desc()).limit(10).all()
    items = []
    for s in rows:
        allocs = db.query(m.Allocation).filter_by(sos_id=s.id).all()
        missions = []
        for a in allocs:
            for mi in db.query(m.Mission).filter_by(allocation_id=a.id).all():
                missions.append({"mission_id": mi.id, "status": mi.status, "eta_min": mi.eta_min})
        items.append(
            {
                "id": s.id,
                "category": s.category,
                "status": s.status,
                "people": s.people,
                "priority_label": s.priority_label,
                "priority_score": s.priority_score,
                "source": _source_label(s.is_simulated),
                "missions": missions,
            }
        )
    chip = f"Checked: your SOS ({len(items)})" if items else "Checked: your SOS (none)"
    return {"count": len(items), "requests": items}, chip


def tool_explain_priority(db: Session, user: m.User, sos_id: int, **_) -> tuple[dict, str]:
    s = db.get(m.Sos, int(sos_id))
    if not s:
        return {"error": f"SOS #{sos_id} not found"}, f"Checked: SOS #{sos_id} (not found)"
    if user.role not in COMMAND and s.user_id != user.id:
        return (
            {"error": "Permission denied: you can only inspect your own SOS request."},
            f"Denied: SOS #{sos_id} (ownership check)",
        )
    score, label, parts = rules.priority(s)
    return (
        {
            "sos_id": s.id,
            "category": s.category,
            "status": s.status,
            "priority_score": s.priority_score if s.priority_score is not None else score,
            "priority_label": s.priority_label or label,
            "components": parts,
            "source": _source_label(s.is_simulated),
        },
        f"Checked: priority for SOS #{s.id}",
    )


def tool_search_nearest_resources(
    db: Session, user: m.User, category: str, lat: float, lon: float, limit: int = 5, **_
) -> tuple[dict, str]:
    if category not in rules.RESOURCE_CATEGORIES:
        return {"error": f"Unknown resource category '{category}'", "results": []}, f"Checked: {category}"
    rows = ag.t_search_inventory(db, category, float(lat), float(lon), False, min(int(limit), 10))
    for r in rows:
        r["source"] = "verified"
    return {"category": category, "count": len(rows), "results": rows}, f"Checked: nearest {category} ({len(rows)})"


def tool_dashboard_summary(db: Session, user: m.User, mode: str = "live", **_) -> tuple[dict, str]:
    if user.role not in COMMAND:
        return (
            {"error": "Permission denied: dashboard_summary is restricted to command/admin operators."},
            "Denied: command dashboard",
        )
    sim = mode == "simulation"
    sos = db.query(m.Sos).filter(m.Sos.is_simulated == sim).all()
    openst = ("RECEIVED", "TRIAGED", "ASSIGNED", "IN_PROGRESS")
    op = [s for s in sos if s.status in openst]
    allocs = (
        db.query(m.Allocation)
        .join(m.Sos, m.Sos.id == m.Allocation.sos_id)
        .filter(m.Sos.is_simulated == sim)
        .all()
    )
    mis = (
        db.query(m.Mission)
        .join(m.Allocation, m.Allocation.id == m.Mission.allocation_id)
        .join(m.Sos, m.Sos.id == m.Allocation.sos_id)
        .filter(m.Sos.is_simulated == sim)
        .all()
    )
    return (
        {
            "mode": mode,
            "source": "simulated" if sim else "verified",
            "sos_total": len(sos),
            "sos_open": len(op),
            "sos_critical": sum(1 for s in op if s.priority_label == "CRITICAL"),
            "sos_resolved": sum(1 for s in sos if s.status == "RESOLVED"),
            "pending_allocations": sum(1 for a in allocs if a.status == "PROPOSED"),
            "active_missions": sum(
                1 for x in mis if x.status in ("ASSIGNED", "ACCEPTED", "IN_TRANSIT", "ARRIVED", "VERIFIED")
            ),
        },
        f"Checked: {mode} dashboard",
    )


def tool_list_open_missions(db: Session, user: m.User, mode: str = "live", **_) -> tuple[dict, str]:
    sim = mode == "simulation" if user.role in COMMAND else False
    q = (
        db.query(m.Mission)
        .join(m.Allocation, m.Allocation.id == m.Mission.allocation_id)
        .join(m.Sos, m.Sos.id == m.Allocation.sos_id)
        .filter(m.Sos.is_simulated == sim, m.Mission.status.in_(["CREATED", "APPROVED", "ASSIGNED", "ACCEPTED", "IN_TRANSIT", "ARRIVED"]))
    )
    if user.role not in COMMAND:
        q = q.filter(m.Mission.responder_id == user.id)
    rows = q.order_by(m.Mission.id.desc()).limit(15).all()
    items = []
    for mi in rows:
        a = db.get(m.Allocation, mi.allocation_id)
        items.append(
            {
                "mission_id": mi.id,
                "status": mi.status,
                "category": a.category if a else None,
                "quantity": a.quantity if a else None,
                "eta_min": mi.eta_min,
                "distance_km": mi.distance_km,
                "source": "simulated" if sim else "verified",
            }
        )
    return {"count": len(items), "missions": items}, f"Checked: open missions ({len(items)})"


def tool_explain_allocation(db: Session, user: m.User, allocation_id: int, **_) -> tuple[dict, str]:
    if user.role not in COMMAND:
        return (
            {"error": "Permission denied: explain_allocation is restricted to command/admin operators."},
            f"Denied: allocation #{allocation_id}",
        )
    a = db.get(m.Allocation, int(allocation_id))
    if not a:
        return {"error": f"Allocation #{allocation_id} not found"}, f"Checked: allocation #{allocation_id} (missing)"
    s = db.get(m.Sos, a.sos_id)
    inv = db.get(m.Inventory, a.inventory_id)
    return (
        {
            "allocation_id": a.id,
            "sos_id": a.sos_id,
            "status": a.status,
            "category": a.category,
            "quantity": a.quantity,
            "demand": a.demand,
            "facility": inv.facility if inv else None,
            "explanation": a.explanation,
            "source": _source_label(bool(s and s.is_simulated), verified=True),
        },
        f"Checked: allocation #{a.id}",
    )


TOOL_REGISTRY = {
    "get_my_sos_status": tool_get_my_sos_status,
    "explain_priority": tool_explain_priority,
    "search_nearest_resources": tool_search_nearest_resources,
    "dashboard_summary": tool_dashboard_summary,
    "list_open_missions": tool_list_open_missions,
    "explain_allocation": tool_explain_allocation,
}


def execute_tool(db: Session, user: m.User, name: str, args: dict) -> tuple[dict, str]:
    fn = TOOL_REGISTRY.get(name)
    if not fn:
        res, chip = {"error": f"Unknown tool '{name}'"}, f"Blocked: {name}"
        audit(db, user, "chat.tool_call", "chat", None, tool=name, ok=False)
        return res, chip
    res, chip = fn(db, user, **(args or {}))
    audit(db, user, "chat.tool_call", "chat", None, tool=name, ok="error" not in res)
    return res, chip


# ---------------- DETERMINISTIC FALLBACK BOT ----------------
def _deterministic_reply(db: Session, user: m.User, message: str, lang: str) -> tuple[str, list[str]]:
    msg = message.lower()
    chips: list[str] = []
    call_112 = DISCLAIMER_112.get(lang, DISCLAIMER_112["en"])

    # Mutation refusal check
    if any(k in msg for k in ("approve ", "dispatch ", "delete ", "cancel ", "reserve ", "create user", "update stock")):
        if lang == "hi":
            txt = (
                f"मैं डेटा में बदलाव, अनुमोदन या डिस्पैच नहीं कर सकता। कृपया संबंधित स्क्रीन का उपयोग करें। {call_112} (Basic mode)"
            )
        elif lang == "te":
            txt = (
                f"నేను డేటాను మార్చలేను, ఆమోదించలేను లేదా డిస్పాచ్ చేయలేను. దయచేసి సంబంధిత స్క్రీన్ ఉపయోగించండి. {call_112} (Basic mode)"
            )
        else:
            txt = (
                f"I am read-only and cannot approve allocations, assign tasks, or modify records. "
                f"Use the Requests screen (Admin) or My Requests (User). {call_112} (Basic mode)"
            )
        return txt, chips

    # Priority explanation for specific SOS id
    m_sos = re.search(r"sos\s*#?(\d+)|request\s*#?(\d+)|priority\s*#?(\d+)|#(\d+)", msg)
    if m_sos and any(w in msg for w in ("priority", "score", "explain", "sos", "request", "why")):
        sid = int(next(g for g in m_sos.groups() if g is not None))
        res, chip = execute_tool(db, user, "explain_priority", {"sos_id": sid})
        chips.append(chip)
        if "error" in res:
            return f"{res['error']} {call_112} (Basic mode)", chips
        return (
            f"Request #{res['sos_id']} ({res['category']}, source: {res['source']}) has priority **{res['priority_label']}** "
            f"(score {res['priority_score']}). Breakdown: {json.dumps(res['components'])}. {call_112} (Basic mode)",
            chips,
        )

    # Allocation explanation
    m_alloc = re.search(r"alloc(?:ation)?\s*#?(\d+)", msg)
    if m_alloc:
        aid = int(m_alloc.group(1))
        res, chip = execute_tool(db, user, "explain_allocation", {"allocation_id": aid})
        chips.append(chip)
        if "error" in res:
            return f"{res['error']} (Basic mode)", chips
        return (
            f"Allocation #{res['allocation_id']} for Request #{res['sos_id']} ({res['status']}): "
            f"{res['quantity']}/{res['demand']} {res['category']} from {res['facility']} "
            f"[source: {res['source']}]. Reason: {(res.get('explanation') or {}).get('reason', 'N/A')}. (Basic mode)",
            chips,
        )

    # Admin dashboard summary
    if any(w in msg for w in ("summary", "summarise", "summarize", "dashboard", "critical", "overview", "कितने", "సారాంశం")):
        if user.role in COMMAND:
            mode = "simulation" if "sim" in msg or "demo" in msg else "live"
            res, chip = execute_tool(db, user, "dashboard_summary", {"mode": mode})
            chips.append(chip)
            if "error" not in res:
                return (
                    f"{mode.upper()} summary ({res['source']}): {res['sos_open']} open requests "
                    f"({res['sos_critical']} critical), {res['pending_allocations']} pending approvals, "
                    f"{res['active_missions']} active deliveries, {res['sos_resolved']} done. {call_112} (Basic mode)",
                    chips,
                )

    # Tasks / Missions list
    if any(w in msg for w in ("task", "mission", "delivery", "deliveries", "dispatch", "route", "मिशन", "మిషన్")):
        res, chip = execute_tool(db, user, "list_open_missions", {"mode": "live"})
        chips.append(chip)
        if res["count"] == 0:
            return f"I don't see any open delivery tasks right now. {call_112} (Basic mode)", chips
        lines = [
            f"#{mi['mission_id']} ({mi['status']}, {mi['quantity']} {mi['category']}, ETA ~{mi['eta_min']}m)"
            for mi in res["missions"][:5]
        ]
        return f"Open tasks: {'; '.join(lines)}. {call_112} (Basic mode)", chips

    # Nearest resource search
    for cat in rules.RESOURCE_CATEGORIES:
        if cat in msg:
            res, chip = execute_tool(
                db, user, "search_nearest_resources", {"category": cat, "lat": 17.385, "lon": 78.4867, "limit": 3}
            )
            chips.append(chip)
            if res["count"] == 0:
                return f"I don't know of any verified {cat} supplies right now. {call_112} (Basic mode)", chips
            lines = [f"{r['facility']} ({r['available']} {r['unit']}, {r['distance_km']} km)" for r in res["results"]]
            return f"Nearest approved {cat} supplies: {'; '.join(lines)}. (Basic mode)", chips

    # User SOS status
    if user.role == "user" or any(w in msg for w in ("my sos", "my request", "status", "request", "स्थिति", "స్థితి")):
        res, chip = execute_tool(db, user, "get_my_sos_status", {})
        chips.append(chip)
        if res["count"] == 0:
            if lang == "hi":
                return f"आपका कोई अनुरोध दर्ज नहीं है। Help टैब से नया अनुरोध भेजें। {call_112} (Basic mode)", chips
            if lang == "te":
                return f"మీ ఖాతాలో అభ్యర్థనలు లేవు. Help ట్యాబ్ ద్వారా పంపండి. {call_112} (Basic mode)", chips
            return f"I don't see any requests under your account yet. Use the Help tab to submit one. {call_112} (Basic mode)", chips
        latest = res["requests"][0]
        if lang == "hi":
            return (
                f"आपका नवीनतम अनुरोध #{latest['id']} ({latest['category']}) अभी **{latest['status']}** स्थिति में है। {call_112} (Basic mode)",
                chips,
            )
        if lang == "te":
            return (
                f"మీ తాజా అభ్యర్థన #{latest['id']} ({latest['category']}) ప్రస్తుతం **{latest['status']}** స్థితిలో ఉంది. {call_112} (Basic mode)",
                chips,
            )
        return (
            f"Your latest request #{latest['id']} ({latest['category']}, {latest['people']} people, source: {latest['source']}) "
            f"is currently **{latest['status']}** (priority: {latest['priority_label'] or 'UNTRIAGED'}). {call_112} (Basic mode)",
            chips,
        )

    # Generic FAQ fallback
    if lang == "hi":
        return f"मैं आपके अनुरोध की स्थिति, प्राथमिकता स्कोर और आपूर्ति की जानकारी दे सकता हूँ। {call_112} (Basic mode)", chips
    if lang == "te":
        return f"మీ అభ్యర్థన స్థితి, ప్రాధాన్యత స్కోర్ మరియు సరఫరాల వివరాలు నేను చెప్పగలను. {call_112} (Basic mode)", chips
    return (
        f"I can check your request status, explain priority scores, search approved supplies, "
        f"or check open tasks. {call_112} (Basic mode)",
        chips,
    )


def _anthropic_reply(
    db: Session, user: m.User, message: str, lang: str, history: list[m.ChatMessage]
) -> tuple[str, list[str], bool]:
    key = os.getenv("ANTHROPIC_API_KEY", "").strip()
    if not key:
        txt, chips = _deterministic_reply(db, user, message, lang)
        return txt, chips, True

    try:
        import anthropic

        client = anthropic.Anthropic(api_key=key, timeout=20)
        model = os.getenv("CLAUDE_MODEL", "claude-sonnet-5-5")
        sys_prompt = SYSTEM_PROMPT.format(
            lang=lang,
            lang_name=LANG_NAMES.get(lang, "English"),
            call_112=DISCLAIMER_112.get(lang, DISCLAIMER_112["en"]),
        )
        msgs: list[dict[str, Any]] = [
            {"role": h.role, "content": h.content} for h in history[-8:] if h.role in ("user", "assistant")
        ]
        msgs.append({"role": "user", "content": message})

        chips: list[str] = []
        for _ in range(5):
            resp = client.messages.create(
                model=model,
                max_tokens=600,
                system=sys_prompt,
                tools=TOOL_SPECS,
                messages=msgs,
            )
            tool_uses = [b for b in resp.content if b.type == "tool_use"]
            if not tool_uses:
                text = "".join(b.text for b in resp.content if b.type == "text").strip()
                if not text:
                    text = "I don't know."
                return text, chips, False

            msgs.append({"role": "assistant", "content": resp.content})
            tool_results = []
            for tu in tool_uses:
                result, chip = execute_tool(db, user, tu.name, dict(tu.input or {}))
                chips.append(chip)
                tool_results.append(
                    {
                        "type": "tool_result",
                        "tool_use_id": tu.id,
                        "content": json.dumps(result, default=str),
                    }
                )
            msgs.append({"role": "user", "content": tool_results})

        return f"I reached the tool-call limit. {DISCLAIMER_112.get(lang, DISCLAIMER_112['en'])}", chips, False
    except Exception:
        txt, chips = _deterministic_reply(db, user, message, lang)
        return txt, chips, True


def stream_chat(
    db: Session, user: m.User, message: str, lang_override: str | None = None
) -> Generator[str, None, None]:
    lang = lang_override if lang_override in ("en", "hi", "te") else (user.lang or "en")
    history = (
        db.query(m.ChatMessage)
        .filter_by(user_id=user.id)
        .order_by(m.ChatMessage.id.asc())
        .all()
    )

    user_row = m.ChatMessage(user_id=user.id, role="user", content=message)
    db.add(user_row)
    db.flush()

    reply_text, chips, basic_mode = _anthropic_reply(db, user, message, lang, history)

    bot_row = m.ChatMessage(
        user_id=user.id,
        role="assistant",
        content=reply_text,
        tools_used=chips,
        basic_mode=basic_mode,
    )
    db.add(bot_row)
    db.commit()

    def sse(payload: dict) -> str:
        return f"data: {json.dumps(payload)}\n\n"

    yield sse({"type": "meta", "basic_mode": basic_mode, "lang": lang})
    for chip in chips:
        yield sse({"type": "tool", "label": chip})

    # Stream in clean word-group chunks for responsive UI rendering
    words = reply_text.split(" ")
    chunk_size = 4
    for i in range(0, len(words), chunk_size):
        piece = " ".join(words[i : i + chunk_size])
        if i + chunk_size < len(words):
            piece += " "
        yield sse({"type": "token", "text": piece})

    yield sse(
        {
            "type": "done",
            "message_id": bot_row.id,
            "basic_mode": basic_mode,
            "tools_used": chips,
            "text": reply_text,
        }
    )
