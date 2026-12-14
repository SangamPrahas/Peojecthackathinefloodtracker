import os, re, asyncio, hashlib, pathlib, random, threading
from contextlib import asynccontextmanager
from datetime import datetime, timezone, timedelta
from typing import Optional, Literal
from fastapi import APIRouter, Body, FastAPI, Depends, HTTPException, UploadFile, File, WebSocket, WebSocketDisconnect, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import update, delete
from . import models as m, rules, agents as ag, chatbot, weather
from .core import (COMMAND, require, current_user, create_user, check_pw, make_token, decode, limit, audit,
                   verify_chain, notify, notify_command, publish, visible, haversine, EVENTS)
from .db import engine, get_db, SessionLocal

UPLOAD_DIR = pathlib.Path(
    os.getenv("UPLOAD_DIR") or ("/tmp/uploads" if os.getenv("VERCEL") else "./uploads")
)
PHONE = r"^(\+91|0)?[6-9]\d{9}$"
EMAIL = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"
DISCLAIMER = ("Recorded by ReliefMesh AI. This does NOT confirm that emergency services were notified and does not "
              "replace India's emergency number 112.")


_init_lock = threading.Lock()
_init_done = False


def ensure_initialized():
    global _init_done
    if _init_done and os.getenv("PYTEST_CURRENT_TEST") is None:
        return
    with _init_lock:
        m.Base.metadata.create_all(engine)
        if os.getenv("ADMIN_EMAIL") and os.getenv("ADMIN_PASSWORD"):
            with SessionLocal() as db:
                if not db.query(m.User).filter_by(email=os.environ["ADMIN_EMAIL"].strip().lower()).first():
                    create_user(db, os.environ["ADMIN_EMAIL"].strip(), os.environ["ADMIN_PASSWORD"], "Administrator", "admin")
                    db.commit()
        _init_done = True


@asynccontextmanager
async def lifespan(app):
    ensure_initialized()
    yield


DEFAULT_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173,http://localhost:8000,http://127.0.0.1:8000"
CORS_ORIGINS = [o.strip() for o in os.getenv("CORS_ORIGINS", DEFAULT_ORIGINS).split(",") if o.strip()]

app = FastAPI(title="ReliefMesh AI", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_origin_regex=".*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def ensure_db_ready(request: Request, call_next):
    ensure_initialized()
    return await call_next(request)
router = APIRouter()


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


@router.post("/auth/register", dependencies=[Depends(limit(20))], status_code=201)
def register(b: Reg, db=Depends(get_db)):
    if db.query(m.User).filter_by(email=b.email.lower()).first():
        raise HTTPException(409, "Email already registered")
    u = create_user(db, b.email, b.password, b.name, "user", phone=b.phone, lang=b.lang)  # public = user only
    audit(db, u, "user.register", "user", u.id)
    db.commit()
    return tokens(u)


@router.post("/auth/login", dependencies=[Depends(limit(20))])
def login(b: Login, db=Depends(get_db)):
    u = db.query(m.User).filter_by(email=b.email.strip().lower()).first()
    if not u or not u.active or not check_pw(b.password, u.pw_hash):
        raise HTTPException(401, "Invalid credentials")
    return tokens(u)


@router.post("/auth/refresh")
def refresh(body: dict, db=Depends(get_db)):
    u = db.get(m.User, int(decode(body.get("refresh_token", ""), "refresh")["sub"]))
    if not u or not u.active:
        raise HTTPException(401, "Unknown user")
    return tokens(u)


@router.post("/admin/users", status_code=201)
def admin_create_user(b: AdminUser, db=Depends(get_db), a=Depends(require("admin"))):
    if db.query(m.User).filter_by(email=b.email.lower()).first():
        raise HTTPException(409, "Email already registered")
    u = create_user(db, b.email, b.password, b.name, b.role, phone=b.phone, lang=b.lang, org=b.org)
    audit(db, a, "user.create", "user", u.id, role=b.role)
    db.commit()
    return {"id": u.id, "role": u.role}


@router.get("/admin/users")
def admin_list_users(db=Depends(get_db), a=Depends(require(*COMMAND))):
    return [
        {
            "id": u.id,
            "email": u.email,
            "name": u.name,
            "role": u.role,
            "org": u.org,
            "lang": u.lang,
            "available": u.available,
            "active": u.active,
            "is_simulated": u.is_simulated,
        }
        for u in db.query(m.User).order_by(m.User.id.asc())
    ]


@router.get("/me")
def me(u=Depends(current_user)):
    return {"id": u.id, "name": u.name, "email": u.email, "role": u.role, "lang": u.lang, "org": u.org}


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


@router.post("/sos", status_code=201, dependencies=[Depends(limit(30))])
def create_sos(b: SosIn, db=Depends(get_db), u=Depends(require("user", "admin"))):
    s = m.Sos(user_id=u.id, **b.model_dump())
    db.add(s)
    db.flush()
    audit(db, u, "sos.create", "sos", s.id, category=b.category)
    notify(db, u.id, "received", ag.render("received", u.lang, id=s.id, status=s.status), u.lang)
    cmd(db, "new_sos", f"New SOS #{s.id} ({b.category}, {b.people} people), user-reported, unverified")
    db.commit()
    publish("sos.created", {"id": s.id, "category": s.category})
    return {"id": s.id, "status": s.status, "disclaimer": DISCLAIMER}


@router.get("/sos/mine")
def my_sos(db=Depends(get_db), u=Depends(current_user)):
    rows = db.query(m.Sos).filter_by(user_id=u.id).order_by(m.Sos.id.desc()).all()
    out = []
    for s in rows:
        d = sos_dict(s)
        allocs = db.query(m.Allocation).filter_by(sos_id=s.id).all()
        mis = []
        for a in allocs:
            inv = db.get(m.Inventory, a.inventory_id)
            for mi in db.query(m.Mission).filter_by(allocation_id=a.id).all():
                mis.append({
                    "mission_id": mi.id,
                    "status": mi.status,
                    "category": a.category,
                    "quantity": a.quantity,
                    "unit": inv.unit if inv else "",
                    "eta_min": mi.eta_min,
                    "distance_km": mi.distance_km,
                })
        d["missions"] = mis
        out.append(d)
    return out


@router.get("/sos")
def list_sos(status: Optional[str] = None, category: Optional[str] = None, min_priority: float = 0,
             mode: Literal["live", "simulation"] = "live", db=Depends(get_db),
             u=Depends(require(*COMMAND))):
    q = db.query(m.Sos).filter(m.Sos.is_simulated == (mode == "simulation"))
    if status:
        q = q.filter(m.Sos.status == status)
    if category:
        q = q.filter(m.Sos.category == category)
    rows = [s for s in q.order_by(m.Sos.id.desc()) if (s.priority_score or 0) >= min_priority]
    return {"mode": mode, "count": len(rows), "items": [sos_dict(s) for s in rows]}


@router.get("/sos/{sid}")
def get_sos(sid: int, db=Depends(get_db), u=Depends(current_user)):
    s = get_or_404(db, m.Sos, sid)
    if s.user_id != u.id and u.role not in COMMAND:
        raise HTTPException(403, "Not permitted")
    d = sos_dict(s)
    d["source"] = "simulated" if s.is_simulated else "user_reported"
    d["photos"] = [
        {"id": p.id, "content_type": p.content_type, "sha256": p.sha256, "created_at": p.created_at}
        for p in db.query(m.SosPhoto).filter_by(sos_id=s.id).all()
    ]
    return d


@router.post("/sos/{sid}/photo", status_code=201)
def upload_sos_photo(sid: int, file: UploadFile = File(...), db=Depends(get_db), u=Depends(current_user)):
    s = get_or_404(db, m.Sos, sid)
    if s.user_id != u.id and u.role not in COMMAND:
        raise HTTPException(403, "Not your SOS request")
    data = file.file.read(2_000_001)
    if len(data) > 2_000_000:
        raise HTTPException(413, "File over 2 MB")
    sig = MAGIC.get(file.content_type)
    if not sig or data[sig[1]:sig[1] + len(sig[0])] != sig[0]:
        raise HTTPException(415, "Only PNG/JPEG/WebP images whose content matches their type are accepted")
    h = hashlib.sha256(data).hexdigest()
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    path = UPLOAD_DIR / f"sos_{h}.{file.content_type.split('/')[1]}"
    path.write_bytes(data)
    p = m.SosPhoto(sos_id=sid, sha256=h, path=str(path), content_type=file.content_type, uploaded_by=u.id)
    db.add(p)
    db.flush()
    audit(db, u, "sos.photo", "sos", sid, sha256=h)
    db.commit()
    return {"id": p.id, "sha256": h}


@router.get("/sos/{sid}/photo/{pid}")
def get_sos_photo(sid: int, pid: int, db=Depends(get_db), u=Depends(current_user)):
    s = get_or_404(db, m.Sos, sid)
    if s.user_id != u.id and u.role not in COMMAND:
        raise HTTPException(403, "Not permitted")
    p = get_or_404(db, m.SosPhoto, pid)
    if p.sos_id != sid:
        raise HTTPException(404, "Photo not on this SOS")
    fp = pathlib.Path(p.path)
    if not fp.exists():
        raise HTTPException(404, "Photo missing on disk")
    return FileResponse(fp, media_type=p.content_type)


@router.post("/sos/{sid}/cancel")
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


@router.post("/sos/{sid}/orchestrate")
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


INV_ROLES = ("user", "admin")


def inv_dict(i):
    d = {c.name: getattr(i, c.name) for c in i.__table__.columns}
    d["available"] = i.quantity - i.reserved
    return d


@router.post("/inventory", status_code=201)
def add_inventory(b: InvIn, db=Depends(get_db), u=Depends(require(*INV_ROLES))):
    i = m.Inventory(owner_id=u.id, **b.model_dump())
    db.add(i)
    db.flush()
    db.add(m.StockMove(inventory_id=i.id, delta=b.quantity, reason="initial stock", user_id=u.id))
    audit(db, u, "inventory.create", "inventory", i.id, quantity=b.quantity)
    db.commit()
    publish("inventory.updated", {"id": i.id, "action": "create"}, audience="all")
    return inv_dict(i)


def own_or_cmd(i, u):
    if u.role not in COMMAND and i.owner_id != u.id:
        raise HTTPException(403, "You can only manage your own inventory")


@router.get("/inventory")
def list_inventory(category: Optional[str] = None, q: Optional[str] = None, mine: bool = False,
                   mode: Literal["live", "simulation"] = "live", db=Depends(get_db), u=Depends(require(*INV_ROLES))):
    qs = db.query(m.Inventory).filter(m.Inventory.is_simulated == (mode == "simulation"))
    if category:
        qs = qs.filter(m.Inventory.category == category)
    if mine or u.role not in COMMAND:
        qs = qs.filter(m.Inventory.owner_id == u.id)
    rows = [i for i in qs if not q or q.lower() in (i.name + i.facility).lower()]
    return [inv_dict(i) for i in rows]


class InvPatch(BaseModel):
    facility: Optional[str] = Field(None, min_length=1, max_length=120)
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    quantity: Optional[int] = Field(None, ge=0)
    lat: Optional[float] = Field(None, ge=-90, le=90)
    lon: Optional[float] = Field(None, ge=-180, le=180)


@router.patch("/inventory/{iid}")
def edit_inventory(iid: int, b: InvPatch, db=Depends(get_db), u=Depends(require(*INV_ROLES))):
    i = get_or_404(db, m.Inventory, iid)
    own_or_cmd(i, u)
    if b.quantity is not None and b.quantity < i.reserved:
        raise HTTPException(409, "Quantity cannot be below reserved amount")
    if b.facility is not None:
        i.facility = b.facility
    if b.name is not None:
        i.name = b.name
    if b.lat is not None:
        i.lat = b.lat
    if b.lon is not None:
        i.lon = b.lon
    if b.quantity is not None and b.quantity != i.quantity:
        delta = b.quantity - i.quantity
        i.quantity = b.quantity
        db.add(m.StockMove(inventory_id=iid, delta=delta, reason="edited listing", user_id=u.id))
    audit(db, u, "inventory.edit", "inventory", iid)
    db.commit()
    publish("inventory.updated", {"id": iid, "action": "edit"}, audience="all")
    return inv_dict(i)


@router.delete("/inventory/{iid}")
def delete_inventory(iid: int, db=Depends(get_db), u=Depends(require(*INV_ROLES))):
    i = get_or_404(db, m.Inventory, iid)
    own_or_cmd(i, u)
    if i.reserved > 0:
        raise HTTPException(409, "Cannot remove supply with active reservations")
    if db.query(m.Allocation).filter_by(inventory_id=iid).first():
        raise HTTPException(409, "Cannot remove supply referenced by allocations")
    db.execute(delete(m.StockMove).where(m.StockMove.inventory_id == iid))
    db.delete(i)
    audit(db, u, "inventory.delete", "inventory", iid)
    db.commit()
    publish("inventory.updated", {"id": iid, "action": "delete"}, audience="all")
    return {"deleted": True}


@router.post("/inventory/{iid}/reject")
def reject_inventory(iid: int, db=Depends(get_db), u=Depends(require(*COMMAND))):
    i = get_or_404(db, m.Inventory, iid)
    if i.reserved > 0:
        raise HTTPException(409, "Cannot reject supply with active reservations")
    i.verified = False
    if i.owner_id:
        notify(db, i.owner_id, "supply_rejected", f"Your supply '{i.name}' was not approved.", "en")
    audit(db, u, "inventory.reject", "inventory", iid)
    db.commit()
    publish("inventory.updated", {"id": iid, "action": "reject"}, audience="all")
    return inv_dict(i)


class Delta(BaseModel):
    delta: int
    reason: str = Field(min_length=3, max_length=200)


@router.patch("/inventory/{iid}/quantity")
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


@router.get("/inventory/{iid}/history")
def history(iid: int, db=Depends(get_db), u=Depends(require(*INV_ROLES))):
    own_or_cmd(get_or_404(db, m.Inventory, iid), u)
    return [{"delta": s.delta, "reason": s.reason, "at": s.created_at} for s in
            db.query(m.StockMove).filter_by(inventory_id=iid).order_by(m.StockMove.id)]


@router.post("/inventory/{iid}/verify")
def verify_inventory(iid: int, db=Depends(get_db), u=Depends(require(*COMMAND))):
    i = get_or_404(db, m.Inventory, iid)
    i.verified = True
    audit(db, u, "inventory.verify", "inventory", iid)
    db.commit()
    publish("inventory.updated", {"id": iid, "action": "verify"}, audience="all")
    return inv_dict(i)


@router.get("/inventory/nearest/search")
def nearest(category: str, lat: float, lon: float, limit_: int = Query(5, alias="limit"), db=Depends(get_db),
            u=Depends(require(*INV_ROLES))):
    return ag.t_search_inventory(db, category, lat, lon, False, limit_)


# ================= VEHICLES / CLOSURES =================
class VehIn(BaseModel):
    plate: str = Field(min_length=3, max_length=20)
    category: Literal[rules.VEHICLE_CATEGORIES]
    capacity: int = Field(gt=0)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


@router.post("/vehicles", status_code=201)
def add_vehicle(b: VehIn, db=Depends(get_db), u=Depends(require(*COMMAND))):
    if db.query(m.Vehicle).filter_by(plate=b.plate).first():
        raise HTTPException(409, "Plate already registered")
    v = m.Vehicle(**b.model_dump())
    db.add(v)
    db.flush()
    audit(db, u, "vehicle.create", "vehicle", v.id)
    db.commit()
    return {"id": v.id}


@router.get("/vehicles")
def vehicles(mode: Literal["live", "simulation"] = "live", db=Depends(get_db), u=Depends(require(*COMMAND))):
    return [{c.name: getattr(v, c.name) for c in v.__table__.columns}
            for v in db.query(m.Vehicle).filter(m.Vehicle.is_simulated == (mode == "simulation"))]


class ClosureIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    radius_km: float = Field(1.0, gt=0, le=50)


@router.post("/closures", status_code=201)
def add_closure(b: ClosureIn, db=Depends(get_db), u=Depends(require(*COMMAND))):
    c = m.Closure(**b.model_dump(), verified=True)  # operator-entered closures are treated as verified
    db.add(c)
    db.flush()
    audit(db, u, "closure.create", "closure", c.id)
    db.commit()
    publish("map.updated", {"closure_id": c.id}, audience="all")
    return {"id": c.id}


@router.get("/closures")
def list_closures(mode: Literal["live", "simulation"] = "live", db=Depends(get_db),
                  u=Depends(require("user", "admin"))):
    return [{c.name: getattr(cl, c.name) for c in cl.__table__.columns}
            for cl in db.query(m.Closure).filter(m.Closure.is_simulated == (mode == "simulation"))]


# ================= ALLOCATIONS =================
def alloc_dict(a, db=None):
    d = {c.name: getattr(a, c.name) for c in a.__table__.columns}
    if db is not None:
        s = db.get(m.Sos, a.sos_id)
        inv = db.get(m.Inventory, a.inventory_id)
        d["sos"] = {"id": s.id, "category": s.category, "people": s.people, "priority_label": s.priority_label,
                    "lat": s.lat, "lon": s.lon, "is_simulated": s.is_simulated} if s else None
        d["inventory"] = {"id": inv.id, "facility": inv.facility, "name": inv.name, "unit": inv.unit,
                          "available": inv.quantity - inv.reserved, "lat": inv.lat, "lon": inv.lon} if inv else None
    return d


@router.get("/allocations")
def allocations(status: Optional[str] = None, mode: Literal["live", "simulation"] = "live",
                db=Depends(get_db), u=Depends(require(*COMMAND))):
    q = db.query(m.Allocation).join(m.Sos, m.Sos.id == m.Allocation.sos_id).filter(
        m.Sos.is_simulated == (mode == "simulation")
    )
    if status:
        q = q.filter(m.Allocation.status == status)
    return [alloc_dict(a, db) for a in q.order_by(m.Allocation.id.desc())]


def release(db, a):
    db.execute(update(m.Inventory).where(m.Inventory.id == a.inventory_id, m.Inventory.reserved >= a.quantity)
               .values(reserved=m.Inventory.reserved - a.quantity))


@router.post("/allocations/{aid}/approve")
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
    publish("allocation.updated", {"id": a.id, "status": "APPROVED"})
    return alloc_dict(a)


@router.post("/allocations/{aid}/reject")
def reject(aid: int, db=Depends(get_db), u=Depends(require(*COMMAND))):
    a = get_or_404(db, m.Allocation, aid)
    if a.status != "PROPOSED":
        raise HTTPException(409, f"Allocation is {a.status}")
    a.status = "REJECTED"
    audit(db, u, "allocation.rejected", "allocation", a.id)
    db.commit()
    publish("allocation.updated", {"id": a.id, "status": "REJECTED"})
    return alloc_dict(a)


class DispatchIn(BaseModel):
    responder_id: Optional[int] = None
    vehicle_id: Optional[int] = None


@router.get("/allocations/{aid}/suggest")
def suggest_dispatch(aid: int, db=Depends(get_db), u=Depends(require(*COMMAND))):
    a = get_or_404(db, m.Allocation, aid)
    s, inv, o = db.get(m.Sos, a.sos_id), db.get(m.Inventory, a.inventory_id), ag.Orchestrator(db)
    fleet = o.step(ag.FleetCoordination(), {"sos": s, "inventory": inv, "allocation": a}, f"suggest #{a.id}")
    sim = bool(s and s.is_simulated)
    vs = db.query(m.Vehicle).filter(m.Vehicle.available == True, m.Vehicle.is_simulated == sim).all()  # noqa: E712
    rs = db.query(m.User).filter(m.User.role == "user", m.User.available == True, m.User.active == True, m.User.is_simulated == sim).all()  # noqa: E712
    return {
        "suggested_vehicle_id": fleet.output.get("vehicle_id"),
        "suggested_responder_id": fleet.output.get("responder_id"),
        "warnings": fleet.warnings,
        "vehicles": [{"id": v.id, "plate": v.plate, "category": v.category, "capacity": v.capacity} for v in vs],
        "users": [{"id": r.id, "name": r.name, "email": r.email} for r in rs],
    }


@router.post("/allocations/{aid}/dispatch", status_code=201)
def dispatch(aid: int, b: Optional[DispatchIn] = Body(default=None), db=Depends(get_db), u=Depends(require(*COMMAND))):
    a = get_or_404(db, m.Allocation, aid)
    if a.status != "APPROVED":
        raise HTTPException(409, "Only APPROVED allocations can be dispatched")
    s, inv, o = db.get(m.Sos, a.sos_id), db.get(m.Inventory, a.inventory_id), ag.Orchestrator(db)
    ctx = {"sos": s, "inventory": inv, "allocation": a}
    fleet = o.step(ag.FleetCoordination(), ctx, f"allocation #{a.id}")
    veh_id = (b.vehicle_id if b and b.vehicle_id else None) or fleet.output.get("vehicle_id")
    resp_id = (b.responder_id if b and b.responder_id else None) or fleet.output.get("responder_id")
    if not veh_id or not resp_id:
        db.commit()
        raise HTTPException(409, {"error": "No available vehicle/delivery user", "agent": fleet.model_dump(mode="json")})
    veh = db.get(m.Vehicle, veh_id)
    resp = db.get(m.User, resp_id)
    if not veh or not veh.available or not resp or not resp.active or not resp.available:
        db.commit()
        raise HTTPException(409, "Selected vehicle or user is unavailable")
    ctx["vehicle"] = veh
    route = o.step(ag.RouteIntelligence(), ctx, f"route for allocation #{a.id}")
    mi = m.Mission(allocation_id=a.id, vehicle_id=veh.id, responder_id=resp.id, status="CREATED",
                   route=route.output, eta_min=route.output.get("eta_min"), distance_km=route.output.get("distance_km"))
    db.add(mi)
    db.flush()
    for st in ("APPROVED", "ASSIGNED"):  # operator dispatch = human approval of the mission
        mi.status = st
        audit(db, u, f"mission.{st.lower()}", "mission", mi.id)
    veh.available = False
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
def mission_dict(mi, db=None):
    d = {c.name: getattr(mi, c.name) for c in mi.__table__.columns}
    if db is not None:
        a = db.get(m.Allocation, mi.allocation_id)
        s = db.get(m.Sos, a.sos_id) if a else None
        inv = db.get(m.Inventory, a.inventory_id) if a else None
        veh = db.get(m.Vehicle, mi.vehicle_id)
        resp = db.get(m.User, mi.responder_id)
        ev_rows = db.query(m.Evidence).filter_by(mission_id=mi.id).all()
        d.update({
            "category": a.category if a else None,
            "quantity": a.quantity if a else None,
            "unit": inv.unit if inv else None,
            "vehicle_plate": veh.plate if veh else None,
            "vehicle_category": veh.category if veh else None,
            "responder_name": resp.name if resp else None,
            "is_simulated": s.is_simulated if s else False,
            "pickup": {"facility": inv.facility, "lat": inv.lat, "lon": inv.lon} if inv else None,
            "sos": {"id": s.id, "category": s.category, "description": s.description, "lat": s.lat, "lon": s.lon,
                    "people": s.people, "priority_label": s.priority_label} if s else None,
            "evidence": [{"id": e.id, "content_type": e.content_type, "sha256": e.sha256, "created_at": e.created_at}
                         for e in ev_rows],
        })
    return d


@router.get("/missions")
def missions(mode: Literal["live", "simulation"] = "live", db=Depends(get_db), u=Depends(current_user)):
    q = db.query(m.Mission).join(m.Allocation, m.Allocation.id == m.Mission.allocation_id).join(
        m.Sos, m.Sos.id == m.Allocation.sos_id
    )
    if u.role in COMMAND:
        q = q.filter(m.Sos.is_simulated == (mode == "simulation"))
    else:
        q = q.filter(m.Mission.responder_id == u.id)
    return [mission_dict(x, db) for x in q.order_by(m.Mission.id.desc())]


@router.get("/missions/{mid}")
def get_mission(mid: int, db=Depends(get_db), u=Depends(current_user)):
    mi = get_or_404(db, m.Mission, mid)
    if u.role not in COMMAND and mi.responder_id != u.id:
        raise HTTPException(403, "Not permitted")
    return mission_dict(mi, db)


class MsgIn(BaseModel):
    body: str = Field(min_length=1, max_length=1000)


@router.get("/missions/{mid}/messages")
def list_mission_messages(mid: int, db=Depends(get_db), u=Depends(current_user)):
    mi = get_or_404(db, m.Mission, mid)
    if u.role not in COMMAND and mi.responder_id != u.id:
        raise HTTPException(403, "Not permitted")
    rows = db.query(m.MissionMessage).filter_by(mission_id=mid).order_by(m.MissionMessage.id.asc()).all()
    return [
        {"id": r.id, "mission_id": r.mission_id, "user_id": r.user_id, "sender_name": r.sender_name,
         "sender_role": r.sender_role, "body": r.body, "created_at": r.created_at}
        for r in rows
    ]


@router.post("/missions/{mid}/messages", status_code=201)
def post_mission_message(mid: int, b: MsgIn, db=Depends(get_db), u=Depends(current_user)):
    mi = get_or_404(db, m.Mission, mid)
    if u.role not in COMMAND and mi.responder_id != u.id:
        raise HTTPException(403, "Not permitted")
    msg = m.MissionMessage(mission_id=mid, user_id=u.id, sender_name=u.name, sender_role=u.role, body=b.body.strip())
    db.add(msg)
    db.flush()
    audit(db, u, "mission.message", "mission", mid)
    db.commit()
    publish("mission.message", {"mission_id": mid, "sender": u.name}, audience="command")
    if mi.responder_id:
        publish("mission.message", {"mission_id": mid, "sender": u.name}, audience=f"user:{mi.responder_id}")
    return {"id": msg.id, "mission_id": mid, "sender_name": msg.sender_name, "sender_role": msg.sender_role,
            "body": msg.body, "created_at": msg.created_at}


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


@router.post("/missions/{mid}/transition")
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


@router.post("/missions/{mid}/evidence", status_code=201)
def evidence(mid: int, file: UploadFile = File(...), db=Depends(get_db), u=Depends(require("user", "admin"))):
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


@router.get("/missions/{mid}/evidence")
def list_evidence(mid: int, db=Depends(get_db), u=Depends(current_user)):
    mi = get_or_404(db, m.Mission, mid)
    if u.role not in COMMAND and mi.responder_id != u.id:
        raise HTTPException(403, "Not permitted")
    return [{"id": e.id, "content_type": e.content_type, "sha256": e.sha256, "created_at": e.created_at}
            for e in db.query(m.Evidence).filter_by(mission_id=mid).order_by(m.Evidence.id.desc())]


@router.get("/evidence/{eid}/file")
def get_evidence_file(eid: int, db=Depends(get_db), u=Depends(current_user)):
    e = get_or_404(db, m.Evidence, eid)
    mi = get_or_404(db, m.Mission, e.mission_id)
    if u.role not in COMMAND and mi.responder_id != u.id:
        raise HTTPException(403, "Not permitted")
    p = pathlib.Path(e.path)
    if not p.exists():
        raise HTTPException(404, "Evidence file missing on disk")
    return FileResponse(p, media_type=e.content_type)


class VerifyIn(BaseModel):
    quantity_delivered: int = Field(ge=0)
    note: Optional[str] = Field(None, max_length=300)


@router.post("/missions/{mid}/verify")
def verify(mid: int, b: VerifyIn, db=Depends(get_db), u=Depends(current_user)):
    mi = get_or_404(db, m.Mission, mid)
    a = db.get(m.Allocation, mi.allocation_id)
    s = db.get(m.Sos, a.sos_id)
    recipient = u.role == "user" and s.user_id == u.id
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


@router.post("/missions/{mid}/complete")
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


@router.post("/guardian/consent")
def consent(b: ConsentIn, db=Depends(get_db), u=Depends(require("user", "admin"))):
    my_mission(db, b.mission_id, u)
    db.query(m.Consent).filter_by(user_id=u.id, mission_id=b.mission_id, active=True).update({"active": False})
    if b.granted:
        db.add(m.Consent(user_id=u.id, mission_id=b.mission_id))
    audit(db, u, "tracking.consent" if b.granted else "tracking.revoke", "mission", b.mission_id)
    db.commit()
    return {"tracking": b.granted}


@router.post("/guardian/location", status_code=201)
def location(b: LocIn, db=Depends(get_db), u=Depends(require("user", "admin"))):
    mi = my_mission(db, b.mission_id, u)
    if mi.status not in ACTIVE or not db.query(m.Consent).filter_by(user_id=u.id, mission_id=mi.id, active=True).first():
        raise HTTPException(403, "Location sharing needs your active consent on an active mission")
    db.add(m.Location(user_id=u.id, mission_id=mi.id, lat=b.lat, lon=b.lon, accuracy_m=b.accuracy_m,
                      battery_pct=b.battery_pct, simulated=db.get(m.User, u.id).is_simulated))
    db.commit()
    publish("responder.location", {"mission_id": mi.id})
    return {"ok": True}


@router.post("/guardian/checkin", status_code=201)
def checkin(body: dict, db=Depends(get_db), u=Depends(require("user", "admin"))):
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


@router.post("/guardian/sos", status_code=201)
def responder_sos(body: dict, db=Depends(get_db), u=Depends(require("user", "admin"))):
    mi = my_mission(db, int(body.get("mission_id", 0)), u)
    cmd(db, "responder_sos", f"EMERGENCY SOS from {u.name} on mission #{mi.id}")
    audit(db, u, "responder.sos", "mission", mi.id)
    db.commit()
    publish("responder.sos", {"mission_id": mi.id})
    return {"escalated_to": "command centre operators (in-app). Also call 112 if in immediate danger."}


def freshness(age_s):
    return "LIVE" if age_s < 120 else "STALE"


@router.get("/guardian/responders")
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


@router.post("/guardian/scan")
def scan(checkin_minutes: float = int(os.getenv("CHECKIN_MINUTES", "30")),
         connectivity_minutes: float = 15.0,
         db=Depends(get_db), u=Depends(require(*COMMAND))):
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

        cons = db.query(m.Consent).filter_by(mission_id=mi.id, active=True).first()
        if cons:
            loc = db.query(m.Location).filter_by(mission_id=mi.id, user_id=cons.user_id).order_by(m.Location.id.desc()).first()
            loc_ref = (loc.created_at if loc else cons.created_at)
            loc_ref = loc_ref if loc_ref.tzinfo else loc_ref.replace(tzinfo=timezone.utc)
            if (now_ - loc_ref).total_seconds() > connectivity_minutes * 60:
                ctag = f"Connectivity gap on mission #{mi.id}"
                if not db.query(m.Notification).filter(m.Notification.kind == "connectivity_loss",
                                                       m.Notification.body.like(ctag + "%"),
                                                       m.Notification.created_at > now_ - timedelta(minutes=max(connectivity_minutes, 1))).first():
                    cmd(db, "connectivity_loss", f"{ctag}. GPS ping overdue; this indicates signal loss only, not injury.")
                alerts.append({"mission_id": mi.id, "type": "connectivity_loss"})
    db.commit()
    return {"alerts": alerts}


# ================= MAP LAYERS / HAZARDS / WEATHER / RESPONDER PROFILES =================
@router.get("/map/layers")
def map_layers(mode: Literal["live", "simulation"] = "live", db=Depends(get_db), u=Depends(current_user)):
    sim = mode == "simulation"
    is_cmd = u.role in COMMAND
    is_ops = is_cmd

    sos_q = db.query(m.Sos).filter(m.Sos.is_simulated == sim)
    if not is_ops:
        sos_q = sos_q.filter(m.Sos.user_id == u.id)
    sos_items = [
        {
            **sos_dict(s),
            "source": "simulated" if s.is_simulated else "user_reported",
            "last_updated": s.updated_at or s.created_at,
        }
        for s in sos_q.order_by(m.Sos.id.desc())
    ]

    inv_q = db.query(m.Inventory).filter(m.Inventory.is_simulated == sim)
    if not is_ops:
        inv_q = inv_q.filter(m.Inventory.verified == True)  # noqa: E712
    inv_items = [
        {
            **inv_dict(i),
            "source": "simulated" if i.is_simulated else ("verified" if i.verified else "user_reported"),
            "last_updated": i.updated_at or i.created_at,
        }
        for i in inv_q
    ]

    veh_items = []
    if is_ops:
        veh_items = [
            {
                "id": v.id, "plate": v.plate, "category": v.category, "capacity": v.capacity,
                "lat": v.lat, "lon": v.lon, "available": v.available, "is_simulated": v.is_simulated,
                "source": "simulated" if v.is_simulated else "verified",
                "last_updated": v.updated_at or v.created_at,
            }
            for v in db.query(m.Vehicle).filter(m.Vehicle.is_simulated == sim)
        ]

    closures = [
        {
            "id": c.id, "name": c.name, "lat": c.lat, "lon": c.lon, "radius_km": c.radius_km,
            "verified": c.verified, "is_simulated": c.is_simulated,
            "source": "simulated" if c.is_simulated else ("verified" if c.verified else "user_reported"),
            "last_updated": c.updated_at or c.created_at,
        }
        for c in db.query(m.Closure).filter(m.Closure.is_simulated == sim)
    ]

    hazards = [
        {
            "id": h.id, "name": h.name, "kind": h.kind, "polygon": h.polygon, "note": h.note,
            "is_simulated": h.is_simulated,
            "source": "simulated" if h.is_simulated else "manual",
            "last_updated": h.updated_at or h.created_at,
        }
        for h in db.query(m.HazardZone).filter(m.HazardZone.is_simulated == sim)
    ]

    responders = guardian_view(db, u) if is_cmd else []
    for r in responders:
        r["source"] = "simulated" if r.get("freshness") == "SIMULATED" else "verified"
        r["last_updated"] = datetime.now(timezone.utc).isoformat()

    return {
        "mode": mode,
        "sos": sos_items,
        "inventory": inv_items,
        "vehicles": veh_items,
        "closures": closures,
        "hazards": hazards,
        "responders": responders,
    }


class HazardIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    kind: Literal["flood", "fire", "landslide", "blocked", "other"] = "flood"
    polygon: list[list[float]] = Field(min_length=3)
    note: Optional[str] = Field(None, max_length=300)


@router.get("/hazards")
def list_hazards(mode: Literal["live", "simulation"] = "live", db=Depends(get_db), u=Depends(current_user)):
    return [
        {"id": h.id, "name": h.name, "kind": h.kind, "polygon": h.polygon, "note": h.note,
         "source": "simulated" if h.is_simulated else "manual", "last_updated": h.updated_at or h.created_at}
        for h in db.query(m.HazardZone).filter(m.HazardZone.is_simulated == (mode == "simulation"))
    ]


@router.post("/hazards", status_code=201)
def create_hazard(b: HazardIn, db=Depends(get_db), u=Depends(require(*COMMAND))):
    h = m.HazardZone(name=b.name, kind=b.kind, polygon=b.polygon, note=b.note, created_by=u.id)
    db.add(h)
    db.flush()
    audit(db, u, "hazard.create", "hazard", h.id, kind=b.kind)
    db.commit()
    publish("map.updated", {"hazard_id": h.id}, audience="all")
    return {"id": h.id, "source": "manual"}


@router.get("/weather")
def weather_status(lat: float = 17.385, lon: float = 78.4867, u=Depends(current_user)):
    return weather.get_weather(lat, lon)


class ProfileIn(BaseModel):
    skills: list[str] = Field(default_factory=list)
    org: Optional[str] = Field(None, max_length=120)


@router.get("/responders/me/profile")
def my_responder_profile(db=Depends(get_db), u=Depends(require("user", "admin"))):
    prof = db.query(m.ResponderProfile).filter_by(user_id=u.id).first()
    return {
        "user_id": u.id,
        "name": u.name,
        "role": u.role,
        "skills": prof.skills if prof else [],
        "org": (prof.org if prof else u.org),
        "verified": prof.verified if prof else False,
    }


@router.put("/responders/me/profile")
def update_responder_profile(b: ProfileIn, db=Depends(get_db), u=Depends(require("user", "admin"))):
    prof = db.query(m.ResponderProfile).filter_by(user_id=u.id).first()
    if not prof:
        prof = m.ResponderProfile(user_id=u.id, skills=b.skills, org=b.org or u.org, verified=False)
        db.add(prof)
    else:
        prof.skills = b.skills
        prof.org = b.org
    audit(db, u, "responder.profile_update", "user", u.id)
    db.commit()
    return {"user_id": u.id, "skills": prof.skills, "org": prof.org, "verified": prof.verified}


@router.get("/responders")
def list_responders(db=Depends(get_db), u=Depends(require(*COMMAND))):
    users = db.query(m.User).filter(m.User.role == "user", m.User.is_simulated == False).all()  # noqa: E712
    profs = {p.user_id: p for p in db.query(m.ResponderProfile).all()}
    return [
        {
            "user_id": r.id, "name": r.name, "role": r.role, "available": r.available,
            "skills": profs[r.id].skills if r.id in profs else [],
            "org": (profs[r.id].org if r.id in profs else r.org),
            "verified": profs[r.id].verified if r.id in profs else False,
        }
        for r in users
    ]


@router.post("/responders/{uid}/verify")
def verify_responder(uid: int, db=Depends(get_db), u=Depends(require(*COMMAND))):
    r = get_or_404(db, m.User, uid)
    if r.role != "user":
        raise HTTPException(422, "Only user accounts can be verified as responders")
    prof = db.query(m.ResponderProfile).filter_by(user_id=uid).first()
    if not prof:
        prof = m.ResponderProfile(user_id=uid, skills=[], org=r.org, verified=True)
        db.add(prof)
    else:
        prof.verified = True
    audit(db, u, "responder.verify", "user", uid)
    db.commit()
    return {"user_id": uid, "verified": True}


# ================= CHATBOT (SSE, READ-ONLY, ROLE-SCOPED) =================
class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    lang: Optional[Literal["en", "hi", "te"]] = None


@router.post("/chat", dependencies=[Depends(limit(30))])
def chat(b: ChatIn, db=Depends(get_db), u=Depends(current_user)):
    return StreamingResponse(
        chatbot.stream_chat(db, u, b.message.strip(), b.lang),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/chat/history")
def chat_history(db=Depends(get_db), u=Depends(current_user)):
    rows = db.query(m.ChatMessage).filter_by(user_id=u.id).order_by(m.ChatMessage.id.asc()).limit(100).all()
    return [
        {"id": r.id, "role": r.role, "content": r.content, "tools_used": r.tools_used or [],
         "basic_mode": r.basic_mode, "created_at": r.created_at}
        for r in rows
    ]


@router.delete("/chat/history")
def clear_chat_history(db=Depends(get_db), u=Depends(current_user)):
    db.execute(delete(m.ChatMessage).where(m.ChatMessage.user_id == u.id))
    db.commit()
    return {"cleared": True}


# ================= NOTIFICATIONS / AUDIT / AGENTS / DASHBOARD =================
@router.get("/notifications")
def notifications(db=Depends(get_db), u=Depends(current_user)):
    rows = db.query(m.Notification).filter_by(user_id=u.id).order_by(m.Notification.id.desc()).limit(100).all()
    out = [{"id": n.id, "kind": n.kind, "body": n.body, "lang": n.lang, "status": n.status, "at": n.created_at} for n in rows]
    for n in rows:
        if n.status == "SENT":
            n.status = "DELIVERED"
    db.commit()
    return out


@router.post("/notifications/{nid}/read")
def read(nid: int, db=Depends(get_db), u=Depends(current_user)):
    n = get_or_404(db, m.Notification, nid)
    if n.user_id != u.id:
        raise HTTPException(403, "Not yours")
    n.status = "READ"
    db.commit()
    return {"status": "READ"}


@router.get("/audit")
def audit_log(limit_: int = Query(100, alias="limit"), db=Depends(get_db), u=Depends(require(*COMMAND))):
    return [{"id": a.id, "action": a.action, "entity": a.entity, "entity_id": a.entity_id, "actor": a.actor_id,
             "hash": a.hash} for a in db.query(m.Audit).order_by(m.Audit.id.desc()).limit(limit_)]


@router.get("/audit/verify")
def audit_verify(db=Depends(get_db), u=Depends(require(*COMMAND))):
    ok, bad = verify_chain(db)
    return {"valid": ok, "first_bad_record": bad}


@router.get("/agents/tasks")
def agent_tasks(db=Depends(get_db), u=Depends(require(*COMMAND))):
    return [{"task_id": t.task_id, "agent": t.agent_id, "status": t.status, "confidence": t.confidence,
             "warnings": t.warnings, "requires_approval": t.requires_approval, "attempts": t.attempts,
             "duration_ms": t.duration_ms, "error": t.error, "input": t.input_summary}
            for t in db.query(m.AgentTask).order_by(m.AgentTask.id.desc()).limit(200)]


@router.get("/dashboard")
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


@router.post("/simulation/start", status_code=201)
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
        create_user(db, f"sim-responder{n}@sim.invalid", "!", f"SIM User {n + 1}", "user", is_simulated=True).pw_hash = "!"
    SIM.update(state="running", pending=ids, log=[])
    slog(f"DEMO / SIMULATION MODE: {b.disaster} severity {b.severity}, {len(ids)} simulated requests created")
    audit(db, u, "simulation.start", "simulation", None, disaster=b.disaster)
    db.commit()
    return {"label": "DEMO / SIMULATION MODE — NOT LIVE EMERGENCY DATA", "sos_ids": ids, "before": dashboard("simulation", db, u)}


@router.post("/simulation/step")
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


@router.post("/simulation/pause")
def sim_pause(u=Depends(require(*COMMAND))):
    if SIM["state"] != "running":
        raise HTTPException(409, "Not running")
    SIM["state"] = "paused"
    slog("Paused")
    return {"state": "paused"}


@router.post("/simulation/resume")
def sim_resume(u=Depends(require(*COMMAND))):
    if SIM["state"] != "paused":
        raise HTTPException(409, "Not paused")
    SIM["state"] = "running"
    slog("Resumed")
    return {"state": "running"}


@router.get("/simulation/log")
def sim_log(u=Depends(require(*COMMAND))):
    return {"state": SIM["state"], "log": SIM["log"]}


@router.post("/simulation/reset")
def sim_reset(db=Depends(get_db), u=Depends(require(*COMMAND))):
    sids = [x for (x,) in db.query(m.Sos.id).filter_by(is_simulated=True)]
    aids = [x for (x,) in db.query(m.Allocation.id).filter(m.Allocation.sos_id.in_(sids))] if sids else []
    mids = [x for (x,) in db.query(m.Mission.id).filter(m.Mission.allocation_id.in_(aids))] if aids else []
    for model, col, ids in ((m.Evidence, m.Evidence.mission_id, mids), (m.Delivery, m.Delivery.mission_id, mids),
                            (m.MissionMessage, m.MissionMessage.mission_id, mids),
                            (m.Location, m.Location.mission_id, mids), (m.Consent, m.Consent.mission_id, mids),
                            (m.CheckIn, m.CheckIn.mission_id, mids), (m.Mission, m.Mission.id, mids),
                            (m.Allocation, m.Allocation.id, aids), (m.SosPhoto, m.SosPhoto.sos_id, sids),
                            (m.Sos, m.Sos.id, sids)):
        if ids:
            db.execute(delete(model).where(col.in_(ids)))
    iids = [x for (x,) in db.query(m.Inventory.id).filter_by(is_simulated=True)]
    if iids:
        db.execute(delete(m.StockMove).where(m.StockMove.inventory_id.in_(iids)))
    for model in (m.Inventory, m.Vehicle, m.Closure, m.HazardZone):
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
@router.get("/events")
def poll(since: int = 0, u=Depends(current_user)):
    """Polling fallback; clients should label data from here as 'refreshed', not 'live'."""
    return [e for e in list(EVENTS) if e["id"] > since and visible(e, u)]


@router.websocket("/ws")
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
                await asyncio.wait_for(sock.receive_text(), timeout=0.25)
            except asyncio.TimeoutError:
                pass
    except WebSocketDisconnect:
        return


@router.get("/health")
def health():
    return {"ok": True}


app.include_router(router)
app.include_router(router, prefix="/api")

FRONTEND_DIST = pathlib.Path(__file__).resolve().parents[2] / "frontend" / "dist"
if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")


@app.get("/{full_path:path}", include_in_schema=False)
def spa_fallback(full_path: str, request: Request):
    if full_path.startswith("api/"):
        raise HTTPException(404, "Not found")
    if (FRONTEND_DIST / "index.html").exists() and "text/html" in request.headers.get("accept", ""):
        return FileResponse(FRONTEND_DIST / "index.html")
    raise HTTPException(404, "Not found")
