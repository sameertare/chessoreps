import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from dotenv import load_dotenv
from psycopg import AsyncConnection
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

_REPO_ROOT = Path(__file__).resolve().parents[3]
_API_ROOT = Path(__file__).resolve().parents[1]
load_dotenv(_REPO_ROOT / ".env", override=False)
load_dotenv(_API_ROOT / ".env", override=False)

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql://chessopreps:chessopreps@localhost:5432/chessopreps",
)
_POOL_MIN_SIZE = max(1, int(os.getenv("DB_POOL_MIN_SIZE", "1")))
_POOL_MAX_SIZE = max(_POOL_MIN_SIZE, int(os.getenv("DB_POOL_MAX_SIZE", "10")))

pool = AsyncConnectionPool(
    conninfo=DATABASE_URL,
    min_size=_POOL_MIN_SIZE,
    max_size=_POOL_MAX_SIZE,
    open=False,
    kwargs={
        "row_factory": dict_row,
        # Disable server-side prepared statements for Supabase/Neon PgBouncer poolers
        "prepare_threshold": None,
    },
)


async def open_pool() -> None:
    await pool.open()


async def close_pool() -> None:
    await pool.close()


@asynccontextmanager
async def get_conn() -> AsyncIterator[AsyncConnection]:
    async with pool.connection() as conn:
        yield conn
