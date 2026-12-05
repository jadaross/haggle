import pytest
from sqlalchemy import inspect

from app.config import settings

pytestmark = pytest.mark.db

V2_TABLES = {"items", "buyers", "leads", "conversations", "messages_log", "offers", "item_facts", "price_changes", "actions_audit"}


def test_down_to_0001_and_back(migrated_db):
    import asyncio

    from alembic import command
    from sqlalchemy.ext.asyncio import create_async_engine

    async def snapshot():
        eng = create_async_engine(settings.database_url)
        async with eng.connect() as conn:
            tables = await conn.run_sync(lambda c: set(inspect(c).get_table_names()))
            cols = await conn.run_sync(lambda c: {x["name"] for x in inspect(c).get_columns("api_keys")})
        await eng.dispose()
        return tables, cols

    command.downgrade(migrated_db, "0001")
    tables, cols = asyncio.run(snapshot())
    assert not (V2_TABLES & tables) and "favourite_events" in tables and "bundle_tiers" not in cols

    command.upgrade(migrated_db, "head")
    tables, cols = asyncio.run(snapshot())
    assert V2_TABLES <= tables and "bundle_tiers" in cols
    assert "item_snapshots" not in tables  # H2-02 owns it
