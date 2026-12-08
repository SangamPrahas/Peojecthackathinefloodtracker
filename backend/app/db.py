import os
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

DEFAULT_SQLITE = "sqlite:////tmp/reliefmesh.db" if os.getenv("VERCEL") else "sqlite:///./reliefmesh.db"
URL = os.getenv("DATABASE_URL") or DEFAULT_SQLITE
engine = create_engine(
    URL,
    connect_args={"check_same_thread": False, "timeout": 30} if URL.startswith("sqlite") else {},
)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db():
    db = SessionLocal()
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        if hasattr(db, "rollback"):
            db.rollback()
        db.close()
