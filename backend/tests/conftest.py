import os, tempfile, pytest
_d = tempfile.mkdtemp()
os.environ["DATABASE_URL"] = f"sqlite:///{_d}/t.db"
os.environ["UPLOAD_DIR"] = f"{_d}/up"
os.environ["RATE_LIMIT_PER_MIN"] = "10000"
os.environ["JWT_SECRET"] = "test-secret-test-secret-test-secret"
from fastapi.testclient import TestClient
from app.main import app
from app.db import SessionLocal, engine
from app import models as m
from app.core import create_user


@pytest.fixture()
def client():
    m.Base.metadata.drop_all(engine)
    m.Base.metadata.create_all(engine)
    with TestClient(app) as c:
        yield c


class Actor:
    def __init__(self, client, email, pw="password123"):
        r = client.post("/auth/login", json={"email": email, "password": pw}).json()
        self.h = {"Authorization": f"Bearer {r['access_token']}"}
        self.id = r["user_id"]
        self.c = client

    def post(self, *a, **k): return self.c.post(*a, headers=self.h, **k)
    def get(self, *a, **k): return self.c.get(*a, headers=self.h, **k)
    def patch(self, *a, **k): return self.c.patch(*a, headers=self.h, **k)
    def put(self, *a, **k): return self.c.put(*a, headers=self.h, **k)
    def delete(self, *a, **k): return self.c.delete(*a, headers=self.h, **k)


@pytest.fixture()
def world(client):
    with SessionLocal() as db:
        create_user(db, "admin@x.in", "password123", "Admin", "admin")
        create_user(db, "u2@x.in", "password123", "User Two", "user")
        create_user(db, "u3@x.in", "password123", "User Three", "user")
        db.commit()
    client.post("/auth/register", json={"email": "u1@x.in", "password": "password123", "name": "Asha", "lang": "te"})
    w = {
        "admin": Actor(client, "admin@x.in"),
        "u1": Actor(client, "u1@x.in"),
        "u2": Actor(client, "u2@x.in"),
        "u3": Actor(client, "u3@x.in"),
    }
    w["client"] = client
    return w
