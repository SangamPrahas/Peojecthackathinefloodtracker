import io
from app import rules, models as m
from app.db import SessionLocal

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64
HYD = dict(lat=17.385, lon=78.4867)


def stock(w, cat="water", qty=1000, **kw):
    r = w["wm"].post("/inventory", json=dict(facility="Hyd Depot", org="NGO A", category=cat, name=f"{cat} cans",
                                             unit=rules.UNITS[cat], quantity=qty, **HYD, **kw))
    assert r.status_code == 201, r.text
    return r.json()["id"]


def sos(w, who="cit", **kw):
    body = dict(category="drinking_water", description="no water for 2 days", lat=17.40, lon=78.50, people=40,
                medical=True, vulnerable=True)
    body.update(kw)
    r = w[who].post("/sos", json=body)
    assert r.status_code == 201, r.text
    return r.json()



def test_quality_gate_end_to_end(world):
    w = world
    iid = stock(w)
    assert w["cmd"].post(f"/inventory/{iid}/verify").status_code == 200           # verified before discovery
    w["cmd"].post("/vehicles", json=dict(plate="TS09AB1234", category="truck", capacity=5000, **HYD))
    # 1-2 citizen SOS recorded by backend, with 112 disclaimer, no claim services were notified
    s = sos(w)
    assert s["status"] == "RECEIVED" and "112" in s["disclaimer"] and "NOT confirm" in s["disclaimer"]
    # 3-7 agent swarm
    r = w["cmd"].post(f"/sos/{s['id']}/orchestrate").json()
    assert r["status"] == "OK" and r["priority"] in ("HIGH", "CRITICAL")
    assert [a["agent_id"] for a in r["agents"]] == ["sos_triage", "disaster_intel", "demand_prediction",
                                                    "resource_discovery", "fair_allocation"]
    assert r["agents"][-1]["requires_human_approval"] and r["summary"]["fallback"]
    aid = r["allocation_ids"][0]
    again = w["cmd"].post(f"/sos/{s['id']}/orchestrate").json()                 # recalculation allowed...
    assert again["allocation_ids"] == []                                         # ...but never duplicates
    # 8 human approval -> reservation
    assert w["cit"].post(f"/allocations/{aid}/approve").status_code == 403
    assert w["cmd"].post(f"/allocations/{aid}/approve").json()["status"] == "APPROVED"
    inv = w["wm"].get("/inventory").json()[0]
    assert inv["reserved"] == 240 and inv["available"] == 760                    # 40 ppl*3 L*2 days (score 50 → 2 days)
    # 9-10 fleet + mission
    d = w["cmd"].post(f"/allocations/{aid}/dispatch")
    assert d.status_code == 201, d.text
    mid = d.json()["mission_id"]
    assert "NOT verified safe" in " ".join(d.json()["route_warnings"])
    # 11-12 guardian: no location without consent, then consent, location, check-in
    loc = dict(mission_id=mid, lat=17.39, lon=78.49, accuracy_m=12, battery_pct=80)
    assert w["resp"].post("/guardian/location", json=loc).status_code == 403
    w["resp"].post("/guardian/consent", json={"mission_id": mid})
    assert w["resp"].post("/guardian/location", json=loc).status_code == 201
    assert w["resp"].post("/guardian/checkin", json={"mission_id": mid, "status": "OK"}).status_code == 201
    g = w["cmd"].get("/guardian/responders").json()
    assert g[0]["freshness"] == "LIVE" and g[0]["location"]["accuracy_m"] == 12
    assert w["cit"].get("/guardian/responders").status_code == 403
    # 13 progress, illegal jumps rejected, wrong user rejected
    assert w["resp"].post(f"/missions/{mid}/transition", json={"to": "ARRIVED"}).status_code == 409
    assert w["cit"].post(f"/missions/{mid}/transition", json={"to": "ACCEPTED"}).status_code == 403
    for st in ("ACCEPTED", "IN_TRANSIT", "ARRIVED"):
        assert w["resp"].post(f"/missions/{mid}/transition", json={"to": st}).status_code == 200
    # 14 verification needs evidence; bad file rejected; wrong qty rejected
    assert w["cit"].post(f"/missions/{mid}/verify", json={"quantity_delivered": 240}).status_code == 422
    bad = w["resp"].post(f"/missions/{mid}/evidence", files={"file": ("x.png", b"not an image", "image/png")})
    assert bad.status_code == 415
    ok = w["resp"].post(f"/missions/{mid}/evidence", files={"file": ("p.png", io.BytesIO(PNG), "image/png")})
    assert ok.status_code == 201
    assert w["cit"].post(f"/missions/{mid}/verify", json={"quantity_delivered": 5}).status_code == 422
    assert w["cit2"].post(f"/missions/{mid}/verify", json={"quantity_delivered": 240}).status_code == 403
    assert w["cmd"].post(f"/missions/{mid}/complete").status_code == 409         # not verified yet
    v = w["cit"].post(f"/missions/{mid}/verify", json={"quantity_delivered": 240})
    assert v.status_code == 200 and v.json()["recipient_confirmed"] is True
    assert w["cmd"].post(f"/missions/{mid}/complete").json()["status"] == "COMPLETED"
    # 15 inventory updated
    inv = w["wm"].get("/inventory").json()[0]
    assert (inv["quantity"], inv["reserved"]) == (760, 0)
    assert [h["delta"] for h in w["wm"].get(f"/inventory/{iid}/history").json()] == [1000, -240]
    # tracking ended + locations purged
    assert w["cmd"].get("/guardian/responders").json() == []
    assert w["resp"].post("/guardian/location", json=loc).status_code == 403
    # 16 audit trail
    acts = [a["action"] for a in w["cmd"].get("/audit?limit=200").json()]
    for need in ("sos.create", "allocation.approved", "mission.assigned", "mission.accepted", "checkin.ok",
                 "evidence.upload", "mission.verified", "mission.completed", "location.access"):
        assert need in acts, need
    assert w["cmd"].get("/audit/verify").json()["valid"] is True
    # 17 command centre reflects state; citizen sees RESOLVED + localized notifications
    dash = w["cmd"].get("/dashboard").json()
    assert dash["completed_deliveries"] == 1 and dash["sos_resolved"] == 1 and dash["sos_open"] == 0
    assert w["cit"].get("/sos/mine").json()[0]["status"] == "RESOLVED"
    bodies = [n["body"] for n in w["cit"].get("/notifications").json()]
    assert any("అభ్యర్థన" in b for b in bodies)                                  # Telugu template
    tasks = w["cmd"].get("/agents/tasks").json()
    assert {t["agent"] for t in tasks} >= {"sos_triage", "fleet_coordination", "route_intelligence", "verification_audit"}


def test_inventory_never_oversubscribed(world):
    w = world
    iid = stock(w, qty=500)
    w["cmd"].post(f"/inventory/{iid}/verify")
    ids = []
    for _ in range(2):
        s = sos(w, people=100)
        r = w["cmd"].post(f"/sos/{s['id']}/orchestrate").json()
        ids += r["allocation_ids"]
    codes = [w["cmd"].post(f"/allocations/{a}/approve").status_code for a in ids]
    assert codes.count(200) >= 1
    inv = w["wm"].get("/inventory").json()[0]
    assert 0 <= inv["reserved"] <= inv["quantity"]
    # direct oversubscription attempt is blocked by DB-level guard too
    assert w["wm"].patch(f"/inventory/{iid}/quantity", json={"delta": -499, "reason": "spoilage"}).status_code == 409


def test_permissions_and_validation(world):
    w, c = world, world["client"]
    assert c.post("/sos", json={}).status_code == 401
    assert w["cit"].post("/inventory", json={}).status_code == 403
    assert w["resp"].post("/sos", json={"category": "fire"}).status_code == 403
    assert w["cit"].post("/sos", json=dict(category="fire", description="x", lat=99, lon=0)).status_code == 422
    assert c.post("/auth/register", json={"email": "bad", "password": "short", "name": "a"}).status_code == 422
    r = c.post("/auth/register", json={"email": "z@x.in", "password": "password123", "name": "Z", "phone": "12345"})
    assert r.status_code == 422                                                  # Indian phone validation
    iid = stock(w)
    assert w["wm2"].patch(f"/inventory/{iid}/quantity", json={"delta": 5, "reason": "steal"}).status_code == 403
    assert len(w["wm2"].get("/inventory").json()) == 0                           # warehouse managers see own stock
    s = sos(w)
    assert w["cit2"].post(f"/sos/{s['id']}/cancel").status_code == 403
    assert w["cit"].post(f"/sos/{s['id']}/cancel").json()["status"] == "CANCELLED"
    r = c.post("/auth/login", json={"email": "cit@x.in", "password": "wrongpass1"})
    assert r.status_code == 401
    t = c.post("/auth/login", json={"email": "cit@x.in", "password": "password123"}).json()
    assert c.post("/auth/refresh", json={"refresh_token": t["refresh_token"]}).status_code == 200
    assert c.get("/me", headers={"Authorization": f"Bearer {t['refresh_token']}"}).status_code == 401


def test_priority_rules_deterministic():
    from datetime import datetime, timezone
    class S:  # noqa
        category, medical, vulnerable, isolated, alternative_support, people = "trapped_person", True, True, True, False, 30
        created_at = datetime.now(timezone.utc)
    sc, label, parts = rules.priority(S)
    assert label == "CRITICAL" and sc == 40 + 15 + 10 + 10 + 10 and parts["people"] == 10
    S.alternative_support, S.category, S.medical, S.vulnerable, S.isolated, S.people = True, "other", False, False, False, 1
    assert rules.priority(S)[0] == 0 and rules.fair_cap(100, 0) == 100 and rules.fair_cap(100, 2) == 60


def test_immutable_records(world):
    import pytest
    stock(world)
    with SessionLocal() as db:
        a = db.query(m.Audit).first()
        a.action = "tampered"
        with pytest.raises(ValueError):
            db.flush()
        db.rollback()
        d = m.Delivery(mission_id=1, quantity=1, recipient_confirmed=True, verified_by=1)
        db.add(d)
        db.flush()
        d.quantity = 99
        with pytest.raises(ValueError):
            db.flush()


def test_rate_limit_returns_429(client, monkeypatch):
    from app import core
    core.HITS.clear()
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "3")
    codes = [client.post("/auth/login", json={"email": "a@b.in", "password": "x"}).status_code for _ in range(5)]
    assert codes[-1] == 429 and 401 in codes


def test_cancel_releases_reservation_and_guardian_scan(world):
    w = world
    iid = stock(w)
    w["cmd"].post(f"/inventory/{iid}/verify")
    w["cmd"].post("/vehicles", json=dict(plate="TS01", category="van", capacity=900, **HYD))
    s = sos(w)
    aid = w["cmd"].post(f"/sos/{s['id']}/orchestrate").json()["allocation_ids"][0]
    w["cmd"].post(f"/allocations/{aid}/approve")
    mid = w["cmd"].post(f"/allocations/{aid}/dispatch").json()["mission_id"]
    w["resp"].post(f"/missions/{mid}/transition", json={"to": "ACCEPTED"})
    scan = w["cmd"].post("/guardian/scan?checkin_minutes=0").json()
    assert scan["alerts"][0]["type"] == "missed_checkin"
    note = [n["body"] for n in w["cmd"].get("/notifications").json() if n["kind"] == "missed_checkin"][0]
    assert "does not indicate injury" in note
    w["resp"].post("/guardian/sos", json={"mission_id": mid})
    assert any(n["kind"] == "responder_sos" for n in w["cmd"].get("/notifications").json())
    assert w["resp"].post(f"/missions/{mid}/transition", json={"to": "CANCELLED"}).status_code == 403
    assert w["cmd"].post(f"/missions/{mid}/transition", json={"to": "CANCELLED"}).status_code == 200
    inv = w["wm"].get("/inventory").json()[0]
    assert inv["reserved"] == 0 and w["cit"].get("/sos/mine").json()[0]["status"] == "TRIAGED"


def test_simulation_isolated_from_live(world):
    w = world
    r = w["cmd"].post("/simulation/start", json={"disaster": "flood", "severity": 3, "n_requests": 6})
    assert r.status_code == 201 and "NOT LIVE" in r.json()["label"]
    assert w["cmd"].get("/dashboard").json()["sos_total"] == 0                    # live view untouched
    assert w["cmd"].get("/dashboard?mode=simulation").json()["sos_total"] == 6
    assert w["cmd"].post("/simulation/pause").status_code == 200
    assert w["cmd"].post("/simulation/step").status_code == 409
    w["cmd"].post("/simulation/resume")
    for _ in range(6):
        assert w["cmd"].post("/simulation/step").json()["done"] is False
    after = w["cmd"].get("/dashboard?mode=simulation").json()
    assert after["pending_allocations"] > 0 and after["agent_tasks"] >= 30
    assert w["cmd"].get("/sos").json()["count"] == 0
    w["cmd"].post("/simulation/reset")
    assert w["cmd"].get("/dashboard?mode=simulation").json()["sos_total"] == 0


def test_realtime_ws_and_poll(world):
    import pytest
    w, c = world, world["client"]
    with pytest.raises(Exception):
        with c.websocket_connect("/ws?token=bad"):
            pass
    tok = w["cmd"].h["Authorization"].split()[1]
    with c.websocket_connect(f"/ws?token={tok}") as ws:
        sos(w)
        evt = ws.receive_json()
        assert evt["type"] in ("notification", "sos.created")
    assert any(e["type"] == "sos.created" for e in w["cmd"].get("/events?since=0").json())
    assert w["cit"].get("/events?since=0").status_code == 200
