"""Ten agents. Each has a schema, an allow-list of tools, and writes an AgentTask log row.
Agents are read-only: they RETURN proposals; the orchestrator/endpoints persist them behind human approval."""
import os, time, uuid, math
from datetime import datetime, timezone, timedelta
from typing import Literal
from pydantic import BaseModel
from . import models as m, rules, llm
from .core import haversine, verify_chain


class AgentResult(BaseModel):
    agent_id: str
    task_id: str
    status: Literal["SUCCESS", "FAILED"]
    input_summary: str
    output: dict
    confidence: float
    evidence: list[str]
    warnings: list[str]
    requires_human_approval: bool
    fallback: bool
    created_at: datetime


# ---------- permission-checked tools ----------
def t_search_inventory(db, category, lat, lon, sim, limit=3):
    rows = db.query(m.Inventory).filter(m.Inventory.category == category, m.Inventory.verified == True,  # noqa
                                        m.Inventory.is_simulated == sim).all()
    out = [{"inventory_id": r.id, "name": r.name, "facility": r.facility, "org": r.org,
            "available": r.quantity - r.reserved, "unit": r.unit, "lat": r.lat, "lon": r.lon,
            "distance_km": round(haversine(lat, lon, r.lat, r.lon), 1)} for r in rows if r.quantity - r.reserved > 0]
    return sorted(out, key=lambda x: x["distance_km"])[:limit]


def t_nearby_sos(db, sos, radius_km=5):
    rows = db.query(m.Sos).filter(m.Sos.id != sos.id, m.Sos.is_simulated == sos.is_simulated,
                                  m.Sos.status.notin_(["RESOLVED", "CANCELLED", "REJECTED"])).all()
    return [r for r in rows if haversine(sos.lat, sos.lon, r.lat, r.lon) <= radius_km]


def t_open_sos_count(db, sos):
    return db.query(m.Sos).filter(m.Sos.id != sos.id, m.Sos.is_simulated == sos.is_simulated,
                                  m.Sos.status.in_(["RECEIVED", "TRIAGED"])).count()


def t_vehicles(db, sim):
    return db.query(m.Vehicle).filter(m.Vehicle.available == True, m.Vehicle.is_simulated == sim).all()  # noqa


def t_responders(db, sim):
    return db.query(m.User).filter(m.User.role.in_(["responder", "driver"]), m.User.available == True,  # noqa
                                   m.User.active == True, m.User.is_simulated == sim).all()  # noqa


def t_last_location(db, user_id):
    return db.query(m.Location).filter_by(user_id=user_id).order_by(m.Location.id.desc()).first()


def t_closures(db, sim):
    return db.query(m.Closure).filter(m.Closure.verified == True, m.Closure.is_simulated == sim).all()  # noqa


TOOLS = {f.__name__[2:]: f for f in (t_search_inventory, t_nearby_sos, t_open_sos_count, t_vehicles,
                                     t_responders, t_last_location, t_closures)}


class ToolBox:
    def __init__(self, db, allowed):
        self.db, self.allowed = db, set(allowed)

    def call(self, name, **kw):
        if name not in self.allowed:
            raise PermissionError(f"tool '{name}' is not permitted for this agent")
        return TOOLS[name](self.db, **kw)


# ---------- agents ----------
class Agent:
    id = ""
    tools = ()

    def run(self, tb, ctx):  # -> (output, confidence, evidence, warnings, needs_approval)
        raise NotImplementedError


class SosTriage(Agent):
    id = "sos_triage"

    def run(self, tb, ctx):
        s = ctx["sos"]
        score, label, parts = rules.priority(s)
        text = s.description.lower()
        sugg = {k: [w for w in ws if w in text] for k, ws in rules.KW.items()}
        warns = []
        if sugg["medical"] and not s.medical:
            warns.append(f"Description mentions {sugg['medical']} but medical flag not set: operator review advised")
        if sugg["vulnerable"] and not s.vulnerable:
            warns.append(f"Description mentions {sugg['vulnerable']} but vulnerable flag not set: operator review advised")
        out = {"priority_score": score, "priority_label": label, "components": parts,
               "suggested_flags": {k: bool(v) for k, v in sugg.items()},
               "needs_rescue_dispatch": s.category in ("trapped_person", "fire")}
        return out, 0.7, [f"category={s.category} (user-reported)", f"people={s.people} (user-reported)"], warns, False


class DisasterIntel(Agent):
    id = "disaster_intel"
    tools = ("nearby_sos",)

    def run(self, tb, ctx):
        s = ctx["sos"]
        near = tb.call("nearby_sos", sos=s)
        crit = [r.id for r in near if (r.priority_score or 0) >= 70]
        out = {"related_incident_ids": [r.id for r in near], "cluster_size": len(near) + 1,
               "critical_nearby": crit, "risk": "ELEVATED" if len(near) >= 3 or crit else "NORMAL",
               "information_labels": {"user_reported": len(near) + 1, "verified": 0, "external_data": 0, "ai_estimate": 1},
               "weather": {"provider": None, "status": "NOT_CONFIGURED",
                           "note": "Forecasts are never treated as confirmed alerts"}}
        return out, round(0.4 + 0.1 * min(len(near), 4), 2), [f"{len(near)} other open SOS within 5 km (user-reported)"], \
            ["No official weather/hazard feed configured: risk is based on user reports only"], False


class DemandPrediction(Agent):
    id = "demand_prediction"

    def run(self, tb, ctx):
        s, score = ctx["sos"], ctx["triage"]["priority_score"]
        needs = rules.demand(s.category, s.people, score)
        return ({"needs": needs, "method": "rule-based per-person-per-day rates; no trained model"}, 0.5,
                [f"{n['demand']} {n['unit']} {n['category']} = {s.people} ppl × {n['rate_per_person_day']} × {n['days']} d"
                 for n in needs], ["Rule-based estimate, not an ML forecast"], False)


class ResourceDiscovery(Agent):
    id = "resource_discovery"
    tools = ("search_inventory",)

    def run(self, tb, ctx):
        s = ctx["sos"]
        src, unmet = {}, []
        for n in ctx["demand"]["needs"]:
            c = tb.call("search_inventory", category=n["category"], lat=s.lat, lon=s.lon, sim=s.is_simulated)
            src[n["category"]] = c
            if not c:
                unmet.append(n["category"])
        return ({"sources": src, "unmet": unmet}, 0.9, ["Only verified inventory with unreserved stock considered"],
                [f"No verified stock found for: {unmet}"] if unmet else [], False)


class FairAllocation(Agent):
    id = "fair_allocation"
    tools = ("open_sos_count",)

    def run(self, tb, ctx):
        s = ctx["sos"]
        others = tb.call("open_sos_count", sos=s)
        props, warns = [], []
        for n in ctx["demand"]["needs"]:
            c = ctx["discovery"]["sources"].get(n["category"])
            if not c:
                warns.append(f"Shortage: no source for {n['category']} (demand {n['demand']})")
                continue
            best = c[0]
            cap = rules.fair_cap(best["available"], others)
            q = min(n["demand"], cap, best["available"])
            if q < n["demand"]:
                warns.append(f"Shortfall of {n['demand'] - q} {n['unit']} {n['category']} (fairness cap/stock)")
            props.append({"inventory_id": best["inventory_id"], "category": n["category"], "quantity": int(q),
                          "demand": n["demand"], "shortage": int(n["demand"] - q), "distance_km": best["distance_km"],
                          "reason": f"nearest verified stock; fair cap applied={others > 0} (other open requests={others})"})
        return ({"proposals": props, "other_open_requests": others}, 0.8,
                ["Quantities bounded by unreserved stock; reservation happens only on human approval"], warns, True)


class FleetCoordination(Agent):
    id = "fleet_coordination"
    tools = ("vehicles", "responders", "last_location")

    def run(self, tb, ctx):
        s, inv, qty = ctx["sos"], ctx["inventory"], ctx["allocation"].quantity
        pref = ["boat"] if s.isolated and s.category in ("flood", "trapped_person") else \
            ["ambulance"] if s.medical else ["truck", "van", "volunteer", "other"]
        vs = tb.call("vehicles", sim=s.is_simulated)
        vs.sort(key=lambda v: (v.category not in pref, v.capacity < qty, haversine(inv.lat, inv.lon, v.lat, v.lon)))
        rs = tb.call("responders", sim=s.is_simulated)

        def dist(u):
            loc = tb.call("last_location", user_id=u.id)
            return haversine(inv.lat, inv.lon, loc.lat, loc.lon) if loc else 1e9
        rs.sort(key=dist)
        w = []
        v = vs[0] if vs else None
        if v and v.capacity < qty:
            w.append(f"Vehicle capacity {v.capacity} < quantity {qty}: partial load only")
        if not v or not rs:
            w.append("No available vehicle or responder")
        return ({"vehicle_id": v.id if v else None, "vehicle_category": v.category if v else None,
                 "responder_id": rs[0].id if rs else None}, 0.75 if v and rs else 0.0,
                ["Preference by category, capacity, then distance to pickup"], w, True)


class RouteIntelligence(Agent):
    id = "route_intelligence"
    tools = ("closures",)

    def run(self, tb, ctx):
        s, inv, veh = ctx["sos"], ctx["inventory"], ctx["vehicle"]
        a, b = (inv.lat, inv.lon), (s.lat, s.lon)
        poly, provider, warns = [a, b], "haversine-estimate", []
        km = haversine(*a, *b) * 1.3
        url = os.getenv("OSRM_URL")
        if url:
            try:
                import httpx
                r = httpx.get(f"{url}/route/v1/driving/{a[1]},{a[0]};{b[1]},{b[0]}",
                              params={"overview": "full", "geometries": "geojson"}, timeout=5).json()["routes"][0]
                poly, km, provider = [[y, x] for x, y in r["geometry"]["coordinates"]], r["distance"] / 1000, "osrm"
            except Exception:
                warns.append("OSRM unavailable: fell back to straight-line estimate")
        hit = []
        for c in tb.call("closures", sim=s.is_simulated):
            if any(haversine(a[0] + (b[0] - a[0]) * i / 20, a[1] + (b[1] - a[1]) * i / 20, c.lat, c.lon) <= c.radius_km
                   for i in range(21)):
                hit.append(c.id)
        if hit:
            warns.append(f"Route intersects verified closure(s) {hit}: alternative requires a routing provider")
        warns.append("ETA/route are estimates and are NOT verified safe")
        eta = km / rules.SPEED_KMH.get(veh.category, 30) * 60
        return ({"provider": provider, "distance_km": round(km, 1), "eta_min": round(eta), "polyline": poly,
                 "closures_intersected": hit, "verified_safe": False, "alternatives": []},
                0.5 if provider != "osrm" else 0.7, [f"provider={provider}"], warns, bool(hit))


TEMPLATES = {
    "received": {"en": "Your request #{id} is recorded. Status: {status}. This does not replace emergency number 112.",
                 "hi": "आपका अनुरोध #{id} दर्ज हो गया है। स्थिति: {status}। यह आपातकालीन नंबर 112 का विकल्प नहीं है।",
                 "te": "మీ అభ్యర్థన #{id} నమోదైంది. స్థితి: {status}. ఇది అత్యవసర నంబర్ 112కు ప్రత్యామ్నాయం కాదు."},
    "assigned": {"en": "Request #{id}: relief is assigned and on the way (estimate, not guaranteed). Status: {status}.",
                 "hi": "अनुरोध #{id}: राहत सामग्री आवंटित है और रास्ते में है (अनुमान)। स्थिति: {status}।",
                 "te": "అభ్యర్థన #{id}: సహాయం కేటాయించబడింది, దారిలో ఉంది (అంచనా). స్థితి: {status}."},
    "mission": {"en": "New mission #{id} assigned. Accept it and share location only if you consent.",
                "hi": "नया मिशन #{id} सौंपा गया। स्वीकार करें; स्थान साझा करना आपकी सहमति पर निर्भर है।",
                "te": "కొత్త మిషన్ #{id} కేటాయించబడింది. అంగీకరించండి; లొకేషన్ షేరింగ్ మీ అనుమతిపై ఆధారపడి ఉంటుంది."},
    "delivered": {"en": "Request #{id}: delivery verified. Status: {status}.",
                  "hi": "अनुरोध #{id}: डिलीवरी सत्यापित। स्थिति: {status}।",
                  "te": "అభ్యర్థన #{id}: డెలివరీ ధృవీకరించబడింది. స్థితి: {status}."},
}


def render(kind, lang, **kw):
    return TEMPLATES[kind].get(lang, TEMPLATES[kind]["en"]).format(**kw)


class HumanitarianComms(Agent):
    id = "humanitarian_comms"

    def run(self, tb, ctx):
        k = ctx["kind"]
        msgs = {lang: render(k, lang, id=ctx["ref"], status=ctx.get("status", "")) for lang in ("en", "hi", "te")}
        return {"messages": msgs, "sending": "in-app via backend; external providers not configured"}, 1.0, \
            ["Template-based, multilingual"], [], False


class VerificationAudit(Agent):
    id = "verification_audit"

    def run(self, tb, ctx):
        mi, a, db = ctx["mission"], ctx["allocation"], tb.db
        issues = []
        ev = db.query(m.Evidence).filter_by(mission_id=mi.id).count()
        if ev == 0:
            issues.append("No delivery evidence attached")
        if ctx.get("quantity") != a.quantity:
            issues.append(f"Delivered quantity {ctx.get('quantity')} != allocated {a.quantity}")
        if mi.status != "ARRIVED":
            issues.append(f"Mission status is {mi.status}, expected ARRIVED")
        ok, bad = verify_chain(db)
        if not ok:
            issues.append(f"Audit chain broken at record {bad}")
        return {"issues": issues, "evidence_count": ev, "chain_valid": ok,
                "summary": "Consistent" if not issues else "Inconsistent: " + "; ".join(issues)}, \
            0.9, [f"{ev} evidence file(s)"], issues, bool(issues)


# ---------- orchestrator ----------
class Orchestrator:
    def __init__(self, db, retries=2):
        self.db, self.retries = db, retries

    def step(self, agent, ctx, summary):
        row = m.AgentTask(task_id=uuid.uuid4().hex[:12], agent_id=agent.id, status="RUNNING", input_summary=summary)
        self.db.add(row)
        self.db.flush()
        err = None
        for attempt in range(1, self.retries + 2):
            t0 = time.time()
            try:
                out, conf, ev, warns, appr = agent.run(ToolBox(self.db, agent.tools), ctx)
                row.status, row.output, row.confidence, row.evidence, row.warnings = "SUCCESS", out, conf, ev, warns
                row.requires_approval, row.attempts, row.error = appr, attempt, None
                row.duration_ms = int((time.time() - t0) * 1000)
                self.db.flush()
                return AgentResult(agent_id=agent.id, task_id=row.task_id, status="SUCCESS", input_summary=summary,
                                   output=out, confidence=conf, evidence=ev, warnings=warns,
                                   requires_human_approval=appr, fallback=True, created_at=datetime.now(timezone.utc))
            except Exception as e:  # logged, retried, then surfaced: never silent
                err = f"{type(e).__name__}: {e}"
                row.attempts = attempt
        row.status, row.error = "FAILED", err
        self.db.flush()
        return AgentResult(agent_id=agent.id, task_id=row.task_id, status="FAILED", input_summary=summary, output={},
                           confidence=0.0, evidence=[], warnings=[err], requires_human_approval=True, fallback=True,
                           created_at=datetime.now(timezone.utc))

    def plan_sos(self, sos):
        ctx, res = {"sos": sos}, []
        for ag, key in ((SosTriage(), "triage"), (DisasterIntel(), "intel"), (DemandPrediction(), "demand"),
                        (ResourceDiscovery(), "discovery"), (FairAllocation(), "allocation")):
            r = self.step(ag, ctx, f"SOS #{sos.id} {sos.category} x{sos.people}")
            res.append(r)
            if r.status == "FAILED":
                return res, ctx, "FAILED"
            ctx[key] = r.output
            if key == "triage":
                sos.priority_score, sos.priority_label, sos.triage = r.output["priority_score"], \
                    r.output["priority_label"], r.output
                if sos.status in ("RECEIVED", "SUBMITTED"):
                    sos.status = "TRIAGED"
                self.db.flush()
        return res, ctx, "OK"

    def narrate(self, res):
        facts = {r.agent_id: r.output.get("priority_label") or r.output.get("risk") or
                 (f"{len(r.output['proposals'])} proposal(s)" if "proposals" in r.output else "ok") for r in res}
        return llm.summarize(facts)
