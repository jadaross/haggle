"""
Shared pytest fixtures.

- Settings are forced to test values *before* the app is imported, so the
  developer's backend/.env (which may point at production) is never used.
- DB tests need TEST_DATABASE_URL (a disposable Postgres DB; it is wiped).
  Without it they are skipped with a clear reason. JSONB is real Postgres,
  never SQLite.
- `fake_claude` replaces every Anthropic call with deterministic output.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
TEST_DB_URL = os.environ.get("TEST_DATABASE_URL", "")

if TEST_DB_URL and ("render.com" in TEST_DB_URL or "test" not in TEST_DB_URL.rsplit("/", 1)[-1]):
    sys.exit("Refusing to run: TEST_DATABASE_URL must name a database containing 'test' and not be on Render.")

os.environ["DATABASE_URL"] = TEST_DB_URL or "postgresql+asyncpg://nobody@127.0.0.1:1/haggle_test_unset"
os.environ["ANTHROPIC_API_KEY"] = os.environ.get("TEST_ANTHROPIC_API_KEY", "test-anthropic-key")
os.environ["HAGGLE_SECRET_KEY"] = "test-secret"
os.environ.setdefault("HARD_DAILY_CAP", "50")

import httpx  # noqa: E402
from sqlalchemy import text  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine  # noqa: E402
from sqlalchemy.pool import NullPool  # noqa: E402

from app.config import settings  # noqa: E402
from app.db.database import get_db  # noqa: E402
from app.main import app  # noqa: E402
from app.services.event_processor import hash_key  # noqa: E402

RAW_KEY = "test-raw-api-key"
KEY_HASH = hash_key(RAW_KEY)


def _alembic_config():
    from alembic.config import Config

    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "app" / "db" / "migrations"))
    return cfg


@pytest.fixture(scope="session")
def migrated_db():
    """Reset the test DB to `head` once per session (also exercises the migrations)."""
    if not TEST_DB_URL:
        pytest.skip("DB tests skipped: set TEST_DATABASE_URL to a disposable Postgres database")
    from alembic import command

    cfg = _alembic_config()
    command.downgrade(cfg, "base")
    command.upgrade(cfg, "head")
    return cfg


@pytest.fixture
async def db_engine(migrated_db):
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    yield engine
    async with engine.begin() as conn:
        rows = await conn.execute(
            text("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> 'alembic_version'")
        )
        tables = [r[0] for r in rows]
        if tables:
            await conn.execute(text("TRUNCATE " + ", ".join(f'"{t}"' for t in tables) + " CASCADE"))
    await engine.dispose()


@pytest.fixture
async def db(db_engine) -> AsyncSession:
    maker = async_sessionmaker(db_engine, class_=AsyncSession, expire_on_commit=False)
    async with maker() as session:
        yield session


@pytest.fixture
async def client(db_engine):
    maker = async_sessionmaker(db_engine, class_=AsyncSession, expire_on_commit=False)

    async def _get_db():
        async with maker() as session:
            yield session

    app.dependency_overrides[get_db] = _get_db
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
    app.dependency_overrides.pop(get_db, None)


@pytest.fixture
async def nodb_client():
    """Client for endpoints that never touch the DB (e.g. /health)."""
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


@pytest.fixture
async def api_key(db):
    from app.db.models import ApiKey

    db.add(ApiKey(key_hash=KEY_HASH, label="test", floor_pct=80, daily_limit=20, seller_persona="Friendly test seller."))
    await db.commit()
    return RAW_KEY


class FakeClaude:
    """Deterministic stand-in for app.services.claude_service."""

    def __init__(self):
        self.calls: list[dict] = []
        self.text = "Hey! Still got this if you're interested, happy to take offers"
        self.structured_queue: list = []  # dicts returned in order by generate_structured

    def message(self, prompt_version: str, text: str | None = None):
        from app.services.claude_service import GeneratedMessage

        return GeneratedMessage(
            text=text or self.text,
            prompt_version=prompt_version,
            model="fake-claude",
            input_tokens=10,
            output_tokens=5,
            latency_ms=1,
        )


@pytest.fixture
def fake_claude(monkeypatch):
    from app.services import claude_service

    fake = FakeClaude()

    def _opening(event, floor_pct, seller_persona):
        fake.calls.append({"kind": "opening", "item": event.item.id})
        return fake.message("v1_opening")

    def _followup(event, floor_pct, seller_persona):
        fake.calls.append({"kind": "followup", "item": event.item.id})
        return fake.message("v1_followup")

    monkeypatch.setattr(claude_service, "generate_opening_message", _opening)
    monkeypatch.setattr(claude_service, "generate_followup_message", _followup)
    if hasattr(claude_service, "generate_structured"):
        def _structured(system, user, schema=None, *, model=None, max_tokens=512, prompt_version="", effort=None):
            fake.calls.append({"kind": "structured", "system": system, "user": user, "model": model, "prompt_version": prompt_version})
            if not fake.structured_queue:
                raise AssertionError("fake_claude.structured_queue is empty")
            data = fake.structured_queue.pop(0)
            if callable(data):
                data = data(system=system, user=user, prompt_version=prompt_version)
            if isinstance(data, Exception):
                raise data
            return claude_service.StructuredResult(
                data=data, model=model or "fake-claude", input_tokens=10, output_tokens=5, latency_ms=1
            )

        monkeypatch.setattr(claude_service, "generate_structured", _structured)
    return fake
