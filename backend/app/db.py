import os
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

URL = os.getenv("DATABASE_URL", "sqlite:///./reliefmesh.db")
engine = create_engine(URL, connect_args={"check_same_thread": False} if URL.startswith("sqlite") else {})
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
