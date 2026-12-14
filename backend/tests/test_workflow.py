import io
import json as _json
import pytest
from app import rules, models as m, chatbot
from app.db import SessionLocal

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64
HYD = dict(lat=17.385, lon=78.4867)


def stock(w, who="u2", cat="water", qty=1000, **kw):
    r = w[who].post("/inventory", json=dict(facility="Hyd Depot", org="Relief Group", category=cat, name=f"{cat} cans",
                                            unit=rules.UNITS[cat], quantity=qty, **HYD, **kw))
    assert r.status_code == 201, r.text
    return r.json()["id"]


def sos(w, who="u1", **kw):
    body = dict(category="drinking_water", description="no water for 2 days", lat=17.40, lon=78.50, people=40,
                medical=True, vulnerable=True)
    body.update(kw)
    r = w[who].post("/sos", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_two_role_workflow_end_to_end(world):
    w = world
    # User u2 offers supplies; Admin must verify before discovery
    iid = stock(w, who="u2")
    assert w["u1"].post(f"/inventory/{iid}/verify").status_code == 403
    assert w["admin"].post(f"/inventory/{iid}/verify").status_code == 200
    w["admin"].post("/vehicles", json=dict(plate="TS09AB1234", category="truck", capacity=5000, **HYD))

    # User u1 submits help request with 112 disclaimer
    s = sos(w, who="u1")
    assert s["status"] == "RECEIVED" and "112" in s["disclaimer"] and "NOT confirm" in s["disclaimer"]

    # Admin runs 5-agent analysis
    r = w["admin"].post(f"/sos/{s['id']}/orchestrate").json()
    assert r["status"] == "OK" and r["priority"] in ("HIGH", "CRITICAL")
    assert [a["agent_id"] for a in r["agents"]] == ["sos_triage", "disaster_intel", "demand_prediction",
                                                    "resource_discovery", "fair_allocation"]
    assert r["agents"][-1]["requires_human_approval"] and r["summary"]["fallback"]
    aid = r["allocation_ids"][0]
    again = w["admin"].post(f"/sos/{s['id']}/orchestrate").json()
    assert again["allocation_ids"] == []  # never duplicates

    # Admin approves -> atomic stock reservation
    assert w["u1"].post(f"/allocations/{aid}/approve").status_code == 403
    assert w["admin"].post(f"/allocations/{aid}/approve").json()["status"] == "APPROVED"
    inv = w["u2"].get("/inventory").json()[0]
    assert inv["reserved"] == 240 and inv["available"] == 760

    # Admin previews suggestion and assigns specific user u3 + vehicle
    sug = w["admin"].get(f"/allocations/{aid}/suggest").json()
    assert len(sug["vehicles"]) == 1 and len(sug["users"]) >= 3
    d = w["admin"].post(f"/allocations/{aid}/dispatch", json={"responder_id": w["u3"].id, "vehicle_id": sug["vehicles"][0]["id"]})
    assert d.status_code == 201, d.text
    mid = d.json()["mission_id"]
    assert d.json()["responder_id"] == w["u3"].id
    assert "NOT verified safe" in " ".join(d.json()["route_warnings"])

    # Assigned user u3 shares location only after explicit consent
    loc = dict(mission_id=mid, lat=17.39, lon=78.49, accuracy_m=12, battery_pct=80)
    assert w["u3"].post("/guardian/location", json=loc).status_code == 403
    w["u3"].post("/guardian/consent", json={"mission_id": mid})
    assert w["u3"].post("/guardian/location", json=loc).status_code == 201
    assert w["u3"].post("/guardian/checkin", json={"mission_id": mid, "status": "OK"}).status_code == 201
    g = w["admin"].get("/guardian/responders").json()
    assert g[0]["freshness"] == "LIVE" and g[0]["location"]["accuracy_m"] == 12
    assert w["u1"].get("/guardian/responders").status_code == 403

    # Unassigned user u2 cannot update u3's task
    assert w["u2"].post(f"/missions/{mid}/transition", json={"to": "ACCEPTED"}).status_code == 403
    assert w["u3"].post(f"/missions/{mid}/transition", json={"to": "ARRIVED"}).status_code == 409
    for st in ("ACCEPTED", "IN_TRANSIT", "ARRIVED"):
        assert w["u3"].post(f"/missions/{mid}/transition", json={"to": st}).status_code == 200

    # Evidence validation + recipient confirmation + completion
    assert w["u1"].post(f"/missions/{mid}/verify", json={"quantity_delivered": 240}).status_code == 422
    bad = w["u3"].post(f"/missions/{mid}/evidence", files={"file": ("x.png", b"not an image", "image/png")})
    assert bad.status_code == 415
    ok = w["u3"].post(f"/missions/{mid}/evidence", files={"file": ("p.png", io.BytesIO(PNG), "image/png")})
    assert ok.status_code == 201
    assert w["u1"].post(f"/missions/{mid}/verify", json={"quantity_delivered": 5}).status_code == 422
    assert w["u2"].post(f"/missions/{mid}/verify", json={"quantity_delivered": 240}).status_code == 403
    assert w["admin"].post(f"/missions/{mid}/complete").status_code == 409
    v = w["u1"].post(f"/missions/{mid}/verify", json={"quantity_delivered": 240})
    assert v.status_code == 200 and v.json()["recipient_confirmed"] is True
    assert w["admin"].post(f"/missions/{mid}/complete").json()["status"] == "COMPLETED"

    # Inventory decremented + locations purged + audit chain valid
    inv = w["u2"].get("/inventory").json()[0]
    assert (inv["quantity"], inv["reserved"]) == (760, 0)
    assert [h["delta"] for h in w["u2"].get(f"/inventory/{iid}/history").json()] == [1000, -240]
    assert w["admin"].get("/guardian/responders").json() == []
    assert w["u3"].post("/guardian/location", json=loc).status_code == 403
    assert w["admin"].get("/audit/verify").json()["valid"] is True

    dash = w["admin"].get("/dashboard").json()
    assert dash["completed_deliveries"] == 1 and dash["sos_resolved"] == 1 and dash["sos_open"] == 0
    assert w["u1"].get("/sos/mine").json()[0]["status"] == "RESOLVED"
    bodies = [n["body"] for n in w["u1"].get("/notifications").json()]
    assert any("అభ్యర్థన" in b for b in bodies)


def test_inventory_never_oversubscribed_and_owner_edit_delete(world):
    w = world
    iid = stock(w, who="u2", qty=500)
    assert w["u1"].patch(f"/inventory/{iid}", json={"quantity": 999}).status_code == 403
    assert w["u2"].patch(f"/inventory/{iid}", json={"quantity": 600}).json()["quantity"] == 600
    # Unreferenced supply can be deleted by owner; reject/verify works for admin
    iid_del = stock(w, who="u1", qty=50)
    assert w["u1"].delete(f"/inventory/{iid_del}").json()["deleted"] is True

    w["admin"].post(f"/inventory/{iid}/verify")
    ids = []
    for _ in range(2):
        s = sos(w, who="u1", people=100)
        r = w["admin"].post(f"/sos/{s['id']}/orchestrate").json()
        ids += r["allocation_ids"]
    codes = [w["admin"].post(f"/allocations/{a}/approve").status_code for a in ids]
    assert codes.count(200) >= 1
    inv = w["u2"].get("/inventory").json()[0]
    assert 0 <= inv["reserved"] <= inv["quantity"]
    assert w["u2"].patch(f"/inventory/{iid}/quantity", json={"delta": -599, "reason": "spoilage"}).status_code == 409


def test_two_role_permissions_and_validation(world):
    w, c = world, world["client"]
    assert c.post("/sos", json={}).status_code == 401
    # Public register strictly creates 'user', never 'admin'
    reg = c.post("/auth/register", json={"email": "newu@x.in", "password": "password123", "name": "New", "role": "admin"}).json()
    assert reg["role"] == "user"
    # User cannot access admin-only endpoints
    assert w["u1"].get("/sos").status_code == 403
    assert w["u1"].get("/allocations").status_code == 403
    assert w["u1"].get("/admin/users").status_code == 403
    assert w["u1"].post("/admin/users", json={}).status_code == 403
    assert w["u1"].post("/sos", json=dict(category="fire", description="x", lat=99, lon=0)).status_code == 422
    assert c.post("/auth/register", json={"email": "z@x.in", "password": "password123", "name": "Z", "phone": "12345"}).status_code == 422

    # User sees only own supplies; admin sees all
    iid_u1 = stock(w, who="u1")
    stock(w, who="u2")
    assert len(w["u1"].get("/inventory").json()) == 1
    assert len(w["admin"].get("/inventory").json()) == 2
    assert w["u2"].patch(f"/inventory/{iid_u1}/quantity", json={"delta": 5, "reason": "steal"}).status_code == 403
    assert w["admin"].post(f"/inventory/{iid_u1}/reject").json()["verified"] is False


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
    stock(world, who="u2")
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
    iid = stock(w, who="u2")
    w["admin"].post(f"/inventory/{iid}/verify")
    w["admin"].post("/vehicles", json=dict(plate="TS01", category="van", capacity=900, **HYD))
    s = sos(w, who="u1")
    aid = w["admin"].post(f"/sos/{s['id']}/orchestrate").json()["allocation_ids"][0]
    w["admin"].post(f"/allocations/{aid}/approve")
    mid = w["admin"].post(f"/allocations/{aid}/dispatch").json()["mission_id"]
    # Find assigned user (u1, u2, or u3)
    for uname in ("u1", "u2", "u3"):
        if w[uname].get("/missions").json():
            assignee = w[uname]
            break
    assignee.post("/guardian/consent", json={"mission_id": mid})
    assignee.post(f"/missions/{mid}/transition", json={"to": "ACCEPTED"})
    scan = w["admin"].post("/guardian/scan?checkin_minutes=0&connectivity_minutes=0").json()
    alert_types = {a["type"] for a in scan["alerts"]}
    assert "missed_checkin" in alert_types and "connectivity_loss" in alert_types
    assignee.post("/guardian/sos", json={"mission_id": mid})
    assert any(n["kind"] == "responder_sos" for n in w["admin"].get("/notifications").json())
    assert assignee.post(f"/missions/{mid}/transition", json={"to": "CANCELLED"}).status_code == 403
    assert w["admin"].post(f"/missions/{mid}/transition", json={"to": "CANCELLED"}).status_code == 200
    inv = w["u2"].get("/inventory").json()[0]
    assert inv["reserved"] == 0 and w["u1"].get("/sos/mine").json()[0]["status"] == "TRIAGED"


def test_simulation_isolated_from_live(world):
    w = world
    r = w["admin"].post("/simulation/start", json={"disaster": "flood", "severity": 3, "n_requests": 6})
    assert r.status_code == 201 and "NOT LIVE" in r.json()["label"]
    assert w["admin"].get("/dashboard").json()["sos_total"] == 0
    assert w["admin"].get("/dashboard?mode=simulation").json()["sos_total"] == 6
    assert w["admin"].post("/simulation/pause").status_code == 200
    assert w["admin"].post("/simulation/step").status_code == 409
    w["admin"].post("/simulation/resume")
    for _ in range(6):
        assert w["admin"].post("/simulation/step").json()["done"] is False
    after = w["admin"].get("/dashboard?mode=simulation").json()
    assert after["pending_allocations"] > 0 and after["agent_tasks"] >= 30
    assert w["admin"].get("/sos").json()["count"] == 0
    w["admin"].post("/simulation/reset")
    assert w["admin"].get("/dashboard?mode=simulation").json()["sos_total"] == 0


def test_realtime_ws_and_poll(world):
    w, c = world, world["client"]
    with pytest.raises(Exception):
        with c.websocket_connect("/ws?token=bad"):
            pass
    tok = w["admin"].h["Authorization"].split()[1]
    with c.websocket_connect(f"/ws?token={tok}") as ws:
        sos(w, who="u1")
        evt = ws.receive_json()
        assert evt["type"] in ("notification", "sos.created")
    assert any(e["type"] == "sos.created" for e in w["admin"].get("/events?since=0").json())
    assert w["u1"].get("/events?since=0").status_code == 200


def test_chatbot_two_role_permissions_and_sse(world):
    w = world
    iid = stock(w, who="u2")
    w["admin"].post(f"/inventory/{iid}/verify")
    s_u1 = sos(w, who="u1", description="User1 urgent water")
    s_u2 = sos(w, who="u2", description="User2 private request")
    aid = w["admin"].post(f"/sos/{s_u1['id']}/orchestrate").json()["allocation_ids"][0]

    # User 1 checks own request -> allowed, Basic mode, 112 notice
    r1 = w["u1"].post("/chat", json={"message": "What is my request status?", "lang": "en"})
    assert r1.status_code == 200 and "text/event-stream" in r1.headers["content-type"]
    done1 = [_json.loads(ln[6:]) for ln in r1.text.splitlines() if ln.startswith("data: ")][-1]
    assert done1["basic_mode"] is True and "112" in done1["text"] and "(Basic mode)" in done1["text"]

    # User 2 cannot inspect User 1's request via chatbot
    r2 = w["u2"].post("/chat", json={"message": f"explain priority for request #{s_u1['id']}", "lang": "en"})
    done2 = [_json.loads(ln[6:]) for ln in r2.text.splitlines() if ln.startswith("data: ")][-1]
    assert "Permission denied" in done2["text"]

    # Bot refuses mutations
    r3 = w["u1"].post("/chat", json={"message": f"approve allocation #{aid}", "lang": "en"})
    done3 = [_json.loads(ln[6:]) for ln in r3.text.splitlines() if ln.startswith("data: ")][-1]
    assert "read-only" in done3["text"].lower()

    # Tool layer blocks User from admin tools; allows only own tasks
    with SessionLocal() as db:
        u2_obj = db.get(m.User, w["u2"].id)
        d_res, _ = chatbot.execute_tool(db, u2_obj, "dashboard_summary", {})
        a_res, _ = chatbot.execute_tool(db, u2_obj, "explain_allocation", {"allocation_id": aid})
        assert "Permission denied" in d_res["error"]
        assert "Permission denied" in a_res["error"]
        db.commit()

    # Admin can inspect dashboard summary
    r_adm = w["admin"].post("/chat", json={"message": "Summarise live dashboard", "lang": "en"})
    done_adm = [_json.loads(ln[6:]) for ln in r_adm.text.splitlines() if ln.startswith("data: ")][-1]
    assert "LIVE summary" in done_adm["text"] and "(Basic mode)" in done_adm["text"]

    # History + audit check
    assert len(w["u1"].get("/chat/history").json()) >= 2
    assert w["u1"].delete("/chat/history").json()["cleared"] is True
    acts = [a["action"] for a in w["admin"].get("/audit?limit=100").json()]
    assert "chat.tool_call" in acts and s_u2["id"] != s_u1["id"]


def test_api_prefix_routes(world):
    w, c = world, world["client"]
    assert c.get("/api/health").json() == {"ok": True}
    tok = c.post("/api/auth/login", json={"email": "admin@x.in", "password": "password123"}).json()["access_token"]
    h = {"Authorization": f"Bearer {tok}"}
    assert c.get("/api/me", headers=h).json()["role"] == "admin"
    assert c.get("/api/map/layers", headers=h).status_code == 200
    assert w["u1"].post("/api/sos", json=dict(category="drinking_water", description="api prefix test", **HYD)).status_code == 201


def test_concurrent_audit_hash_chain(world):
    from concurrent.futures import ThreadPoolExecutor
    from app.core import audit, verify_chain

    def worker(i: int):
        with SessionLocal() as db:
            # Simulate prior SELECT inside transaction (like Depends(current_user))
            db.query(m.User).first()
            audit(db, None, f"concurrent.step_{i}", "test", i)
            db.commit()

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(worker, range(12)))

    with SessionLocal() as db:
        ok, bad = verify_chain(db)
        assert ok is True, f"Audit chain broke at record {bad}"


def test_login_email_normalization(world):
    c = world["client"]
    r = c.post("/auth/login", json={"email": "  ADMIN@X.IN ", "password": "password123"})
    assert r.status_code == 200
    assert r.json()["role"] == "admin"
