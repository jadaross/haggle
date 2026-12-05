"""
Admin (H0-07 follow-up). Issue API keys without DB access (Render's free
Postgres only accepts connections from inside Render).

    curl -X POST $HAGGLE_API/admin/api-keys \
      -H "X-Admin-Secret: $HAGGLE_SECRET_KEY" -H "Content-Type: application/json" \
      -d '{"label": "me"}'

The raw key is returned once; only its SHA-256 hash is stored.
"""
from __future__ import annotations

import hmac
import secrets

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db.database import get_db
from app.db.models import ApiKey
from app.services.event_processor import hash_key

router = APIRouter(prefix="/admin", tags=["admin"], include_in_schema=False)


class NewKeyRequest(BaseModel):
    label: str | None = Field(default=None, max_length=100)
    floor_pct: int = Field(default=80, ge=50, le=100)
    daily_limit: int = Field(default=20, ge=1, le=50)


def require_admin(x_admin_secret: str | None = Header(default=None, max_length=500)) -> None:
    expected = settings.haggle_secret_key
    if not x_admin_secret or not expected or not hmac.compare_digest(x_admin_secret.encode(), expected.encode()):
        raise HTTPException(status_code=401, detail={"error": "unauthorized"})


@router.post("/api-keys", status_code=201, dependencies=[Depends(require_admin)])
async def create_api_key(body: NewKeyRequest, db: AsyncSession = Depends(get_db)):
    raw = "hgl_" + secrets.token_urlsafe(32)
    db.add(ApiKey(key_hash=hash_key(raw), label=body.label, floor_pct=body.floor_pct, daily_limit=body.daily_limit))
    await db.commit()
    return {"api_key": raw, "label": body.label, "note": "Shown once. Paste it into the Haggle popup."}
