import os, re, asyncio, hashlib, pathlib, random
from contextlib import asynccontextmanager
from datetime import datetime, timezone, timedelta
from typing import Optional, Literal
from fastapi import FastAPI, Depends, HTTPException, UploadFile, File, WebSocket, WebSocketDisconnect, Query
from pydantic import BaseModel, Field
from sqlalchemy import update, delete
from . import models as m, rules, agents as ag
from .core import (COMMAND, require, current_user, create_user, check_pw, make_token, decode, limit, audit,
                   verify_chain, notify, notify_command, publish, visible, haversine, EVENTS)
from .db import engine, get_db, SessionLocal

UPLOAD_DIR = pathlib.Path(os.getenv("UPLOAD_DIR", "./uploads"))
PHONE = r"^(\+91|0)?[6-9]\d{9}$"
EMAIL = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"
DISCLAIMER = ("Recorded by ReliefMesh AI. This does NOT confirm that emergency services were notified and does not "
              "replace India's emergency number 112.")


@asynccontextmanager
async def lifespan(app):
    m.Base.metadata.create_all(engine)
    if os.getenv("ADMIN_EMAIL") and os.getenv("ADMIN_PASSWORD"):
        with SessionLocal() as db:
            if not db.query(m.User).filter_by(email=os.environ["ADMIN_EMAIL"].lower()).first():
                create_user(db, os.environ["ADMIN_EMAIL"], os.environ["ADMIN_PASSWORD"], "Administrator", "admin")
                db.commit()
    yield


app = FastAPI(title="ReliefMesh AI", version="0.1.0", lifespan=lifespan)


def get_or_404(db, model, id_):
    o = db.get(model, id_)
    if not o:
        raise HTTPException(404, f"{model.__name__} {id_} not found")
    return o


def cmd(db, kind, body):
    notify_command(db, kind, body)


# ================= AUTH =================
class Reg(BaseModel):
    email: str = Field(pattern=EMAIL)
    password: str = Field(min_length=8, max_length=128)
    name: str = Field(min_length=1, max_length=80)
    phone: Optional[str] = Field(None, pattern=PHONE)
    lang: Literal["en", "hi", "te"] = "en"


class AdminUser(Reg):
    role: Literal[m.ROLES]
    org: Optional[str] = None


class Login(BaseModel):
    email: str
    password: str


def tokens(u):
    return {"access_token": make_token(u), "refresh_token": make_token(u, "refresh"), "role": u.role, "user_id": u.id}


@app.post("/auth/register", dependencies=[Depends(limit(20))], status_code=201)
def register(b: Reg, db=Depends(get_db)):
    if db.query(m.User).filter_by(email=b.email.lower()).first():
        raise HTTPException(409, "Email already registered")
    u = create_user(db, b.email, b.password, b.name, "citizen", phone=b.phone, lang=b.lang)  # public = citizen only
    audit(db, u, "user.register", "user", u.id)
    db.commit()
    return tokens(u)


@app.post("/auth/login", dependencies=[Depends(limit(20))])
def login(b: Login, db=Depends(get_db)):
    u = db.query(m.User).filter_by(email=b.email.lower()).first()
    if not u or not u.active or not check_pw(b.password, u.pw_hash):
        raise HTTPException(401, "Invalid credentials")
    return tokens(u)


@app.post("/auth/refresh")
def refresh(body: dict, db=Depends(get_db)):
    u = db.get(m.User, int(decode(body.get("refresh_token", ""), "refresh")["sub"]))
    if not u or not u.active:
        raise HTTPException(401, "Unknown user")
    return tokens(u)


@app.post("/admin/users", status_code=201)
def admin_create_user(b: AdminUser, db=Depends(get_db), a=Depends(require("admin"))):
    if db.query(m.User).filter_by(email=b.email.lower()).first():
        raise HTTPException(409, "Email already registered")
    u = create_user(db, b.email, b.password, b.name, b.role, phone=b.phone, lang=b.lang, org=b.org)
    audit(db, a, "user.create", "user", u.id, role=b.role)
    db.commit()
    return {"id": u.id, "role": u.role}


@app.get("/me")
def me(u=Depends(current_user)):
    return {"id": u.id, "name": u.name, "role": u.role, "lang": u.lang}


# ================= SOS =================
class SosIn(BaseModel):
    category: Literal[rules.CATEGORIES]
    description: str = Field(min_length=3, max_length=2000)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    people: int = Field(1, ge=1, le=10000)
    medical: bool = False
    vulnerable: bool = False
    isolated: bool = False
    alternative_support: bool = False


def sos_dict(s):
    return {c.name: getattr(s, c.name) for c in s.__table__.columns}


@app.post("/sos", status_code=201, dependencies=[Depends(limit(30))])
def create_sos(b: SosIn, db=Depends(get_db), u=Depends(require("citizen", "volunteer"))):
    s = m.Sos(user_id=u.id, **b.model_dump())
    db.add(s)
    db.flush()
    audit(db, u, "sos.create", "sos", s.id, category=b.category)
    notify(db, u.id, "received", ag.render("received", u.lang, id=s.id, status=s.status), u.lang)
    cmd(db, "new_sos", f"New SOS #{s.id} ({b.category}, {b.people} people), user-reported, unverified")
    db.commit()
    publish("sos.created", {"id": s.id, "category": s.category})
    return {"id": s.id, "status": s.status, "disclaimer": DISCLAIMER}


@app.get("/sos/mine")
def my_sos(db=Depends(get_db), u=Depends(current_user)):
    return [sos_dict(s) for s in db.query(m.Sos).filter_by(user_id=u.id).order_by(m.Sos.id.desc())]


@app.get("/sos")
def list_sos(status: Optional[str] = None, category: Optional[str] = None, min_priority: float = 0,
             mode: Literal["live", "simulation"] = "live", db=Depends(get_db),
             u=Depends(require(*COMMAND, "ngo_operator", "hospital_operator"))):
    q = db.query(m.Sos).filter(m.Sos.is_simulated == (mode == "simulation"))
    if status:
        q = q.filter(m.Sos.status == status)
    if category:
        q = q.filter(m.Sos.category == category)
    rows = [s for s in q.order_by(m.Sos.id.desc()) if (s.priority_score or 0) >= min_priority]
    return {"mode": mode, "count": len(rows), "items": [sos_dict(s) for s in rows]}


@app.post("/sos/{sid}/cancel")
def cancel_sos(sid: int, db=Depends(get_db), u=Depends(current_user)):
    s = get_or_404(db, m.Sos, sid)
    if s.user_id != u.id and u.role not in COMMAND:
        raise HTTPException(403, "Not your request")
    if s.status not in ("RECEIVED", "TRIAGED"):
        raise HTTPException(409, f"Cannot cancel in status {s.status}")
    s.status = "CANCELLED"
    audit(db, u, "sos.cancel", "sos", s.id)
    db.commit()
    return {"status": s.status}


@app.post("/sos/{sid}/orchestrate")
def orchestrate(sid: int, db=Depends(get_db), u=Depends(require(*COMMAND))):
    s = get_or_404(db, m.Sos, sid)
    if s.status not in ("RECEIVED", "TRIAGED"):
        raise HTTPException(409, f"SOS already in status {s.status}")
    o = ag.Orchestrator(db)
    res, ctx, st = o.plan_sos(s)
    created = []
    if st == "OK":
        for p in ctx["allocation"]["proposals"]:
            if p["quantity"] <= 0 or db.query(m.Allocation).filter(
                    m.Allocation.sos_id == s.id, m.Allocation.category == p["category"],
                    m.Allocation.status.in_(["PROPOSED", "APPROVED", "DISPATCHED"])).first():
                continue  # prevents duplicate allocations
            a = m.Allocation(sos_id=s.id, inventory_id=p["inventory_id"], category=p["category"],
                             quantity=p["quantity"], demand=p["demand"], explanation=p)
            db.add(a)
            db.flush()
            created.append(a.id)
            audit(db, u, "allocation.proposed", "allocation", a.id, quantity=a.quantity)
    text, fb = o.narrate(res)
    audit(db, u, "sos.orchestrated", "sos", s.id, status=st)
    db.commit()
    publish("agents.completed", {"sos_id": s.id, "status": st})
    return {"status": st, "priority": s.priority_label, "score": s.priority_score, "allocation_ids": created,
            "agents": [r.model_dump(mode="json") for r in res],
            "summary": {"text": text, "ai_generated": not fb, "fallback": fb},
            "note": "Proposals only: a human operator must approve before any stock is reserved."}


# ================= INVENTORY =================
class InvIn(BaseModel):
    facility: str = Field(min_length=1, max_length=120)
    facility_type: Literal["warehouse", "hospital", "ngo", "shelter", "distribution_centre", "medical_supply"] = "warehouse"
    org: Optional[str] = None
    category: Literal[rules.RESOURCE_CATEGORIES]
    name: str = Field(min_length=1, max_length=120)
    unit: str = Field(min_length=1, max_length=20)
    quantity: int = Field(ge=0)
    low_stock_at: int = Field(0, ge=0)
    expiry: Optional[str] = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


INV_ROLES = ("warehouse_manager", "ngo_operator", "hospital_operator", *COMMAND)


def inv_dict(i):
    d = {c.name: getattr(i, c.name) for c in i.__table__.columns}
    d["available"] = i.quantity - i.reserved
    return d


@app.post("/inventory", status_code=201)
def add_inventory(b: InvIn, db=Depends(get_db), u=Depends(require(*INV_ROLES))):
    i = m.Inventory(owner_id=u.id, **b.model_dump())
    db.add(i)
    db.flush()
    db.add(m.StockMove(inventory_id=i.id, delta=b.quantity, reason="initial stock", user_id=u.id))
    audit(db, u, "inventory.create", "inventory", i.id, quantity=b.quantity)
    db.commit()
    return inv_dict(i)


def own_or_cmd(i, u):
    if u.role not in COMMAND and i.owner_id != u.id:
        raise HTTPException(403, "You can only manage your own inventory")


@app.get("/inventory")
def list_inventory(category: Optional[str] = None, q: Optional[str] = None, mine: bool = False,
                   mode: Literal["live", "simulation"] = "live", db=Depends(get_db), u=Depends(require(*INV_ROLES))):
    qs = db.query(m.Inventory).filter(m.Inventory.is_simulated == (mode == "simulation"))
    if category:
        qs = qs.filter(m.Inventory.category == category)
    if mine or u.role == "warehouse_manager":
        qs = qs.filter(m.Inventory.owner_id == u.id)
    rows = [i for i in qs if not q or q.lower() in (i.name + i.facility).lower()]
    return [inv_dict(i) for i in rows]


class Delta(BaseModel):
    delta: int
    reason: str = Field(min_length=3, max_length=200)


@app.patch("/inventory/{iid}/quantity")
def adjust(iid: int, b: Delta, db=Depends(get_db), u=Depends(require(*INV_ROLES))):
    i = get_or_404(db, m.Inventory, iid)
    own_or_cmd(i, u)
    r = db.execute(update(m.Inventory).where(m.Inventory.id == iid, m.Inventory.quantity + b.delta >= m.Inventory.reserved)
                   .values(quantity=m.Inventory.quantity + b.delta))
    if r.rowcount != 1:
        raise HTTPException(409, "Would drop stock below reserved quantity")
    db.add(m.StockMove(inventory_id=iid, delta=b.delta, reason=b.reason, user_id=u.id))
    audit(db, u, "inventory.adjust", "inventory", iid, delta=b.delta)
    db.commit()
    db.refresh(i)
    if i.quantity - i.reserved <= i.low_stock_at:
        cmd(db, "low_stock", f"Low stock: {i.name} at {i.facility} ({i.quantity - i.reserved} {i.unit} available)")
        db.commit()
    return inv_dict(i)


@app.get("/inventory/{iid}/history")
def history(iid: int, db=Depends(get_db), u=Depends(require(*INV_ROLES))):
    own_or_cmd(get_or_404(db, m.Inventory, iid), u)
    return [{"delta": s.delta, "reason": s.reason, "at": s.created_at} for s in
            db.query(m.StockMove).filter_by(inventory_id=iid).order_by(m.StockMove.id)]


@app.post("/inventory/{iid}/verify")
def verify_inventory(iid: int, db=Depends(get_db), u=Depends(require(*COMMAND))):
    i = get_or_404(db, m.Inventory, iid)
    i.verified = True
    audit(db, u, "inventory.verify", "inventory", iid)
    db.commit()
    return inv_dict(i)


@app.get("/inventory/nearest/search")
def nearest(category: str, lat: float, lon: float, limit_: int = Query(5, alias="limit"), db=Depends(get_db),
            u=Depends(require(*INV_ROLES, "responder", "driver"))):
    return ag.t_search_inventory(db, category, lat, lon, False, limit_)


# ================= VEHICLES / CLOSURES =================
class VehIn(BaseModel):
    plate: str = Field(min_length=3, max_length=20)
    category: Literal[rules.VEHICLE_CATEGORIES]
    capacity: int = Field(gt=0)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


@app.post("/vehicles", status_code=201)
def add_vehicle(b: VehIn, db=Depends(get_db), u=Depends(require(*COMMAND, "ngo_operator"))):
    if db.query(m.Vehicle).filter_by(plate=b.plate).first():
        raise HTTPException(409, "Plate already registered")
    v = m.Vehicle(**b.model_dump())
    db.add(v)
    db.flush()
    audit(db, u, "vehicle.create", "vehicle", v.id)
    db.commit()
    return {"id": v.id}


@app.get("/vehicles")
def vehicles(mode: Literal["live", "simulation"] = "live", db=Depends(get_db), u=Depends(require(*COMMAND, "ngo_operator"))):
    return [{c.name: getattr(v, c.name) for c in v.__table__.columns}
            for v in db.query(m.Vehicle).filter(m.Vehicle.is_simulated == (mode == "simulation"))]


class ClosureIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    radius_km: float = Field(1.0, gt=0, le=50)


@app.post("/closures", status_code=201)
def add_closure(b: ClosureIn, db=Depends(get_db), u=Depends(require(*COMMAND))):
    c = m.Closure(**b.model_dump(), verified=True)  # operator-entered closures are treated as verified
    db.add(c)
    db.flush()
    audit(db, u, "closure.create", "closure", c.id)
    db.commit()
    return {"id": c.id}


# ================= ALLOCATIONS =================
def alloc_dict(a):
    return {c.name: getattr(a, c.name) for c in a.__table__.columns}


@app.get("/allocations")
def allocations(status: Optional[str] = None, db=Depends(get_db), u=Depends(require(*COMMAND))):
    q = db.query(m.Allocation)
    return [alloc_dict(a) for a in (q.filter_by(status=status) if status else q).order_by(m.Allocation.id.desc())]


def release(db, a):
    db.execute(update(m.Inventory).where(m.Inventory.id == a.inventory_id, m.Inventory.reserved >= a.quantity)
               .values(reserved=m.Inventory.reserved - a.quantity))


@app.post("/allocations/{aid}/approve")
def approve(aid: int, db=Depends(get_db), u=Depends(require(*COMMAND))):
    a = get_or_404(db, m.Allocation, aid)
    if a.status != "PROPOSED":
        raise HTTPException(409, f"Allocation is {a.status}")
    r = db.execute(update(m.Inventory).where(m.Inventory.id == a.inventory_id,
                                              m.Inventory.quantity - m.Inventory.reserved >= a.quantity)
                   .values(reserved=m.Inventory.reserved + a.quantity))  # atomic: cannot oversubscribe
    if r.rowcount != 1:
        raise HTTPException(409, "Insufficient unreserved stock; re-run orchestration")
    a.status, a.approved_by = "APPROVED", u.id
    audit(db, u, "allocation.approved", "allocation", a.id, quantity=a.quantity)
    db.commit()
    return alloc_dict(a)


@app.post("/allocations/{aid}/reject")
def reject(aid: int, db=Depends(get_db), u=Depends(require(*COMMAND))):
    a = get_or_404(db, m.Allocation, aid)
    if a.status != "PROPOSED":
        raise HTTPException(409, f"Allocation is {a.status}")
    a.status = "REJECTED"
    audit(db, u, "allocation.rejected", "allocation", a.id)
    db.commit()
    return alloc_dict(a)


@app.post("/allocations/{aid}/dispatch", status_code=201)
def dispatch(aid: int, db=Depends(get_db), u=Depends(require(*COMMAND))):
    a = get_or_404(db, m.Allocation, aid)
    if a.status != "APPROVED":
        raise HTTPException(409, "Only APPROVED allocations can be dispatched")
    s, inv, o = db.get(m.Sos, a.sos_id), db.get(m.Inventory, a.inventory_id), ag.Orchestrator(db)
    ctx = {"sos": s, "inventory": inv, "allocation": a}
    fleet = o.step(ag.FleetCoordination(), ctx, f"allocation #{a.id}")
    if fleet.status != "SUCCESS" or not fleet.output.get("vehicle_id") or not fleet.output.get("responder_id"):
        db.commit()
        raise HTTPException(409, {"error": "No available vehicle/responder", "agent": fleet.model_dump(mode="json")})
    veh = db.get(m.Vehicle, fleet.output["vehicle_id"])
    ctx["vehicle"] = veh
    route = o.step(ag.RouteIntelligence(), ctx, f"route for allocation #{a.id}")
    mi = m.Mission(allocation_id=a.id, vehicle_id=veh.id, responder_id=fleet.output["responder_id"], status="CREATED",
                   route=route.output, eta_min=route.output.get("eta_min"), distance_km=route.output.get("distance_km"))
    db.add(mi)
    db.flush()
    for st in ("APPROVED", "ASSIGNED"):  # operator dispatch = human approval of the mission
        mi.status = st
        audit(db, u, f"mission.{st.lower()}", "mission", mi.id)
    veh.available = False
    resp = db.get(m.User, mi.responder_id)
    resp.available = False
    a.status, s.status = "DISPATCHED", "ASSIGNED"
    notify(db, resp.id, "mission", ag.render("mission", resp.lang, id=mi.id), resp.lang)
    if s.user_id:
        c = db.get(m.User, s.user_id)
        notify(db, c.id, "assigned", ag.render("assigned", c.lang, id=s.id, status=s.status), c.lang)
    db.commit()
    publish("mission.assigned", {"mission_id": mi.id})
    return {"mission_id": mi.id, "status": mi.status, "vehicle": veh.plate, "responder_id": resp.id,
            "route": route.output, "route_warnings": route.warnings, "fleet_warnings": fleet.warnings}


# ================= MISSIONS =================
def mission_dict(mi):
    return {c.name: getattr(mi, c.name) for c in mi.__table__.columns}


@app.get("/missions")
def missions(db=Depends(get_db), u=Depends(current_user)):
    q = db.query(m.Mission)
    if u.role not in COMMAND:
        if u.role not in ("responder", "driver"):
            raise HTTPException(403, "Not permitted")
        q = q.filter_by(responder_id=u.id)
    return [mission_dict(x) for x in q.order_by(m.Mission.id.desc())]


class Transition(BaseModel):
    to: Literal["ACCEPTED", "IN_TRANSIT", "ARRIVED", "CANCELLED", "FAILED"]
    note: Optional[str] = Field(None, max_length=300)


NEXT = {"ASSIGNED": ("ACCEPTED", "CANCELLED", "FAILED"), "ACCEPTED": ("IN_TRANSIT", "CANCELLED", "FAILED"),
        "IN_TRANSIT": ("ARRIVED", "CANCELLED", "FAILED"), "ARRIVED": ("FAILED",)}


def end_mission(db, mi, a):
    for c in db.query(m.Consent).filter_by(mission_id=mi.id, active=True):
        c.active = False  # stop tracking
    db.execute(delete(m.Location).where(m.Location.mission_id == mi.id))  # minimise retention
    db.get(m.Vehicle, mi.vehicle_id).available = True
    db.get(m.User, mi.responder_id).available = True


@app.post("/missions/{mid}/transition")
def transition(mid: int, b: Transition, db=Depends(get_db), u=Depends(current_user)):
    mi = get_or_404(db, m.Mission, mid)
    a, s = db.get(m.Allocation, mi.allocation_id), None
    s = db.get(m.Sos, a.sos_id)
    if b.to in ("CANCELLED", "FAILED"):
        if u.role not in COMMAND:
            raise HTTPException(403, "Only command can cancel or fail a mission")
    elif mi.responder_id != u.id:
        raise HTTPException(403, "Only the assigned responder can update this mission")
    if b.to not in NEXT.get(mi.status, ()):
        raise HTTPException(409, f"Illegal transition {mi.status} → {b.to}")
    mi.status = b.to
    if b.to == "IN_TRANSIT":
        s.status = "IN_PROGRESS"
    if b.to in ("CANCELLED", "FAILED"):
        release(db, a)
        a.status, s.status = b.to, "TRIAGED"
        end_mission(db, mi, a)
    audit(db, u, f"mission.{b.to.lower()}", "mission", mi.id, note=b.note)
    db.commit()
    publish("mission.updated", {"mission_id": mi.id, "status": mi.status})
    return mission_dict(mi)


MAGIC = {"image/png": (b"\x89PNG\r\n\x1a\n", 0), "image/jpeg": (b"\xff\xd8\xff", 0), "image/webp": (b"WEBP", 8)}


@app.post("/missions/{mid}/evidence", status_code=201)
def evidence(mid: int, file: UploadFile = File(...), db=Depends(get_db), u=Depends(require("responder", "driver"))):
    mi = get_or_404(db, m.Mission, mid)
    if mi.responder_id != u.id or mi.status != "ARRIVED":
        raise HTTPException(409, "Evidence can be attached by the assigned responder after ARRIVED")
    data = file.file.read(2_000_001)
    if len(data) > 2_000_000:
        raise HTTPException(413, "File over 2 MB")
    sig = MAGIC.get(file.content_type)
    if not sig or data[sig[1]:sig[1] + len(sig[0])] != sig[0]:
        raise HTTPException(415, "Only PNG/JPEG/WebP images whose content matches their type are accepted")
    h = hashlib.sha256(data).hexdigest()
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    path = UPLOAD_DIR / f"{h}.{file.content_type.split('/')[1]}"
    path.write_bytes(data)
    e = m.Evidence(mission_id=mid, sha256=h, path=str(path), content_type=file.content_type, uploaded_by=u.id)
    db.add(e)
    db.flush()
    audit(db, u, "evidence.upload", "mission", mid, sha256=h)
    db.commit()
    return {"id": e.id, "sha256": h}


class VerifyIn(BaseModel):
    quantity_delivered: int = Field(ge=0)
    note: Optional[str] = Field(None, max_length=300)


@app.post("/missions/{mid}/verify")
def verify(mid: int, b: VerifyIn, db=Depends(get_db), u=Depends(current_user)):
    mi = get_or_404(db, m.Mission, mid)
    a = db.get(m.Allocation, mi.allocation_id)
    s = db.get(m.Sos, a.sos_id)
    recipient = u.role == "citizen" and s.user_id == u.id
    if not (recipient or u.role in COMMAND):
        raise HTTPException(403, "Only the recipient or an authorised operator can verify delivery")
    r = ag.Orchestrator(db).step(ag.VerificationAudit(), {"mission": mi, "allocation": a, "quantity": b.quantity_delivered},
                                 f"verify mission #{mid}")
    if r.output.get("issues"):
        db.commit()
        raise HTTPException(422, {"error": "Verification failed", "issues": r.output["issues"]})
    db.add(m.Delivery(mission_id=mid, quantity=b.quantity_delivered, recipient_confirmed=recipient,
                      verified_by=u.id, note=b.note))
    mi.status = "VERIFIED"
    audit(db, u, "mission.verified", "mission", mid, recipient_confirmed=recipient)
    db.commit()
    return {"status": mi.status, "recipient_confirmed": recipient, "audit": r.output["summary"]}


@app.post("/missions/{mid}/complete")
def complete(mid: int, db=Depends(get_db), u=Depends(require(*COMMAND))):
    mi = get_or_404(db, m.Mission, mid)
    if mi.status != "VERIFIED":
        raise HTTPException(409, "Delivery must be VERIFIED before completion")
    a = db.get(m.Allocation, mi.allocation_id)
    r = db.execute(update(m.Inventory).where(m.Inventory.id == a.inventory_id, m.Inventory.quantity >= a.quantity,
                                              m.Inventory.reserved >= a.quantity)
                   .values(quantity=m.Inventory.quantity - a.quantity, reserved=m.Inventory.reserved - a.quantity))
    if r.rowcount != 1:
        raise HTTPException(409, "Inventory inconsistent with reservation")
    db.add(m.StockMove(inventory_id=a.inventory_id, delta=-a.quantity, reason=f"delivery mission #{mid}", user_id=u.id))
    mi.status, a.status = "COMPLETED", "DELIVERED"
    s = db.get(m.Sos, a.sos_id)
    db.flush()  # autoflush is off: make the DELIVERED status visible to the count below
    open_allocs = db.query(m.Allocation).filter(m.Allocation.sos_id == s.id,
                                                m.Allocation.status.in_(["PROPOSED", "APPROVED", "DISPATCHED"])).count()
    if not open_allocs:
        s.status = "RESOLVED"
    end_mission(db, mi, a)
    audit(db, u, "mission.completed", "mission", mid)
    if s.user_id:
        c = db.get(m.User, s.user_id)
        notify(db, c.id, "delivered", ag.render("delivered", c.lang, id=s.id, status=s.status), c.lang)
    inv = db.get(m.Inventory, a.inventory_id)
    db.commit()
    if inv.quantity - inv.reserved <= inv.low_stock_at:
        cmd(db, "low_stock", f"Low stock: {inv.name} at {inv.facility}")
        db.commit()
    publish("mission.completed", {"mission_id": mid})
    return mission_dict(mi)


# ================= GUARDIAN =================
class ConsentIn(BaseModel):
    mission_id: int
    granted: bool = True


class LocIn(BaseModel):
    mission_id: int
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    accuracy_m: Optional[float] = Field(None, ge=0)
    battery_pct: Optional[int] = Field(None, ge=0, le=100)


ACTIVE = ("ASSIGNED", "ACCEPTED", "IN_TRANSIT", "ARRIVED")


def my_mission(db, mid, u):
    mi = get_or_404(db, m.Mission, mid)
    if mi.responder_id != u.id:
        raise HTTPException(403, "Not your mission")
    return mi


@app.post("/guardian/consent")
def consent(b: ConsentIn, db=Depends(get_db), u=Depends(require("responder", "driver"))):
    my_mission(db, b.mission_id, u)
    db.query(m.Consent).filter_by(user_id=u.id, mission_id=b.mission_id, active=True).update({"active": False})
    if b.granted:
        db.add(m.Consent(user_id=u.id, mission_id=b.mission_id))
    audit(db, u, "tracking.consent" if b.granted else "tracking.revoke", "mission", b.mission_id)
    db.commit()
    return {"tracking": b.granted}


@app.post("/guardian/location", status_code=201)
def location(b: LocIn, db=Depends(get_db), u=Depends(require("responder", "driver"))):
    mi = my_mission(db, b.mission_id, u)
    if mi.status not in ACTIVE or not db.query(m.Consent).filter_by(user_id=u.id, mission_id=mi.id, active=True).first():
        raise HTTPException(403, "Location sharing needs your active consent on an active mission")
    db.add(m.Location(user_id=u.id, mission_id=mi.id, lat=b.lat, lon=b.lon, accuracy_m=b.accuracy_m,
                      battery_pct=b.battery_pct, simulated=db.get(m.User, u.id).is_simulated))
    db.commit()
    publish("responder.location", {"mission_id": mi.id})
    return {"ok": True}


@app.post("/guardian/checkin", status_code=201)
def checkin(body: dict, db=Depends(get_db), u=Depends(require("responder", "driver"))):
    mi = my_mission(db, int(body.get("mission_id", 0)), u)
    st = body.get("status", "OK")
    if st not in ("OK", "HELP") or mi.status not in ACTIVE:
        raise HTTPException(422, "status must be OK or HELP on an active mission")
    db.add(m.CheckIn(user_id=u.id, mission_id=mi.id, status=st))
    if st == "HELP":
        cmd(db, "escalation", f"HELP requested by {u.name} on mission #{mi.id}: contact and verify now")
    audit(db, u, f"checkin.{st.lower()}", "mission", mi.id)
    db.commit()
    return {"recorded": st}


@app.post("/guardian/sos", status_code=201)
def responder_sos(body: dict, db=Depends(get_db), u=Depends(require("responder", "driver"))):
    mi = my_mission(db, int(body.get("mission_id", 0)), u)
    cmd(db, "responder_sos", f"EMERGENCY SOS from {u.name} on mission #{mi.id}")
    audit(db, u, "responder.sos", "mission", mi.id)
    db.commit()
    publish("responder.sos", {"mission_id": mi.id})
    return {"escalated_to": "command centre operators (in-app). Also call 112 if in immediate danger."}


def freshness(age_s):
    return "LIVE" if age_s < 120 else "STALE"


@app.get("/guardian/responders")
def guardian_view(db=Depends(get_db), u=Depends(require(*COMMAND))):
    out = []
    for c in db.query(m.Consent).filter_by(active=True):
        loc = db.query(m.Location).filter_by(user_id=c.user_id, mission_id=c.mission_id).order_by(m.Location.id.desc()).first()
        audit(db, u, "location.access", "user", c.user_id, mission_id=c.mission_id)
        row = {"user_id": c.user_id, "mission_id": c.mission_id, "location": None, "freshness": "UNKNOWN"}
        if loc:
            t = loc.created_at if loc.created_at.tzinfo else loc.created_at.replace(tzinfo=timezone.utc)
            age = (datetime.now(timezone.utc) - t).total_seconds()
            row.update(location={"lat": loc.lat, "lon": loc.lon, "accuracy_m": loc.accuracy_m, "age_s": int(age),
                                 "battery_pct": loc.battery_pct}, freshness="SIMULATED" if loc.simulated else freshness(age))
        out.append(row)
    db.commit()
    return out


@app.post("/guardian/scan")
def scan(checkin_minutes: float = int(os.getenv("CHECKIN_MINUTES", "30")), db=Depends(get_db), u=Depends(require(*COMMAND))):
    """Raises verification alerts. A missed check-in or GPS gap is NOT evidence of injury."""
    now_ = datetime.now(timezone.utc)
    alerts = []
    for mi in db.query(m.Mission).filter(m.Mission.status.in_(ACTIVE[1:])):
        last = db.query(m.CheckIn).filter_by(mission_id=mi.id).order_by(m.CheckIn.id.desc()).first()
        ref = (last or mi).created_at
        ref = ref if ref.tzinfo else ref.replace(tzinfo=timezone.utc)
        if (now_ - ref).total_seconds() > checkin_minutes * 60:
            tag = f"Check-in overdue on mission #{mi.id}"
            if not db.query(m.Notification).filter(m.Notification.kind == "missed_checkin",
                                                   m.Notification.body.like(tag + "%"),
                                                   m.Notification.created_at > now_ - timedelta(minutes=max(checkin_minutes, 1))).first():
                cmd(db, "missed_checkin", f"{tag}. Contact the responder to verify status; this does not indicate injury.")
            alerts.append({"mission_id": mi.id, "type": "missed_checkin"})
    db.commit()
    return {"alerts": alerts}


# ================= NOTIFICATIONS / AUDIT / AGENTS / DASHBOARD =================
@app.get("/notifications")
def notifications(db=Depends(get_db), u=Depends(current_user)):
    rows = db.query(m.Notification).filter_by(user_id=u.id).order_by(m.Notification.id.desc()).limit(100).all()
    out = [{"id": n.id, "kind": n.kind, "body": n.body, "lang": n.lang, "status": n.status, "at": n.created_at} for n in rows]
    for n in rows:
        if n.status == "SENT":
            n.status = "DELIVERED"
    db.commit()
    return out


@app.post("/notifications/{nid}/read")
def read(nid: int, db=Depends(get_db), u=Depends(current_user)):
    n = get_or_404(db, m.Notification, nid)
    if n.user_id != u.id:
        raise HTTPException(403, "Not yours")
    n.status = "READ"
    db.commit()
    return {"status": "READ"}


@app.get("/audit")
def audit_log(limit_: int = Query(100, alias="limit"), db=Depends(get_db), u=Depends(require(*COMMAND))):
    return [{"id": a.id, "action": a.action, "entity": a.entity, "entity_id": a.entity_id, "actor": a.actor_id,
             "hash": a.hash} for a in db.query(m.Audit).order_by(m.Audit.id.desc()).limit(limit_)]


@app.get("/audit/verify")
def audit_verify(db=Depends(get_db), u=Depends(require(*COMMAND))):
    ok, bad = verify_chain(db)
    return {"valid": ok, "first_bad_record": bad}


@app.get("/agents/tasks")
def agent_tasks(db=Depends(get_db), u=Depends(require(*COMMAND))):
    return [{"task_id": t.task_id, "agent": t.agent_id, "status": t.status, "confidence": t.confidence,
             "warnings": t.warnings, "requires_approval": t.requires_approval, "attempts": t.attempts,
             "duration_ms": t.duration_ms, "error": t.error, "input": t.input_summary}
            for t in db.query(m.AgentTask).order_by(m.AgentTask.id.desc()).limit(200)]


@app.get("/dashboard")
def dashboard(mode: Literal["live", "simulation"] = "live", db=Depends(get_db), u=Depends(require(*COMMAND))):
    sim = mode == "simulation"
    sos = db.query(m.Sos).filter(m.Sos.is_simulated == sim).all()
    openst = ("RECEIVED", "TRIAGED", "ASSIGNED", "IN_PROGRESS")
    op = [s for s in sos if s.status in openst]
    inv = db.query(m.Inventory).filter(m.Inventory.is_simulated == sim).all()
    stock = {}
    for i in inv:
        stock[i.category] = stock.get(i.category, 0) + i.quantity - i.reserved
    allocs = db.query(m.Allocation).join(m.Sos, m.Sos.id == m.Allocation.sos_id).filter(m.Sos.is_simulated == sim).all()
    mis = db.query(m.Mission).join(m.Allocation, m.Allocation.id == m.Mission.allocation_id) \
        .join(m.Sos, m.Sos.id == m.Allocation.sos_id).filter(m.Sos.is_simulated == sim).all()
    return {"mode": mode, "data_source": "simulation records only: NOT LIVE EMERGENCY DATA" if sim else "live database",
            "sos_total": len(sos), "sos_open": len(op), "sos_critical": sum(1 for s in op if s.priority_label == "CRITICAL"),
            "sos_resolved": sum(1 for s in sos if s.status == "RESOLVED"), "affected_people_open": sum(s.people for s in op),
            "available_stock": stock, "pending_allocations": sum(1 for a in allocs if a.status == "PROPOSED"),
            "shortage_units": sum(a.demand - a.quantity for a in allocs if a.status != "REJECTED"),
            "active_missions": sum(1 for x in mis if x.status in ACTIVE + ("VERIFIED",)),
            "completed_deliveries": sum(1 for x in mis if x.status == "COMPLETED"),
            "active_responders": db.query(m.Consent).filter_by(active=True).count() if not sim else 0,
            "agent_tasks": db.query(m.AgentTask).count()}


# ================= SIMULATION (digital twin; flagged is_simulated, never mixed with live) =================
SIM = {"state": "idle", "log": [], "pending": []}


def slog(msg):
    SIM["log"].append({"at": datetime.now(timezone.utc).isoformat(), "msg": msg})


class SimIn(BaseModel):
    disaster: Literal["flood", "cyclone", "earthquake", "landslide"] = "flood"
    severity: int = Field(3, ge=1, le=5)
    n_requests: int = Field(10, ge=1, le=100)
    radius_km: float = Field(15, gt=0, le=100)


@app.post("/simulation/start", status_code=201)
def sim_start(b: SimIn, db=Depends(get_db), u=Depends(require(*COMMAND))):
    if SIM["state"] in ("running", "paused"):
        raise HTTPException(409, "Simulation already active: reset first")
    rnd, (clat, clon) = random.Random(42 + b.severity), (17.668, 80.893)  # Bhadrachalam / Godavari belt, Telangana
    cats = ["drinking_water", "food_shortage", "medical_emergency", "trapped_person", "shelter", "flood"]
    ids = []
    for k in range(b.n_requests):
        s = m.Sos(category=rnd.choice(cats), description=f"[SIMULATED {b.disaster}] request {k + 1}",
                  lat=clat + rnd.uniform(-1, 1) * b.radius_km / 111, lon=clon + rnd.uniform(-1, 1) * b.radius_km / 111,
                  people=rnd.randint(2, 20 * b.severity), medical=rnd.random() < .25, vulnerable=rnd.random() < .3,
                  isolated=rnd.random() < .2 * b.severity / 3, is_simulated=True)
        db.add(s)
        db.flush()
        ids.append(s.id)
    for fac, (la, lo) in {"Khammam Depot": (17.2473, 80.1514), "Warangal Depot": (17.9689, 79.5941),
                          "Hyderabad Central": (17.385, 78.4867)}.items():
        for cat, qty in (("water", 4000), ("food", 3000), ("medicine", 300), ("firstaid", 300), ("shelter", 100), ("blanket", 500)):
            db.add(m.Inventory(facility=f"SIM {fac}", org="SIM Org", category=cat, name=f"SIM {cat}", unit=rules.UNITS[cat],
                               quantity=qty * b.severity // 3 + 50, lat=la, lon=lo, verified=True, is_simulated=True))
    for n, (cat, cap) in enumerate((("truck", 3000), ("van", 800), ("ambulance", 100), ("boat", 400))):
        db.add(m.Vehicle(plate=f"SIM-{n + 1}", category=cat, capacity=cap, lat=17.385, lon=78.4867, is_simulated=True))
    db.add(m.Closure(name="SIM bridge closure", lat=clat - .1, lon=clon - .2, radius_km=2, verified=True, is_simulated=True))
    for n in range(3):
        create_user(db, f"sim-responder{n}@sim.invalid", "!", f"SIM Responder {n + 1}", "responder", is_simulated=True).pw_hash = "!"
    SIM.update(state="running", pending=ids, log=[])
    slog(f"DEMO / SIMULATION MODE: {b.disaster} severity {b.severity}, {len(ids)} simulated requests created")
    audit(db, u, "simulation.start", "simulation", None, disaster=b.disaster)
    db.commit()
    return {"label": "DEMO / SIMULATION MODE — NOT LIVE EMERGENCY DATA", "sos_ids": ids, "before": dashboard("simulation", db, u)}


@app.post("/simulation/step")
def sim_step(db=Depends(get_db), u=Depends(require(*COMMAND))):
    if SIM["state"] != "running":
        raise HTTPException(409, f"Simulation is {SIM['state']}")
    if not SIM["pending"]:
        slog("All simulated requests processed by the agent swarm")
        return {"done": True, "after": dashboard("simulation", db, u)}
    s = db.get(m.Sos, SIM["pending"].pop(0))
    res, ctx, st = ag.Orchestrator(db).plan_sos(s)
    n = 0
    if st == "OK":
        for p in ctx["allocation"]["proposals"]:
            if p["quantity"] > 0:
                db.add(m.Allocation(sos_id=s.id, inventory_id=p["inventory_id"], category=p["category"],
                                    quantity=p["quantity"], demand=p["demand"], explanation=p))
                n += 1
    slog(f"SOS #{s.id} → {s.priority_label}; {n} allocation proposal(s) awaiting human approval")
    db.commit()
    return {"done": False, "sos_id": s.id, "priority": s.priority_label, "proposals": n, "remaining": len(SIM["pending"])}


@app.post("/simulation/pause")
def sim_pause(u=Depends(require(*COMMAND))):
    if SIM["state"] != "running":
        raise HTTPException(409, "Not running")
    SIM["state"] = "paused"
    slog("Paused")
    return {"state": "paused"}


@app.post("/simulation/resume")
def sim_resume(u=Depends(require(*COMMAND))):
    if SIM["state"] != "paused":
        raise HTTPException(409, "Not paused")
    SIM["state"] = "running"
    slog("Resumed")
    return {"state": "running"}


@app.get("/simulation/log")
def sim_log(u=Depends(require(*COMMAND))):
    return {"state": SIM["state"], "log": SIM["log"]}


@app.post("/simulation/reset")
def sim_reset(db=Depends(get_db), u=Depends(require(*COMMAND))):
    sids = [x for (x,) in db.query(m.Sos.id).filter_by(is_simulated=True)]
    aids = [x for (x,) in db.query(m.Allocation.id).filter(m.Allocation.sos_id.in_(sids))] if sids else []
    mids = [x for (x,) in db.query(m.Mission.id).filter(m.Mission.allocation_id.in_(aids))] if aids else []
    for model, col, ids in ((m.Evidence, m.Evidence.mission_id, mids), (m.Delivery, m.Delivery.mission_id, mids),
                            (m.Location, m.Location.mission_id, mids), (m.Consent, m.Consent.mission_id, mids),
                            (m.CheckIn, m.CheckIn.mission_id, mids), (m.Mission, m.Mission.id, mids),
                            (m.Allocation, m.Allocation.id, aids), (m.Sos, m.Sos.id, sids)):
        if ids:
            db.execute(delete(model).where(col.in_(ids)))
    iids = [x for (x,) in db.query(m.Inventory.id).filter_by(is_simulated=True)]
    if iids:
        db.execute(delete(m.StockMove).where(m.StockMove.inventory_id.in_(iids)))
    for model in (m.Inventory, m.Vehicle, m.Closure):
        db.execute(delete(model).where(model.is_simulated == True))  # noqa: E712
    sim_users = [x for (x,) in db.query(m.User.id).filter_by(is_simulated=True)]
    if sim_users:
        db.execute(delete(m.Notification).where(m.Notification.user_id.in_(sim_users)))
        db.execute(delete(m.User).where(m.User.id.in_(sim_users)))
    SIM.update(state="idle", pending=[], log=[])
    audit(db, u, "simulation.reset", "simulation", None)
    db.commit()
    return {"state": "idle"}


# ================= REAL-TIME =================
@app.get("/events")
def poll(since: int = 0, u=Depends(current_user)):
    """Polling fallback; clients should label data from here as 'refreshed', not 'live'."""
    return [e for e in list(EVENTS) if e["id"] > since and visible(e, u)]


@app.websocket("/ws")
async def ws(sock: WebSocket, token: str = Query(...)):
    try:
        p = decode(token)
    except Exception:
        await sock.close(code=4401)
        return
    with SessionLocal() as db:
        u = db.get(m.User, int(p["sub"]))
    if not u:
        await sock.close(code=4401)
        return
    await sock.accept()
    last = EVENTS[-1]["id"] if EVENTS else 0
    try:
        while True:
            top = last
            for e in list(EVENTS):
                if e["id"] > last:
                    top = max(top, e["id"])
                    if visible(e, u):
                        await sock.send_json(e)
            last = top
            try:
                await asyncio.wait_for(sock.receive_text(), timeout=0.5)
            except asyncio.TimeoutError:
                pass
    except WebSocketDisconnect:
        return


@app.get("/health")
def health():
    return {"ok": True}
