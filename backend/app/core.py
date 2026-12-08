import os, hashlib, hmac, secrets, time, math, json, itertools, threading
from collections import deque, defaultdict
from datetime import datetime, timedelta, timezone
import jwt
from fastapi import Depends, HTTPException, Header, Request
from sqlalchemy import event, select
from sqlalchemy.orm import Session
from .db import get_db
from . import models as m

SECRET = os.getenv("JWT_SECRET") or secrets.token_urlsafe(32)  # ephemeral if unset (see SECURITY.md)
COMMAND = ("admin",)


# ---------- passwords & tokens ----------
def hash_pw(pw, salt=None):
    salt = salt or secrets.token_hex(16)
    return f"{salt}${hashlib.pbkdf2_hmac('sha256', pw.encode(), salt.encode(), 200_000).hex()}"


def check_pw(pw, stored):
    try:
        salt, _ = stored.split("$")
    except ValueError:
        return False
    return hmac.compare_digest(hash_pw(pw, salt), stored)


def make_token(user, typ="access"):
    ttl = timedelta(minutes=60) if typ == "access" else timedelta(days=7)
    return jwt.encode({"sub": str(user.id), "role": user.role, "typ": typ,
                       "exp": datetime.now(timezone.utc) + ttl}, SECRET, "HS256")


def decode(token, typ="access"):
    try:
        p = jwt.decode(token, SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Invalid or expired token")
    if p.get("typ") != typ:
        raise HTTPException(401, "Wrong token type")
    return p


def current_user(authorization: str = Header(None), db: Session = Depends(get_db)):
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Missing bearer token")
    u = db.get(m.User, int(decode(authorization[7:])["sub"]))
    if not u or not u.active:
        raise HTTPException(401, "Unknown or disabled user")
    return u


def require(*roles):
    def dep(u=Depends(current_user)):
        if u.role != "admin" and u.role not in roles:
            raise HTTPException(403, f"Role '{u.role}' is not permitted for this action")
        return u
    return dep


def create_user(db, email, password, name, role="user", **kw):
    if role not in m.ROLES:
        raise ValueError("bad role")
    u = m.User(email=email.lower(), name=name, role=role, pw_hash=hash_pw(password), **kw)
    db.add(u)
    db.flush()
    return u


# ---------- rate limiting ----------
HITS = defaultdict(list)


def limit(per_min=None):
    def dep(request: Request):
        n = int(os.getenv("RATE_LIMIT_PER_MIN") or per_min or 60)  # env overrides per-endpoint defaults
        k = (request.client.host if request.client else "?", request.url.path)
        t = time.time()
        HITS[k] = [x for x in HITS[k] if t - x < 60]
        if len(HITS[k]) >= n:
            raise HTTPException(429, "Too many requests, slow down")
        HITS[k].append(t)
    return dep


# ---------- geo (PostGIS on Postgres, haversine fallback on SQLite) ----------
def haversine(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 6371.0088 * 2 * math.asin(math.sqrt(a))


def is_postgres(db: Session) -> bool:
    try:
        return db.bind is not None and db.bind.dialect.name == "postgresql"
    except Exception:
        return False


def postgis_distance_km(db: Session, lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Uses PostGIS ST_Distance when running on PostgreSQL+PostGIS, else falls back to haversine."""
    if is_postgres(db):
        try:
            from sqlalchemy import text

            val = db.execute(
                text(
                    "SELECT ST_Distance("
                    "ST_SetSRID(ST_MakePoint(:lon1, :lat1), 4326)::geography,"
                    "ST_SetSRID(ST_MakePoint(:lon2, :lat2), 4326)::geography"
                    ") / 1000.0"
                ),
                {"lat1": lat1, "lon1": lon1, "lat2": lat2, "lon2": lon2},
            ).scalar()
            if val is not None:
                return float(val)
        except Exception:
            pass
    return haversine(lat1, lon1, lat2, lon2)


def point_in_polygon(lat: float, lon: float, polygon: list) -> bool:
    """Ray-casting geofence check (used on SQLite; PostGIS ST_Contains used when Postgres+PostGIS)."""
    if not polygon or len(polygon) < 3:
        return False
    inside = False
    j = len(polygon) - 1
    for i in range(len(polygon)):
        yi, xi = polygon[i][0], polygon[i][1]
        yj, xj = polygon[j][0], polygon[j][1]
        if ((yi > lat) != (yj > lat)) and (lon < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


# ---------- events (WebSocket + polling fallback share this log) ----------
EVENTS = deque(maxlen=500)
_seq = itertools.count(1)


def publish(type_, payload, audience="command"):
    EVENTS.append({"id": next(_seq), "type": type_, "payload": payload, "audience": audience,
                   "ts": datetime.now(timezone.utc).isoformat()})


def visible(e, u):
    return e["audience"] == "all" or e["audience"] == f"user:{u.id}" or (
        e["audience"] == "command" and u.role in COMMAND)


# ---------- audit (append-only hash chain) ----------
_bind_write_locks: dict[int, threading.Lock] = {}
_bind_locks_guard = threading.Lock()


def _get_bind_lock(bind) -> threading.Lock:
    key = id(bind)
    with _bind_locks_guard:
        lk = _bind_write_locks.get(key)
        if lk is None:
            lk = threading.Lock()
            _bind_write_locks[key] = lk
        return lk


def acquire_session_write_lock(db: Session) -> None:
    if db.info.get("_write_lock") is None:
        lk = _get_bind_lock(db.get_bind())
        lk.acquire()
        db.info["_write_lock"] = lk


def release_session_write_lock(db: Session) -> None:
    db.info.pop("_last_audit_hash", None)
    lk = db.info.pop("_write_lock", None)
    if lk is not None:
        lk.release()


@event.listens_for(Session, "before_flush")
def _on_before_flush(session, flush_context, instances):
    if session.new or session.dirty or session.deleted:
        acquire_session_write_lock(session)


@event.listens_for(Session, "after_commit")
def _on_after_commit(session):
    release_session_write_lock(session)


@event.listens_for(Session, "after_soft_rollback")
def _on_after_rollback(session, previous_transaction):
    if not session.in_transaction():
        release_session_write_lock(session)


@event.listens_for(Session, "after_transaction_end")
def _on_after_tx_end(session, transaction):
    if not session.in_transaction():
        release_session_write_lock(session)


def audit(db, actor, action, entity, entity_id, **detail):
    acquire_session_write_lock(db)
    prev = db.info.get("_last_audit_hash")
    if prev is None:
        with db.get_bind().connect() as conn:
            row_prev = conn.execute(
                select(m.Audit.hash).order_by(m.Audit.id.desc()).limit(1)
            ).scalar()
        prev = row_prev or "GENESIS"
    body = json.dumps({"actor": getattr(actor, "id", actor), "action": action, "entity": entity,
                       "entity_id": entity_id, "detail": detail,
                       "ts": datetime.now(timezone.utc).isoformat()}, sort_keys=True, default=str)
    row_hash = hashlib.sha256((prev + body).encode()).hexdigest()
    db.add(m.Audit(actor_id=getattr(actor, "id", actor), action=action, entity=entity, entity_id=entity_id,
                   body=body, prev_hash=prev, hash=row_hash))
    db.flush()
    db.info["_last_audit_hash"] = row_hash


def verify_chain(db):
    prev = "GENESIS"
    for a in db.query(m.Audit).order_by(m.Audit.id):
        if a.prev_hash != prev or a.hash != hashlib.sha256((prev + a.body).encode()).hexdigest():
            return False, a.id
        prev = a.hash
    return True, None


# ---------- notifications ----------
def notify(db, user_id, kind, body, lang="en", channel="in_app"):
    """In-app only. External channels stay PENDING (provider_not_configured): never claim they were sent."""
    sent = channel == "in_app"
    n = m.Notification(user_id=user_id, kind=kind, body=body, lang=lang, channel=channel,
                       status="SENT" if sent else "PENDING", note=None if sent else "provider_not_configured")
    db.add(n)
    db.flush()
    publish("notification", {"id": n.id, "kind": kind}, audience=f"user:{user_id}")
    return n


def notify_command(db, kind, body):
    for u in db.query(m.User).filter(m.User.role.in_(COMMAND), m.User.active == True):  # noqa: E712
        notify(db, u.id, kind, body)
