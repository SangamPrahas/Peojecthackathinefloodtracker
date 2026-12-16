import os
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

DEFAULT_SQLITE = "sqlite:////tmp/reliefmesh.db" if os.getenv("VERCEL") else "sqlite:///./reliefmesh.db"
URL = os.getenv("DATABASE_URL") or DEFAULT_SQLITE
engine = create_engine(
    URL,
    connect_args={"check_same_thread": False, "timeout": 30} if URL.startswith("sqlite") else {},
)

if URL.startswith("sqlite"):
    @event.listens_for(engine, "connect")
    def _set_sqlite_pragmas(dbapi_conn, _conn_record):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.execute("PRAGMA temp_store=MEMORY")
        cur.close()

SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db():
    db = SessionLocal()
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        if db.in_transaction():
            db.rollback()
        db.close()
