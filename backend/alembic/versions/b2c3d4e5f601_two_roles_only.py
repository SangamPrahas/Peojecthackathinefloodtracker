"""collapse roles to admin and user only

Revision ID: b2c3d4e5f601
Revises: a4cd2d6a1657
Create Date: 2026-12-08
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "b2c3d4e5f601"
down_revision: Union[str, None] = "a4cd2d6a1657"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(sa.text("UPDATE users SET role = 'admin' WHERE role = 'command'"))
    op.execute(sa.text("UPDATE users SET role = 'user' WHERE role NOT IN ('admin', 'user')"))


def downgrade() -> None:
    pass
