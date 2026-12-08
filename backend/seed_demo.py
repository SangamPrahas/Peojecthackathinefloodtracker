"""Idempotent local demo data seeder for ReliefMesh AI.
Creates 1 Admin, 3 Users, verified supplies, 1 pending supply, vehicles,
a road closure, and a flagged demo scenario (is_simulated=True).
"""
import os
from pathlib import Path

env_file = Path(__file__).resolve().parent / ".env"
if env_file.exists():
    for line in env_file.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip())

from app.db import SessionLocal, engine
from app import models as m, rules
from app.core import create_user, audit


def seed():
    m.Base.metadata.create_all(engine)
    with SessionLocal() as db:
        admin_email = os.getenv("ADMIN_EMAIL", "admin@reliefmesh.local").lower()
        admin_pw = os.getenv("ADMIN_PASSWORD", "AdminPass123!")
        admin = db.query(m.User).filter_by(email=admin_email).first()
        if not admin:
            admin = create_user(db, admin_email, admin_pw, "Governing Admin", "admin", org="District EOC")

        # 3 Users (all with the single 'user' role)
        users_spec = [
            ("user@reliefmesh.local", "Asha Devi", "en", None),
            ("ravi@reliefmesh.local", "Ravi Kumar", "te", "Hyderabad Relief Group"),
            ("suresh@reliefmesh.local", "Suresh Reddy", "hi", "Telangana Volunteers"),
        ]
        users = []
        for email, name, lang, org in users_spec:
            u = db.query(m.User).filter_by(email=email).first()
            if not u:
                u = create_user(db, email, "DemoPass123!", name, "user", lang=lang, org=org)
                audit(db, u, "user.seed", "user", u.id, role="user")
            users.append(u)

        asha, ravi, suresh = users

        if db.query(m.Inventory).filter_by(is_simulated=False).count() == 0:
            depots = [
                (ravi.id, "Hyderabad Central Depot", "warehouse", "Hyderabad Relief Group", "water", "Drinking Water Cans", 4000, 400, 17.385, 78.4867, True),
                (ravi.id, "Hyderabad Central Depot", "warehouse", "Hyderabad Relief Group", "food", "Emergency Ration Kits", 2500, 300, 17.385, 78.4867, True),
                (suresh.id, "Osmania Medical Hub", "hospital", "Telangana Volunteers", "medicine", "Essential Medicine Packs", 600, 80, 17.3753, 78.4804, True),
                (suresh.id, "Osmania Medical Hub", "hospital", "Telangana Volunteers", "firstaid", "First-Aid Kits", 500, 60, 17.3753, 78.4804, True),
                (asha.id, "Secunderabad Community Hall", "shelter", None, "shelter", "Family Tents", 120, 20, 17.4399, 78.4983, False),
            ]
            for owner_id, fac, ftype, org, cat, name, qty, low, lat, lon, ver in depots:
                inv = m.Inventory(
                    owner_id=owner_id,
                    facility=fac,
                    facility_type=ftype,
                    org=org,
                    category=cat,
                    name=name,
                    unit=rules.UNITS[cat],
                    quantity=qty,
                    low_stock_at=low,
                    lat=lat,
                    lon=lon,
                    verified=ver,
                )
                db.add(inv)
                db.flush()
                db.add(m.StockMove(inventory_id=inv.id, delta=qty, reason="initial listing", user_id=owner_id))

        if db.query(m.Vehicle).filter_by(is_simulated=False).count() == 0:
            for plate, cat, cap, lat, lon in [
                ("TS09EL1001", "truck", 4000, 17.385, 78.4867),
                ("TS09EM2042", "ambulance", 200, 17.3753, 78.4804),
                ("TS09ER3088", "boat", 600, 17.412, 78.469),
            ]:
                db.add(m.Vehicle(plate=plate, category=cat, capacity=cap, lat=lat, lon=lon))

        if db.query(m.Closure).filter_by(is_simulated=False).count() == 0:
            db.add(m.Closure(name="Musi Causeway Flooded", lat=17.371, lon=78.495, radius_km=0.8, verified=True))

        if db.query(m.Sos).filter_by(is_simulated=False).count() == 0:
            db.add(
                m.Sos(
                    user_id=asha.id,
                    category="drinking_water",
                    description="Borewells flooded near Moosarambagh; 30 people need clean drinking water.",
                    lat=17.369,
                    lon=78.518,
                    people=30,
                    medical=False,
                    vulnerable=True,
                    isolated=True,
                )
            )
            db.add(
                m.Sos(
                    user_id=asha.id,
                    category="medical_emergency",
                    description="Elderly patients need insulin and first-aid at Begumpet.",
                    lat=17.444,
                    lon=78.467,
                    people=8,
                    medical=True,
                    vulnerable=True,
                    isolated=False,
                )
            )

        # Demo scenario flagged strictly as is_simulated=True
        if db.query(m.Sos).filter_by(is_simulated=True).count() == 0:
            db.add(
                m.Sos(
                    category="flood",
                    description="[DEMO] Godavari floodwaters rising near Bhadrachalam ward 4.",
                    lat=17.668,
                    lon=80.893,
                    people=45,
                    medical=True,
                    vulnerable=True,
                    isolated=True,
                    is_simulated=True,
                )
            )
            db.add(
                m.Inventory(
                    facility="DEMO Khammam Depot",
                    facility_type="warehouse",
                    org="DEMO Relief",
                    category="water",
                    name="DEMO Water Packs",
                    unit="litre",
                    quantity=3000,
                    lat=17.2473,
                    lon=80.1514,
                    verified=True,
                    is_simulated=True,
                )
            )
            db.add(m.Vehicle(plate="DEMO-01", category="boat", capacity=500, lat=17.25, lon=80.15, is_simulated=True))
            db.add(m.Closure(name="DEMO Bridge Closed", lat=17.61, lon=80.82, radius_km=1.5, verified=True, is_simulated=True))

        db.commit()
    print("Seeded ReliefMesh AI (1 Admin, 3 Users, live + demo flagged records).")


if __name__ == "__main__":
    seed()
