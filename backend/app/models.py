from datetime import datetime, timezone
from typing import Optional
from sqlalchemy import (String, Integer, Float, Boolean, DateTime, ForeignKey, Text, JSON,
                        CheckConstraint, event)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

ROLES = ("user", "admin")


def now():
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class Row:
    id: Mapped[int] = mapped_column(primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


def S(n=60, **k):
    return mapped_column(String(n), **k)


class User(Row, Base):
    __tablename__ = "users"
    email: Mapped[str] = S(120, unique=True, index=True)
    name: Mapped[str] = S(80)
    pw_hash: Mapped[str] = S(200)
    role: Mapped[str] = S(30, index=True)
    org: Mapped[Optional[str]] = S(120, nullable=True)
    phone: Mapped[Optional[str]] = S(20, nullable=True)
    lang: Mapped[str] = S(2, default="en")
    available: Mapped[bool] = mapped_column(Boolean, default=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=False)


class Sos(Row, Base):
    __tablename__ = "sos"
    user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    category: Mapped[str] = S(30, index=True)
    description: Mapped[str] = mapped_column(Text)
    lat: Mapped[float] = mapped_column(Float)
    lon: Mapped[float] = mapped_column(Float)
    people: Mapped[int] = mapped_column(Integer, default=1)
    medical: Mapped[bool] = mapped_column(Boolean, default=False)
    vulnerable: Mapped[bool] = mapped_column(Boolean, default=False)
    isolated: Mapped[bool] = mapped_column(Boolean, default=False)
    alternative_support: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = S(20, default="RECEIVED", index=True)
    priority_score: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    priority_label: Mapped[Optional[str]] = S(10, nullable=True)
    triage: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=False, index=True)


class Inventory(Row, Base):
    __tablename__ = "inventory"
    __table_args__ = (CheckConstraint("quantity >= 0 AND reserved >= 0 AND reserved <= quantity",
                                      name="ck_stock_non_negative"),)
    owner_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    facility: Mapped[str] = S(120)
    facility_type: Mapped[str] = S(30, default="warehouse")
    org: Mapped[Optional[str]] = S(120, nullable=True)
    category: Mapped[str] = S(30, index=True)
    name: Mapped[str] = S(120)
    unit: Mapped[str] = S(20)
    quantity: Mapped[int] = mapped_column(Integer, default=0)
    reserved: Mapped[int] = mapped_column(Integer, default=0)
    low_stock_at: Mapped[int] = mapped_column(Integer, default=0)
    expiry: Mapped[Optional[str]] = S(10, nullable=True)
    lat: Mapped[float] = mapped_column(Float)
    lon: Mapped[float] = mapped_column(Float)
    verified: Mapped[bool] = mapped_column(Boolean, default=False)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=False, index=True)


class StockMove(Row, Base):
    __tablename__ = "stock_moves"
    inventory_id: Mapped[int] = mapped_column(ForeignKey("inventory.id"), index=True)
    delta: Mapped[int] = mapped_column(Integer)
    reason: Mapped[str] = S(200)
    user_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)


class Allocation(Row, Base):
    __tablename__ = "allocations"
    sos_id: Mapped[int] = mapped_column(ForeignKey("sos.id"), index=True)
    inventory_id: Mapped[int] = mapped_column(ForeignKey("inventory.id"), index=True)
    category: Mapped[str] = S(30)
    quantity: Mapped[int] = mapped_column(Integer)
    demand: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = S(20, default="PROPOSED", index=True)
    explanation: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    approved_by: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)


class Vehicle(Row, Base):
    __tablename__ = "vehicles"
    plate: Mapped[str] = S(20, unique=True)
    category: Mapped[str] = S(20)
    capacity: Mapped[int] = mapped_column(Integer)
    lat: Mapped[float] = mapped_column(Float)
    lon: Mapped[float] = mapped_column(Float)
    available: Mapped[bool] = mapped_column(Boolean, default=True)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=False)


class Closure(Row, Base):
    __tablename__ = "closures"
    name: Mapped[str] = S(120)
    lat: Mapped[float] = mapped_column(Float)
    lon: Mapped[float] = mapped_column(Float)
    radius_km: Mapped[float] = mapped_column(Float, default=1.0)
    verified: Mapped[bool] = mapped_column(Boolean, default=False)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=False)


class Mission(Row, Base):
    __tablename__ = "missions"
    allocation_id: Mapped[int] = mapped_column(ForeignKey("allocations.id"), index=True)
    vehicle_id: Mapped[int] = mapped_column(ForeignKey("vehicles.id"))
    responder_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    status: Mapped[str] = S(20, default="CREATED", index=True)
    route: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    eta_min: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    distance_km: Mapped[Optional[float]] = mapped_column(Float, nullable=True)


class Evidence(Row, Base):
    __tablename__ = "evidence"
    mission_id: Mapped[int] = mapped_column(ForeignKey("missions.id"), index=True)
    sha256: Mapped[str] = S(64)
    path: Mapped[str] = S(200)
    content_type: Mapped[str] = S(30)
    uploaded_by: Mapped[int] = mapped_column(Integer)


class Delivery(Row, Base):
    """Immutable once written."""
    __tablename__ = "deliveries"
    mission_id: Mapped[int] = mapped_column(ForeignKey("missions.id"), unique=True)
    quantity: Mapped[int] = mapped_column(Integer)
    recipient_confirmed: Mapped[bool] = mapped_column(Boolean)
    verified_by: Mapped[int] = mapped_column(Integer)
    note: Mapped[Optional[str]] = S(300, nullable=True)


class Notification(Row, Base):
    __tablename__ = "notifications"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    kind: Mapped[str] = S(30)
    body: Mapped[str] = mapped_column(Text)
    lang: Mapped[str] = S(2, default="en")
    channel: Mapped[str] = S(10, default="in_app")
    status: Mapped[str] = S(10, default="PENDING")  # PENDING→SENT→DELIVERED→READ
    note: Mapped[Optional[str]] = S(120, nullable=True)


class AgentTask(Row, Base):
    __tablename__ = "agent_tasks"
    task_id: Mapped[str] = S(20, index=True)
    agent_id: Mapped[str] = S(30, index=True)
    status: Mapped[str] = S(10)
    input_summary: Mapped[str] = mapped_column(Text, default="")
    output: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    confidence: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    evidence: Mapped[Optional[list]] = mapped_column(JSON, nullable=True)
    warnings: Mapped[Optional[list]] = mapped_column(JSON, nullable=True)
    requires_approval: Mapped[bool] = mapped_column(Boolean, default=False)
    fallback: Mapped[bool] = mapped_column(Boolean, default=True)
    attempts: Mapped[int] = mapped_column(Integer, default=1)
    duration_ms: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)


class Audit(Row, Base):
    """Append-only, hash-chained."""
    __tablename__ = "audit"
    actor_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    action: Mapped[str] = S(40, index=True)
    entity: Mapped[str] = S(30)
    entity_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    body: Mapped[str] = mapped_column(Text)
    prev_hash: Mapped[str] = S(64)
    hash: Mapped[str] = S(64)


class Consent(Row, Base):
    __tablename__ = "consents"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    mission_id: Mapped[int] = mapped_column(ForeignKey("missions.id"), index=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class Location(Row, Base):
    __tablename__ = "locations"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    mission_id: Mapped[int] = mapped_column(ForeignKey("missions.id"), index=True)
    lat: Mapped[float] = mapped_column(Float)
    lon: Mapped[float] = mapped_column(Float)
    accuracy_m: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    battery_pct: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    simulated: Mapped[bool] = mapped_column(Boolean, default=False)


class CheckIn(Row, Base):
    __tablename__ = "checkins"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    mission_id: Mapped[int] = mapped_column(ForeignKey("missions.id"), index=True)
    status: Mapped[str] = S(10)  # OK | HELP


class ResponderProfile(Row, Base):
    __tablename__ = "responder_profiles"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), unique=True, index=True)
    skills: Mapped[list] = mapped_column(JSON, default=list)
    org: Mapped[Optional[str]] = S(120, nullable=True)
    verified: Mapped[bool] = mapped_column(Boolean, default=False)


class MissionMessage(Row, Base):
    __tablename__ = "mission_messages"
    mission_id: Mapped[int] = mapped_column(ForeignKey("missions.id"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    sender_name: Mapped[str] = S(80)
    sender_role: Mapped[str] = S(30)
    body: Mapped[str] = mapped_column(Text)


class HazardZone(Row, Base):
    __tablename__ = "hazard_zones"
    name: Mapped[str] = S(120)
    kind: Mapped[str] = S(40, default="flood")
    polygon: Mapped[list] = mapped_column(JSON)  # list of [lat, lon] points
    note: Mapped[Optional[str]] = S(300, nullable=True)
    created_by: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=False, index=True)


class ChatMessage(Row, Base):
    __tablename__ = "chat_messages"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    role: Mapped[str] = S(20)  # user | assistant
    content: Mapped[str] = mapped_column(Text)
    tools_used: Mapped[Optional[list]] = mapped_column(JSON, nullable=True)
    basic_mode: Mapped[bool] = mapped_column(Boolean, default=False)


class SosPhoto(Row, Base):
    __tablename__ = "sos_photos"
    sos_id: Mapped[int] = mapped_column(ForeignKey("sos.id"), index=True)
    sha256: Mapped[str] = S(64)
    path: Mapped[str] = S(200)
    content_type: Mapped[str] = S(30)
    uploaded_by: Mapped[int] = mapped_column(Integer)


@event.listens_for(Delivery, "before_update")
@event.listens_for(Audit, "before_update")
@event.listens_for(Audit, "before_delete")
@event.listens_for(Delivery, "before_delete")
def _immutable(mapper, conn, target):
    raise ValueError(f"{type(target).__name__} records are immutable")
