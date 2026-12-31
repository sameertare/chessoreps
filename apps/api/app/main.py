import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
from typing import Literal
from uuid import UUID

import chess
from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app.analytics import compute_fsrs_analytics
from app.auth import (
    DEFAULT_USER_ID,
    create_access_token,
    hash_password,
    resolve_user_id_from_header,
    verify_password,
)
from app.cache import cache_delete, cache_get_json, cache_set_json, redis_ping
from app.coaching import (
    COACHING_MODEL_VERSION,
    active_llm_provider,
    generate_deterministic_coaching,
    generate_game_move_coaching,
    generate_guided_review_feedback,
    maybe_enhance_with_llm,
)
from app.db import close_pool, get_conn, open_pool
from app.embeddings import (
    ENCODER_VERSION,
    compute_structure_embedding,
    compute_structure_embeddings_batch,
    format_pgvector,
)
from app.external_games import (
    build_combined_pgn_tree,
    build_multi_game_pgn,
    fetch_combined_games,
    fetch_external_games,
)
from app.pgn_parser import (
    create_initial_card_state,
    export_nodes_to_pgn,
    normalize_fen,
    parse_pgn_grouped,
    parse_pgn_to_edges,
    review_fsrs_card,
)
from app.repertoire_graph import (
    build_path_to_position,
    build_repertoire_tree,
    get_opponent_replies,
    order_due_cards_by_line,
)

MIGRATIONS_DIR = Path(__file__).resolve().parents[1] / "migrations"


def _effective_user_id(
    auth_user_id: UUID | None,
    explicit_user_id: UUID | None = None,
) -> UUID:
    del explicit_user_id
    if auth_user_id is not None:
        return auth_user_id
    raise HTTPException(
        status_code=401,
        detail="Sign in required to access private repertoires and progress.",
    )


async def _apply_migrations() -> None:
    if not MIGRATIONS_DIR.exists():
        return
    sql_files = sorted(MIGRATIONS_DIR.glob("*.sql"))
    async with get_conn() as conn:
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(7281946501)")
            for sql_file in sql_files:
                sql_text = sql_file.read_text(encoding="utf-8")
                if sql_text.strip():
                    await conn.execute(sql_text)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await open_pool()
    await _apply_migrations()
    try:
        yield
    finally:
        await close_pool()


app = FastAPI(title="ChessOpreps API", version="0.1.0", lifespan=lifespan)

_cors_origins_raw = os.getenv(
    "CORS_ORIGINS", "http://localhost:3000,http://localhost:3001"
)
_cors_origins = [
    origin.strip().rstrip("/")
    for origin in _cors_origins_raw.split(",")
    if origin.strip()
]
_cors_origin_regex = os.getenv("CORS_ORIGIN_REGEX", "").strip() or None

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_origin_regex=_cors_origin_regex,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class DrillReviewRequest(BaseModel):
    node_id: UUID
    rating: int = Field(ge=1, le=4, description="1=Again, 2=Hard, 3=Good, 4=Easy")
    user_id: UUID = DEFAULT_USER_ID


class CoachingExplainRequest(BaseModel):
    node_id: UUID
    user_id: UUID = DEFAULT_USER_ID
    human_move_uci: str | None = None
    human_move_san: str | None = None
    human_probability: float | None = Field(default=None, ge=0.0, le=1.0)
    maia_elo: int | None = None
    stockfish_eval_cp: int | None = None
    stockfish_pv: list[str] = Field(default_factory=list)
    provider: str | None = None
    force_refresh: bool = False


class PositionCoachingExplainRequest(BaseModel):
    fen_before: str
    fen_after: str | None = None
    played_move_uci: str
    played_move_san: str
    best_move_uci: str | None = None
    best_move_san: str | None = None
    classification: str = "good"
    win_loss: float = 0.0
    opening_name: str | None = None
    human_move_uci: str | None = None
    human_move_san: str | None = None
    human_probability: float | None = Field(default=None, ge=0.0, le=1.0)
    maia_elo: int | None = None
    stockfish_eval_cp: int | None = None
    stockfish_pv_san: list[str] = Field(default_factory=list)
    provider: str | None = None
    user_id: UUID = DEFAULT_USER_ID
    force_refresh: bool = False


class GuidedReviewFeedbackRequest(BaseModel):
    fen_before: str
    played_move_san: str
    best_move_san: str | None = None
    best_pv_san: list[str] = Field(default_factory=list)
    classification: str = "mistake"
    win_loss: float = 0.0
    cp_loss: float = 0.0
    opening_name: str | None = None
    phase: str | None = None
    user_thought: str = ""
    provider: str | None = None
    follow_up_question: str | None = None
    chat_history: list[dict[str, str]] = Field(default_factory=list)


async def _ensure_missing_embeddings(
    conn,
    user_id: UUID,
    batch_limit: int = 64,
    repertoire_id: UUID | None = None,
) -> int:
    """Backfill structure_embedding in bounded batches using Maia-2 neural embeddings."""
    async with conn.cursor() as cur:
        if repertoire_id is not None:
            await cur.execute(
                """
                SELECT n.id, n.normalized_fen
                FROM repertoire_nodes n
                JOIN repertoires r ON r.id = n.repertoire_id
                WHERE r.user_id = %s AND n.repertoire_id = %s AND n.structure_embedding IS NULL
                LIMIT %s
                """,
                (user_id, repertoire_id, batch_limit),
            )
        else:
            await cur.execute(
                """
                SELECT n.id, n.normalized_fen
                FROM repertoire_nodes n
                JOIN repertoires r ON r.id = n.repertoire_id
                WHERE r.user_id = %s AND n.structure_embedding IS NULL
                LIMIT %s
                """,
                (user_id, batch_limit),
            )
        missing = await cur.fetchall()
        if not missing:
            return 0
        embeddings = await asyncio.to_thread(
            compute_structure_embeddings_batch,
            [row["normalized_fen"] for row in missing],
        )
        params = [
            (format_pgvector(vec), row["id"])
            for row, vec in zip(missing, embeddings)
        ]
        await cur.executemany(
            """
            UPDATE repertoire_nodes
            SET structure_embedding = %s::vector
            WHERE id = %s
            """,
            params,
        )
        return len(missing)


async def _query_similar_positions(
    conn,
    node_id: UUID | None,
    user_id: UUID,
    target_fen: str,
    limit: int = 4,
) -> list[dict]:
    """Return structurally similar positions via pgvector cosine distance."""
    await _ensure_missing_embeddings(conn, user_id)
    target_vec = format_pgvector(
        await asyncio.to_thread(compute_structure_embedding, target_fen)
    )
    async with conn.cursor() as cur:
        if node_id is not None:
            await cur.execute(
                """
                SELECT
                    n.id::text AS node_id,
                    n.repertoire_id::text AS repertoire_id,
                    r.title AS repertoire_title,
                    r.side,
                    n.normalized_fen,
                    n.move_uci,
                    n.move_san,
                    n.eco_code,
                    n.opening_name,
                    ROUND((1 - (n.structure_embedding <=> %s::vector))::numeric, 4)::float AS similarity
                FROM repertoire_nodes n
                JOIN repertoires r ON r.id = n.repertoire_id
                WHERE r.user_id = %s
                  AND n.id <> %s
                  AND n.structure_embedding IS NOT NULL
                ORDER BY n.structure_embedding <=> %s::vector ASC
                LIMIT %s
                """,
                (target_vec, user_id, node_id, target_vec, limit),
            )
        else:
            await cur.execute(
                """
                SELECT
                    n.id::text AS node_id,
                    n.repertoire_id::text AS repertoire_id,
                    r.title AS repertoire_title,
                    r.side,
                    n.normalized_fen,
                    n.move_uci,
                    n.move_san,
                    n.eco_code,
                    n.opening_name,
                    ROUND((1 - (n.structure_embedding <=> %s::vector))::numeric, 4)::float AS similarity
                FROM repertoire_nodes n
                JOIN repertoires r ON r.id = n.repertoire_id
                WHERE r.user_id = %s
                  AND n.structure_embedding IS NOT NULL
                ORDER BY n.structure_embedding <=> %s::vector ASC
                LIMIT %s
                """,
                (target_vec, user_id, target_vec, limit),
            )
        return await cur.fetchall()


class AuthCredentialsRequest(BaseModel):
    username: str = Field(min_length=2, max_length=48)
    password: str = Field(min_length=4, max_length=128)


class ImportLineRequest(BaseModel):
    moves_uci: list[str] = Field(min_length=1)
    initial_fen: str | None = None
    target_comment: str | None = None
    user_id: UUID = DEFAULT_USER_ID


@app.get("/health")
async def health() -> dict[str, str]:
    redis_ok = await redis_ping()
    return {"status": "ok", "redis": "connected" if redis_ok else "unavailable"}


@app.post("/api/auth/register")
async def register_user(req: AuthCredentialsRequest) -> dict:
    username = req.username.strip().lower()
    if not re.match(r"^[a-z0-9_.-]{2,48}$", username) or username == "local":
        raise HTTPException(
            status_code=400,
            detail="Username must be 2-48 chars (letters, digits, _, ., -) and not 'local'.",
        )
    pw_hash = hash_password(req.password)
    async with get_conn() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    INSERT INTO users (username, password_hash)
                    VALUES (%s, %s)
                    ON CONFLICT (username) DO NOTHING
                    RETURNING id, username
                    """,
                    (username, pw_hash),
                )
                row = await cur.fetchone()
                if row is None:
                    raise HTTPException(status_code=409, detail="Username already exists.")

    token = create_access_token(row["id"], row["username"])
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {"id": str(row["id"]), "username": row["username"]},
    }


@app.post("/api/auth/login")
async def login_user(req: AuthCredentialsRequest) -> dict:
    username = req.username.strip().lower()
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id, username, password_hash FROM users WHERE username = %s",
                (username,),
            )
            row = await cur.fetchone()

    if row is None or not verify_password(req.password, row["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid username or password.")

    token = create_access_token(row["id"], row["username"])
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {"id": str(row["id"]), "username": row["username"]},
    }


@app.get("/api/auth/me")
async def get_current_user(
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    if auth_user_id is None:
        return {"id": None, "username": "guest", "authenticated": False}
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            await cur.execute("SELECT id, username FROM users WHERE id = %s", (auth_user_id,))
            row = await cur.fetchone()
    if row is None:
        raise HTTPException(status_code=401, detail="Account no longer exists.")
    return {
        "id": str(row["id"]),
        "username": row["username"],
        "authenticated": True,
    }


TimeControl = Literal["bullet", "blitz", "rapid", "classical"]


class ExternalGamesTreeRequest(BaseModel):
    platform: Literal["lichess", "chesscom", "both"] = "both"
    lichess_username: str | None = None
    chesscom_username: str | None = None
    side: Literal["white", "black", "both"] = "white"
    limit: int = Field(default=100, ge=1, le=5000)
    since_date: str | None = None
    time_controls: list[TimeControl] | None = None
    max_ply: int = Field(default=24, ge=0, le=200)
    title: str | None = None
    save_as_repertoire: bool = False
    user_id: UUID = DEFAULT_USER_ID


@app.get("/api/external-games")
async def list_external_games(
    platform: Literal["lichess", "chesscom"] = Query(...),
    username: str = Query(..., min_length=1, max_length=64),
    limit: int = Query(10, ge=1, le=100),
    side: Literal["white", "black"] | None = Query(None),
    since_date: str | None = Query(None),
    time_controls: list[TimeControl] | None = Query(None),
) -> dict:
    clean_user = username.strip()
    tc_key = ",".join(sorted(time_controls)) if time_controls else "all"
    cache_key = f"extgames:{platform}:{clean_user.lower()}:{limit}:{side or 'any'}:{since_date or 'any'}:{tc_key}"
    cached = await cache_get_json(cache_key)
    if cached is not None:
        return {**cached, "cached": True}

    try:
        games = await asyncio.to_thread(
            fetch_external_games, platform, clean_user, limit, side, since_date, time_controls
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Failed to fetch games from {platform}: {exc}",
        ) from exc

    payload = {"platform": platform, "username": clean_user, "games": games, "cached": False}
    await cache_set_json(cache_key, payload, ttl_seconds=60)
    return payload


async def _insert_repertoire_group(
    cur,
    effective_user: UUID,
    group_title: str,
    side: Literal["white", "black"],
    edges: list,
) -> dict:
    await cur.execute(
        """
        INSERT INTO repertoires (user_id, title, side)
        VALUES (%s, %s, %s)
        RETURNING id
        """,
        (effective_user, group_title, side),
    )
    rep_row = await cur.fetchone()
    repertoire_id = rep_row["id"]
    group_cards = 0

    edge_embeddings = await asyncio.to_thread(
        compute_structure_embeddings_batch,
        [edge.normalized_fen for edge in edges],
    )
    for edge, vec in zip(edges, edge_embeddings):
        embedding_literal = format_pgvector(vec)
        await cur.execute(
            """
            INSERT INTO repertoire_nodes (
                repertoire_id,
                normalized_fen,
                parent_normalized_fen,
                move_uci,
                move_san,
                eco_code,
                opening_name,
                theory_comment,
                nags,
                is_user_move,
                structure_embedding
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::vector)
            ON CONFLICT (repertoire_id, normalized_fen, move_uci)
            DO UPDATE SET
                theory_comment = COALESCE(EXCLUDED.theory_comment, repertoire_nodes.theory_comment),
                structure_embedding = COALESCE(repertoire_nodes.structure_embedding, EXCLUDED.structure_embedding)
            RETURNING id, is_user_move
            """,
            (
                repertoire_id,
                edge.normalized_fen,
                edge.parent_normalized_fen,
                edge.move_uci,
                edge.move_san,
                edge.eco_code,
                edge.opening_name,
                edge.theory_comment,
                edge.nags,
                edge.is_user_move,
                embedding_literal,
            ),
        )
        node_row = await cur.fetchone()

        if node_row["is_user_move"]:
            card_state, due_at = create_initial_card_state()
            await cur.execute(
                """
                INSERT INTO user_srs_cards (user_id, node_id, card_state, due_at)
                VALUES (%s, %s, %s::jsonb, %s)
                ON CONFLICT (user_id, node_id) DO NOTHING
                """,
                (effective_user, node_row["id"], json.dumps(card_state), due_at),
            )
            group_cards += cur.rowcount

    return {
        "repertoire_id": str(repertoire_id),
        "title": group_title,
        "side": side,
        "nodes_imported": len(edges),
        "cards_created": group_cards,
    }


@app.post("/api/external-games/tree")
async def build_external_games_tree(
    req: ExternalGamesTreeRequest,
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = (
        _effective_user_id(auth_user_id, req.user_id)
        if req.save_as_repertoire
        else None
    )
    if req.side == "both" and req.save_as_repertoire:
        raise HTTPException(
            status_code=400,
            detail="Select White or Black to save a drill repertoire; use White + Black for multi-game downloads or analysis.",
        )

    fetch_side: Literal["white", "black"] | None = None if req.side == "both" else req.side
    try:
        games = await asyncio.to_thread(
            fetch_combined_games,
            req.platform,
            req.lichess_username,
            req.chesscom_username,
            req.limit,
            fetch_side,
            req.since_date,
            req.time_controls,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Failed to fetch external games: {exc}",
        ) from exc

    if not games:
        side_desc = "White & Black" if req.side == "both" else req.side
        raise HTTPException(
            status_code=404,
            detail=f"No {side_desc} games found matching the selected filters.",
        )

    default_title_parts = []
    if req.platform in ("lichess", "both") and req.lichess_username:
        default_title_parts.append(f"Lichess:{req.lichess_username.strip()}")
    if req.platform in ("chesscom", "both") and req.chesscom_username:
        default_title_parts.append(f"Chess.com:{req.chesscom_username.strip()}")
    side_label = "White + Black" if req.side == "both" else req.side.capitalize()
    tree_title = (
        req.title.strip()
        if req.title and req.title.strip()
        else f"{' + '.join(default_title_parts)} ({side_label})"
    )

    games_pgn = await asyncio.to_thread(build_multi_game_pgn, games)
    pgn_str = ""
    edges = []
    if req.side in ("white", "black"):
        pgn_str, edges = await asyncio.to_thread(
            build_combined_pgn_tree, games, req.side, tree_title, req.max_ply
        )
        if not edges and not games_pgn:
            raise HTTPException(
                status_code=400,
                detail="Fetched games had no standard-position moves to merge.",
            )

    if req.save_as_repertoire and not edges:
        raise HTTPException(
            status_code=400,
            detail="Fetched games had no standard-position moves to save as a repertoire.",
        )

    repertoire_result = None
    if req.save_as_repertoire and edges and req.side in ("white", "black"):
        async with get_conn() as conn:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    repertoire_result = await _insert_repertoire_group(
                        cur, effective_user, tree_title, req.side, edges
                    )

    slug = re.sub(r"[^a-z0-9]+", "-", tree_title.lower()).strip("-") or "combined-tree"
    lichess_count = sum(1 for g in games if g.get("platform") == "lichess")
    chesscom_count = sum(1 for g in games if g.get("platform") == "chesscom")

    return {
        "title": tree_title,
        "side": req.side,
        "filename": f"{slug}.pgn",
        "games_filename": f"{slug}-all-games.pgn",
        "games_count": len(games),
        "lichess_count": lichess_count,
        "chesscom_count": chesscom_count,
        "nodes_count": len(edges),
        "pgn": pgn_str,
        "games_pgn": games_pgn,
        "games_preview": games[:25],
        "repertoire": repertoire_result,
    }


@app.get("/api/repertoires")
async def list_repertoires(
    user_id: UUID = Query(DEFAULT_USER_ID),
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> list[dict]:
    if auth_user_id is None:
        return []
    effective_user = _effective_user_id(auth_user_id, user_id)
    now = datetime.now(timezone.utc)
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """
                SELECT
                    r.id::text AS id,
                    r.title,
                    r.side,
                    COUNT(DISTINCT n.id)::int AS total_nodes,
                    COUNT(DISTINCT CASE WHEN c.due_at <= %s THEN c.node_id END)::int AS due_count
                FROM repertoires r
                LEFT JOIN repertoire_nodes n ON n.repertoire_id = r.id
                LEFT JOIN user_srs_cards c
                    ON c.node_id = n.id AND c.user_id = r.user_id
                WHERE r.user_id = %s
                GROUP BY r.id, r.title, r.side, r.created_at
                ORDER BY r.created_at DESC, r.title ASC
                """,
                (now, effective_user),
            )
            return await cur.fetchall()


@app.delete("/api/repertoires/{repertoire_id}")
async def delete_repertoire(
    repertoire_id: UUID,
    user_id: UUID = Query(DEFAULT_USER_ID),
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, user_id)
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """
                DELETE FROM repertoires
                WHERE id = %s AND user_id = %s
                RETURNING id
                """,
                (repertoire_id, effective_user),
            )
            row = await cur.fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Repertoire not found.")
    return {"deleted": True, "repertoire_id": str(repertoire_id)}


@app.post("/api/repertoires/import")
async def import_repertoire(
    side: Literal["white", "black"] = Form(...),
    title: str | None = Form(None),
    split_by_opening: bool = Form(True),
    pgn_text: str | None = Form(None),
    file: UploadFile | None = File(None),
    user_id: UUID = Form(DEFAULT_USER_ID),
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, user_id)
    raw_pgn = ""
    if file is not None:
        max_upload_bytes = 15 * 1024 * 1024
        raw_bytes = await file.read(max_upload_bytes + 1)
        if len(raw_bytes) > max_upload_bytes:
            raise HTTPException(status_code=413, detail="Uploaded PGN file exceeds 15 MB limit.")
        raw_pgn = raw_bytes.decode("utf-8", errors="replace")
    elif pgn_text is not None:
        raw_pgn = pgn_text

    if not raw_pgn.strip():
        raise HTTPException(status_code=400, detail="Provide a non-empty .pgn file or pgn_text.")

    custom_title = title.strip() if title and title.strip() else None

    try:
        if split_by_opening and custom_title is None:
            groups = parse_pgn_grouped(raw_pgn, side)
        else:
            default_title, edges = parse_pgn_to_edges(raw_pgn, side)
            groups = (
                [(custom_title or default_title or "Untitled Repertoire", edges)]
                if edges
                else []
            )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not groups:
        raise HTTPException(status_code=400, detail="No valid chess moves found in PGN.")

    created_repertoires: list[dict] = []
    total_nodes = 0
    total_cards = 0

    async with get_conn() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                for group_title, edges in groups:
                    rep_info = await _insert_repertoire_group(
                        cur, effective_user, group_title, side, edges
                    )
                    total_nodes += rep_info["nodes_imported"]
                    total_cards += rep_info["cards_created"]
                    created_repertoires.append(rep_info)

    first = created_repertoires[0]
    return {
        "repertoire_id": first["repertoire_id"],
        "title": first["title"],
        "side": side,
        "repertoires_created": len(created_repertoires),
        "repertoires": created_repertoires,
        "nodes_imported": total_nodes,
        "cards_created": total_cards,
    }


@app.get("/api/repertoires/{repertoire_id}/due")
async def get_due_drills(
    repertoire_id: UUID,
    user_id: UUID = Query(DEFAULT_USER_ID),
    limit: int = Query(50, ge=1, le=200),
    mode: Literal["line", "due"] = Query("line"),
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, user_id)
    now = datetime.now(timezone.utc)
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id FROM repertoires WHERE id = %s AND user_id = %s",
                (repertoire_id, effective_user),
            )
            if await cur.fetchone() is None:
                raise HTTPException(status_code=404, detail="Repertoire not found.")

            await cur.execute(
                """
                SELECT
                    id,
                    normalized_fen,
                    parent_normalized_fen,
                    move_uci,
                    move_san,
                    eco_code,
                    opening_name,
                    theory_comment,
                    nags,
                    is_user_move
                FROM repertoire_nodes
                WHERE repertoire_id = %s
                """,
                (repertoire_id,),
            )
            all_nodes = await cur.fetchall()

            await cur.execute(
                """
                SELECT
                    n.id::text AS node_id,
                    n.repertoire_id::text AS repertoire_id,
                    r.side,
                    n.parent_normalized_fen,
                    n.normalized_fen,
                    n.move_uci,
                    n.move_san,
                    n.eco_code,
                    n.opening_name,
                    n.theory_comment,
                    n.nags,
                    c.due_at
                FROM repertoire_nodes n
                JOIN repertoires r ON r.id = n.repertoire_id
                JOIN user_srs_cards c ON c.node_id = n.id
                WHERE n.repertoire_id = %s
                  AND c.user_id = %s
                  AND n.is_user_move = TRUE
                  AND c.due_at <= %s
                ORDER BY c.due_at ASC, n.id ASC
                LIMIT %s
                """,
                (repertoire_id, effective_user, now, limit),
            )
            rows = await cur.fetchall()

    cards = []
    due_by_parent_fen: dict[str, list[str]] = {}
    for row in rows:
        item = dict(row)
        if isinstance(item.get("due_at"), datetime):
            item["due_at"] = item["due_at"].isoformat()
        cards.append(item)
        if item.get("parent_normalized_fen"):
            due_by_parent_fen.setdefault(item["parent_normalized_fen"], []).append(
                item["node_id"]
            )

    if mode == "line":
        cards = order_due_cards_by_line(all_nodes, cards)

    for item in cards:
        item["line_moves"] = build_path_to_position(
            all_nodes, item.get("parent_normalized_fen")
        )
        item["opponent_replies"] = get_opponent_replies(
            all_nodes, item["normalized_fen"], due_by_parent_fen
        )

    return {"repertoire_id": str(repertoire_id), "mode": mode, "cards": cards}


@app.get("/api/repertoires/{repertoire_id}/tree")
async def get_repertoire_tree(
    repertoire_id: UUID,
    user_id: UUID = Query(DEFAULT_USER_ID),
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, user_id)
    now = datetime.now(timezone.utc)
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id, title, side FROM repertoires WHERE id = %s AND user_id = %s",
                (repertoire_id, effective_user),
            )
            rep = await cur.fetchone()
            if rep is None:
                raise HTTPException(status_code=404, detail="Repertoire not found.")

            await cur.execute(
                """
                SELECT
                    n.id,
                    n.normalized_fen,
                    n.parent_normalized_fen,
                    n.move_uci,
                    n.move_san,
                    n.eco_code,
                    n.opening_name,
                    n.theory_comment,
                    n.nags,
                    n.is_user_move,
                    (c.due_at IS NOT NULL AND c.due_at <= %s) AS is_due
                FROM repertoire_nodes n
                LEFT JOIN user_srs_cards c
                    ON c.node_id = n.id AND c.user_id = %s
                WHERE n.repertoire_id = %s
                """,
                (now, effective_user, repertoire_id),
            )
            nodes = await cur.fetchall()

    due_ids = {str(row["id"]) for row in nodes if row.get("is_due")}
    tree = build_repertoire_tree(nodes, due_ids)
    return {
        "repertoire_id": str(repertoire_id),
        "title": rep["title"],
        "side": rep["side"],
        "nodes": tree,
    }


@app.get("/api/nodes/{node_id}/similar")
async def get_similar_positions(
    node_id: UUID,
    user_id: UUID = Query(DEFAULT_USER_ID),
    limit: int = Query(4, ge=1, le=12),
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, user_id)
    async with get_conn() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    SELECT n.id, n.normalized_fen, n.move_san
                    FROM repertoire_nodes n
                    JOIN repertoires r ON r.id = n.repertoire_id
                    WHERE n.id = %s AND r.user_id = %s
                    """,
                    (node_id, effective_user),
                )
                node = await cur.fetchone()
                if node is None:
                    raise HTTPException(status_code=404, detail="Repertoire node not found.")

            similar = await _query_similar_positions(
                conn, node_id, effective_user, node["normalized_fen"], limit=limit
            )

    return {
        "node_id": str(node_id),
        "move_san": node["move_san"],
        "similar_positions": similar,
    }


@app.post("/api/coaching/explain")
async def explain_move_coaching(
    req: CoachingExplainRequest,
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, req.user_id)
    async with get_conn() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    SELECT
                        n.id,
                        n.parent_normalized_fen,
                        n.normalized_fen,
                        n.move_uci,
                        n.move_san,
                        n.eco_code,
                        n.opening_name,
                        n.theory_comment
                    FROM repertoire_nodes n
                    JOIN repertoires r ON r.id = n.repertoire_id
                    WHERE n.id = %s AND r.user_id = %s
                    """,
                    (req.node_id, effective_user),
                )
                node = await cur.fetchone()
                if node is None:
                    raise HTTPException(status_code=404, detail="Repertoire node not found.")

                provider = active_llm_provider(req.provider)
                pv_key = ",".join(req.stockfish_pv[:6]) if req.stockfish_pv else "none"
                eval_key = str(req.stockfish_eval_cp) if req.stockfish_eval_cp is not None else "none"
                prob_key = (
                    f"{req.human_probability:.2f}"
                    if req.human_probability is not None
                    else "none"
                )
                cache_key = (
                    f"{req.node_id}:{req.human_move_uci or 'none'}:{prob_key}:"
                    f"{req.maia_elo or 1500}:{eval_key}:{pv_key}:{provider}:{COACHING_MODEL_VERSION}"
                )

                cached_coaching = None
                if not req.force_refresh:
                    cached_coaching = await cache_get_json(f"coach:{cache_key}")
                    if cached_coaching is None:
                        await cur.execute(
                            """
                            SELECT coaching_json, model_version
                            FROM coaching_cache
                            WHERE cache_key = %s
                            """,
                            (cache_key,),
                        )
                        cache_row = await cur.fetchone()
                        if cache_row is not None:
                            raw_json = cache_row["coaching_json"]
                            cached_coaching = (
                                json.loads(raw_json) if isinstance(raw_json, str) else raw_json
                            )
                            await cache_set_json(f"coach:{cache_key}", cached_coaching, ttl_seconds=3600)

                if cached_coaching is None:
                    parent_fen = (
                        node["parent_normalized_fen"]
                        or "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -"
                    )
                    base = generate_deterministic_coaching(
                        parent_fen=parent_fen,
                        expected_move_uci=node["move_uci"],
                        expected_move_san=node["move_san"],
                        opening_name=node["opening_name"],
                        eco_code=node["eco_code"],
                        theory_comment=node["theory_comment"],
                        human_move_uci=req.human_move_uci,
                        human_move_san=req.human_move_san,
                        human_probability=req.human_probability,
                        maia_elo=req.maia_elo,
                        stockfish_eval_cp=req.stockfish_eval_cp,
                        stockfish_pv=req.stockfish_pv,
                    )
                    coaching = await asyncio.to_thread(
                        maybe_enhance_with_llm,
                        base_coaching=base,
                        parent_fen=parent_fen,
                        expected_move_san=node["move_san"],
                        opening_name=node["opening_name"],
                        human_move_san=req.human_move_san,
                        provider_override=req.provider,
                    )
                    await cur.execute(
                        """
                        INSERT INTO coaching_cache (cache_key, coaching_json, model_version)
                        VALUES (%s, %s::jsonb, %s)
                        ON CONFLICT (cache_key)
                        DO UPDATE SET
                            coaching_json = EXCLUDED.coaching_json,
                            model_version = EXCLUDED.model_version,
                            created_at = NOW()
                        """,
                        (cache_key, json.dumps(coaching), COACHING_MODEL_VERSION),
                    )
                    await cache_set_json(f"coach:{cache_key}", coaching, ttl_seconds=3600)
                    was_cached = False
                else:
                    coaching = cached_coaching
                    was_cached = True

            similar = await _query_similar_positions(
                conn, req.node_id, effective_user, node["normalized_fen"], limit=3
            )

    return {
        "node_id": str(req.node_id),
        "cached": was_cached,
        "model_version": COACHING_MODEL_VERSION,
        "coaching": coaching,
        "similar_positions": similar,
    }


@app.post("/api/coaching/guided-review")
async def guided_review_feedback(req: GuidedReviewFeedbackRequest) -> dict:
    try:
        chess.Board(req.fen_before)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid FEN.") from exc

    feedback = await asyncio.to_thread(
        generate_guided_review_feedback,
        fen_before=req.fen_before,
        played_move_san=req.played_move_san,
        best_move_san=req.best_move_san,
        best_pv_san=req.best_pv_san,
        classification=req.classification,
        win_loss=req.win_loss,
        cp_loss=req.cp_loss,
        opening_name=req.opening_name,
        phase=req.phase,
        user_thought=req.user_thought,
        provider_override=req.provider,
        follow_up_question=req.follow_up_question,
        chat_history=req.chat_history,
    )
    return {"feedback": feedback}


@app.post("/api/coaching/explain-position")
async def explain_arbitrary_position(
    req: PositionCoachingExplainRequest,
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, req.user_id)
    try:
        board = chess.Board(req.fen_before)
        move = chess.Move.from_uci(req.played_move_uci)
        if not move or move not in board.legal_moves:
            raise ValueError("Illegal move for position")
        if req.fen_after:
            chess.Board(req.fen_after)
        if req.best_move_uci:
            best_mv = chess.Move.from_uci(req.best_move_uci)
            if not best_mv or best_mv not in board.legal_moves:
                raise ValueError("Illegal best_move_uci for position")
        if req.human_move_uci:
            human_mv = chess.Move.from_uci(req.human_move_uci)
            if not human_mv or human_mv not in board.legal_moves:
                raise ValueError("Illegal human_move_uci for position")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid FEN or illegal move UCI.") from exc

    provider = active_llm_provider(req.provider)
    norm_fen = " ".join(req.fen_before.strip().split()[:4])
    pv_key = ",".join(req.stockfish_pv_san[:6]) if req.stockfish_pv_san else "none"
    eval_key = str(req.stockfish_eval_cp) if req.stockfish_eval_cp is not None else "none"
    prob_key = f"{req.human_probability:.2f}" if req.human_probability is not None else "none"
    opening_key = (req.opening_name or "none").strip()[:48]
    cache_key = (
        f"pos:{norm_fen}:{req.played_move_uci}:{req.best_move_uci or 'none'}:"
        f"{req.classification}:{req.win_loss:.1f}:{opening_key}:"
        f"{req.human_move_uci or 'none'}:{prob_key}:{req.maia_elo or 1500}:"
        f"{eval_key}:{pv_key}:{provider}:{COACHING_MODEL_VERSION}"
    )

    async with get_conn() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                cached_coaching = None
                if not req.force_refresh:
                    cached_coaching = await cache_get_json(f"coach:{cache_key}")
                    if cached_coaching is None:
                        await cur.execute(
                            "SELECT coaching_json FROM coaching_cache WHERE cache_key = %s",
                            (cache_key,),
                        )
                        cache_row = await cur.fetchone()
                        if cache_row is not None:
                            raw_json = cache_row["coaching_json"]
                            cached_coaching = (
                                json.loads(raw_json) if isinstance(raw_json, str) else raw_json
                            )
                            await cache_set_json(f"coach:{cache_key}", cached_coaching, ttl_seconds=3600)

                if cached_coaching is None:
                    base = generate_game_move_coaching(
                        fen_before=req.fen_before,
                        played_move_uci=req.played_move_uci,
                        played_move_san=req.played_move_san,
                        best_move_uci=req.best_move_uci,
                        best_move_san=req.best_move_san,
                        classification=req.classification,
                        win_loss=req.win_loss,
                        opening_name=req.opening_name,
                        human_move_uci=req.human_move_uci,
                        human_move_san=req.human_move_san,
                        human_probability=req.human_probability,
                        maia_elo=req.maia_elo,
                        stockfish_eval_cp=req.stockfish_eval_cp,
                        stockfish_pv_san=req.stockfish_pv_san,
                    )
                    coaching = await asyncio.to_thread(
                        maybe_enhance_with_llm,
                        base_coaching=base,
                        parent_fen=req.fen_before,
                        expected_move_san=req.best_move_san or req.played_move_san,
                        opening_name=req.opening_name,
                        human_move_san=req.human_move_san,
                        provider_override=req.provider,
                    )
                    await cur.execute(
                        """
                        INSERT INTO coaching_cache (cache_key, coaching_json, model_version)
                        VALUES (%s, %s::jsonb, %s)
                        ON CONFLICT (cache_key)
                        DO UPDATE SET
                            coaching_json = EXCLUDED.coaching_json,
                            model_version = EXCLUDED.model_version,
                            created_at = NOW()
                        """,
                        (cache_key, json.dumps(coaching), COACHING_MODEL_VERSION),
                    )
                    await cache_set_json(f"coach:{cache_key}", coaching, ttl_seconds=3600)
                    was_cached = False
                else:
                    coaching = cached_coaching
                    was_cached = True

        similar = await _query_similar_positions(
            conn, None, effective_user, req.fen_after or req.fen_before, limit=3
        )

    return {
        "cached": was_cached,
        "model_version": COACHING_MODEL_VERSION,
        "coaching": coaching,
        "similar_positions": similar,
    }


class NodeNoteUpdateRequest(BaseModel):
    theory_comment: str | None = None
    user_id: UUID = DEFAULT_USER_ID


class RepertoireNodeCreateRequest(BaseModel):
    parent_normalized_fen: str
    move: str = Field(min_length=2, max_length=16, description="SAN or UCI move")
    theory_comment: str | None = None
    user_id: UUID = DEFAULT_USER_ID


class IndexEmbeddingsRequest(BaseModel):
    repertoire_id: UUID | None = None
    user_id: UUID = DEFAULT_USER_ID
    batch_limit: int = Field(default=512, ge=1, le=2000)
    sync_all: bool = False


@app.post("/api/repertoires/index-embeddings")
async def index_repertoire_embeddings(
    req: IndexEmbeddingsRequest | None = None,
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    payload = req or IndexEmbeddingsRequest()
    effective_user = _effective_user_id(auth_user_id, payload.user_id)
    indexed_total = 0
    async with get_conn() as conn:
        while True:
            async with conn.transaction():
                count = await _ensure_missing_embeddings(
                    conn,
                    effective_user,
                    batch_limit=payload.batch_limit,
                    repertoire_id=payload.repertoire_id,
                )
            indexed_total += count
            if count == 0 or not payload.sync_all:
                break

        async with conn.cursor() as cur:
            if payload.repertoire_id is not None:
                await cur.execute(
                    """
                    SELECT COUNT(*)::int AS remaining
                    FROM repertoire_nodes n
                    JOIN repertoires r ON r.id = n.repertoire_id
                    WHERE r.user_id = %s
                      AND n.repertoire_id = %s
                      AND n.structure_embedding IS NULL
                    """,
                    (effective_user, payload.repertoire_id),
                )
            else:
                await cur.execute(
                    """
                    SELECT COUNT(*)::int AS remaining
                    FROM repertoire_nodes n
                    JOIN repertoires r ON r.id = n.repertoire_id
                    WHERE r.user_id = %s
                      AND n.structure_embedding IS NULL
                    """,
                    (effective_user,),
                )
            remaining = (await cur.fetchone())["remaining"]

    return {
        "indexed_nodes": indexed_total,
        "remaining": remaining,
        "encoder": ENCODER_VERSION,
    }


@app.patch("/api/nodes/{node_id}")
async def update_node_note(
    node_id: UUID,
    req: NodeNoteUpdateRequest,
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, req.user_id)
    cleaned = req.theory_comment.strip() if req.theory_comment and req.theory_comment.strip() else None
    async with get_conn() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    UPDATE repertoire_nodes n
                    SET theory_comment = %s
                    FROM repertoires r
                    WHERE n.id = %s
                      AND r.id = n.repertoire_id
                      AND r.user_id = %s
                    RETURNING n.id::text AS node_id, n.theory_comment
                    """,
                    (cleaned, node_id, effective_user),
                )
                row = await cur.fetchone()
                if row is None:
                    raise HTTPException(status_code=404, detail="Repertoire node not found.")

                await cur.execute(
                    "SELECT cache_key FROM coaching_cache WHERE cache_key LIKE %s",
                    (f"{node_id}:%",),
                )
                stale_keys = [r["cache_key"] for r in await cur.fetchall()]
                await cur.execute(
                    "DELETE FROM coaching_cache WHERE cache_key LIKE %s",
                    (f"{node_id}:%",),
                )

    for key in stale_keys:
        await cache_delete(f"coach:{key}")

    return {"node_id": row["node_id"], "theory_comment": row["theory_comment"]}


@app.post("/api/repertoires/{repertoire_id}/nodes")
async def add_repertoire_node(
    repertoire_id: UUID,
    req: RepertoireNodeCreateRequest,
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, req.user_id)
    async with get_conn() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                await cur.execute(
                    "SELECT id, title, side FROM repertoires WHERE id = %s AND user_id = %s",
                    (repertoire_id, effective_user),
                )
                rep = await cur.fetchone()
                if rep is None:
                    raise HTTPException(status_code=404, detail="Repertoire not found.")

                parent_parts = req.parent_normalized_fen.strip().split()
                full_parent_fen = (
                    " ".join(parent_parts[:6])
                    if len(parent_parts) >= 6
                    else f"{' '.join(parent_parts[:4])} 0 1"
                )
                try:
                    board = chess.Board(full_parent_fen)
                except ValueError as exc:
                    raise HTTPException(status_code=400, detail="Invalid parent FEN.") from exc

                raw_move = req.move.strip()
                move_obj: chess.Move | None = None
                try:
                    move_obj = board.parse_san(raw_move)
                except ValueError:
                    try:
                        candidate = chess.Move.from_uci(raw_move.lower())
                        if candidate in board.legal_moves:
                            move_obj = candidate
                    except ValueError:
                        move_obj = None

                if move_obj is None or move_obj == chess.Move.null() or move_obj not in board.legal_moves:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Illegal move '{raw_move}' for position.",
                    )

                parent_norm = normalize_fen(board)
                move_san = board.san(move_obj)
                move_uci = move_obj.uci()
                is_user_move = (
                    (board.turn == chess.WHITE and rep["side"] == "white")
                    or (board.turn == chess.BLACK and rep["side"] == "black")
                )
                board.push(move_obj)
                child_norm = normalize_fen(board)
                cleaned_comment = (
                    req.theory_comment.strip()
                    if req.theory_comment and req.theory_comment.strip()
                    else None
                )
                embedding_literal = format_pgvector(
                    await asyncio.to_thread(compute_structure_embedding, child_norm)
                )

                await cur.execute(
                    """
                    INSERT INTO repertoire_nodes (
                        repertoire_id,
                        normalized_fen,
                        parent_normalized_fen,
                        move_uci,
                        move_san,
                        opening_name,
                        theory_comment,
                        nags,
                        is_user_move,
                        structure_embedding
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, '{}', %s, %s::vector)
                    ON CONFLICT (repertoire_id, normalized_fen, move_uci)
                    DO UPDATE SET
                        theory_comment = COALESCE(EXCLUDED.theory_comment, repertoire_nodes.theory_comment)
                    RETURNING id::text AS node_id, normalized_fen, parent_normalized_fen, move_uci, move_san, theory_comment, is_user_move
                    """,
                    (
                        repertoire_id,
                        child_norm,
                        parent_norm,
                        move_uci,
                        move_san,
                        rep["title"],
                        cleaned_comment,
                        is_user_move,
                        embedding_literal,
                    ),
                )
                node_row = await cur.fetchone()

                card_created = False
                if is_user_move:
                    card_state, due_at = create_initial_card_state()
                    await cur.execute(
                        """
                        INSERT INTO user_srs_cards (user_id, node_id, card_state, due_at)
                        VALUES (%s, %s, %s::jsonb, %s)
                        ON CONFLICT (user_id, node_id) DO NOTHING
                        """,
                        (effective_user, node_row["node_id"], json.dumps(card_state), due_at),
                    )
                    card_created = cur.rowcount > 0

    return {**node_row, "card_created": card_created}


@app.post("/api/repertoires/{repertoire_id}/import-line")
async def import_line_into_repertoire(
    repertoire_id: UUID,
    req: ImportLineRequest,
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, req.user_id)
    try:
        board = chess.Board(req.initial_fen) if req.initial_fen else chess.Board()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid initial_fen.") from exc

    async with get_conn() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                await cur.execute(
                    "SELECT id, title, side FROM repertoires WHERE id = %s AND user_id = %s",
                    (repertoire_id, effective_user),
                )
                rep = await cur.fetchone()
                if rep is None:
                    raise HTTPException(status_code=404, detail="Repertoire not found.")

                parsed_steps: list[dict] = []
                for idx, raw_uci in enumerate(req.moves_uci):
                    try:
                        move_obj = chess.Move.from_uci(raw_uci.strip().lower())
                        if move_obj not in board.legal_moves:
                            raise ValueError("Illegal move")
                    except ValueError as exc:
                        raise HTTPException(
                            status_code=400,
                            detail=f"Illegal move '{raw_uci}' at ply {idx + 1}.",
                        ) from exc

                    parent_norm = normalize_fen(board)
                    move_san = board.san(move_obj)
                    move_uci = move_obj.uci()
                    is_user_move = (
                        (board.turn == chess.WHITE and rep["side"] == "white")
                        or (board.turn == chess.BLACK and rep["side"] == "black")
                    )
                    board.push(move_obj)
                    child_norm = normalize_fen(board)
                    is_last = idx == len(req.moves_uci) - 1
                    comment = (
                        req.target_comment.strip()
                        if is_last and req.target_comment and req.target_comment.strip()
                        else None
                    )
                    parsed_steps.append(
                        {
                            "parent_norm": parent_norm,
                            "child_norm": child_norm,
                            "move_uci": move_uci,
                            "move_san": move_san,
                            "is_user_move": is_user_move,
                            "comment": comment,
                        }
                    )

                embeddings = await asyncio.to_thread(
                    compute_structure_embeddings_batch,
                    [s["child_norm"] for s in parsed_steps],
                )
                cards_created = 0
                last_node_id = None
                last_move_san = None

                for step, vec in zip(parsed_steps, embeddings):
                    await cur.execute(
                        """
                        INSERT INTO repertoire_nodes (
                            repertoire_id,
                            normalized_fen,
                            parent_normalized_fen,
                            move_uci,
                            move_san,
                            opening_name,
                            theory_comment,
                            nags,
                            is_user_move,
                            structure_embedding
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, '{}', %s, %s::vector)
                        ON CONFLICT (repertoire_id, normalized_fen, move_uci)
                        DO UPDATE SET
                            theory_comment = COALESCE(EXCLUDED.theory_comment, repertoire_nodes.theory_comment)
                        RETURNING id::text AS node_id
                        """,
                        (
                            repertoire_id,
                            step["child_norm"],
                            step["parent_norm"],
                            step["move_uci"],
                            step["move_san"],
                            rep["title"],
                            step["comment"],
                            step["is_user_move"],
                            format_pgvector(vec),
                        ),
                    )
                    node_row = await cur.fetchone()
                    last_node_id = node_row["node_id"]
                    last_move_san = step["move_san"]

                    if step["is_user_move"]:
                        card_state, due_at = create_initial_card_state()
                        await cur.execute(
                            """
                            INSERT INTO user_srs_cards (user_id, node_id, card_state, due_at)
                            VALUES (%s, %s, %s::jsonb, %s)
                            ON CONFLICT (user_id, node_id) DO NOTHING
                            """,
                            (effective_user, last_node_id, json.dumps(card_state), due_at),
                        )
                        cards_created += cur.rowcount

    return {
        "repertoire_id": str(repertoire_id),
        "nodes_processed": len(parsed_steps),
        "cards_created": cards_created,
        "target_node_id": last_node_id,
        "target_move_san": last_move_san,
    }


@app.get("/api/repertoires/{repertoire_id}/export")
async def export_repertoire_pgn(
    repertoire_id: UUID,
    user_id: UUID = Query(DEFAULT_USER_ID),
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, user_id)
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id, title, side FROM repertoires WHERE id = %s AND user_id = %s",
                (repertoire_id, effective_user),
            )
            rep = await cur.fetchone()
            if rep is None:
                raise HTTPException(status_code=404, detail="Repertoire not found.")

            await cur.execute(
                """
                SELECT
                    id,
                    normalized_fen,
                    parent_normalized_fen,
                    move_uci,
                    move_san,
                    eco_code,
                    opening_name,
                    theory_comment,
                    nags
                FROM repertoire_nodes
                WHERE repertoire_id = %s
                """,
                (repertoire_id,),
            )
            nodes = await cur.fetchall()

    pgn = export_nodes_to_pgn(rep["title"], rep["side"], nodes)
    slug = re.sub(r"[^a-z0-9]+", "-", rep["title"].lower()).strip("-") or "repertoire"
    return {
        "repertoire_id": str(repertoire_id),
        "title": rep["title"],
        "filename": f"{slug}.pgn",
        "pgn": pgn,
    }


@app.get("/api/analytics")
async def get_fsrs_analytics(
    user_id: UUID = Query(DEFAULT_USER_ID),
    repertoire_id: UUID | None = Query(None),
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    if auth_user_id is None:
        return compute_fsrs_analytics([])
    effective_user = _effective_user_id(auth_user_id, user_id)
    now = datetime.now(timezone.utc)
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            if repertoire_id is not None:
                await cur.execute(
                    """
                    SELECT
                        c.node_id,
                        c.card_state,
                        c.due_at,
                        c.last_reviewed_at,
                        n.repertoire_id,
                        n.move_san,
                        n.opening_name,
                        n.eco_code,
                        r.title AS repertoire_title,
                        r.side
                    FROM user_srs_cards c
                    JOIN repertoire_nodes n ON n.id = c.node_id
                    JOIN repertoires r ON r.id = n.repertoire_id
                    WHERE c.user_id = %s AND r.id = %s
                    """,
                    (effective_user, repertoire_id),
                )
            else:
                await cur.execute(
                    """
                    SELECT
                        c.node_id,
                        c.card_state,
                        c.due_at,
                        c.last_reviewed_at,
                        n.repertoire_id,
                        n.move_san,
                        n.opening_name,
                        n.eco_code,
                        r.title AS repertoire_title,
                        r.side
                    FROM user_srs_cards c
                    JOIN repertoire_nodes n ON n.id = c.node_id
                    JOIN repertoires r ON r.id = n.repertoire_id
                    WHERE c.user_id = %s
                    """,
                    (effective_user,),
                )
            rows = await cur.fetchall()

    return compute_fsrs_analytics(rows, now=now)


@app.post("/api/drills/review")
async def review_drill(
    req: DrillReviewRequest,
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    effective_user = _effective_user_id(auth_user_id, req.user_id)
    reviewed_at = datetime.now(timezone.utc)
    async with get_conn() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    SELECT card_state
                    FROM user_srs_cards
                    WHERE user_id = %s AND node_id = %s
                    FOR UPDATE
                    """,
                    (effective_user, req.node_id),
                )
                row = await cur.fetchone()
                if row is None:
                    raise HTTPException(status_code=404, detail="Drill card not found.")

                raw_state = row["card_state"]
                card_state = (
                    json.loads(raw_state) if isinstance(raw_state, str) else raw_state
                )
                updated_state, next_due = review_fsrs_card(
                    card_state, req.rating, reviewed_at=reviewed_at
                )

                await cur.execute(
                    """
                    UPDATE user_srs_cards
                    SET card_state = %s::jsonb,
                        due_at = %s,
                        last_reviewed_at = %s
                    WHERE user_id = %s AND node_id = %s
                    """,
                    (
                        json.dumps(updated_state),
                        next_due,
                        reviewed_at,
                        effective_user,
                        req.node_id,
                    ),
                )

    return {
        "node_id": str(req.node_id),
        "due_at": next_due.isoformat(),
        "card_state": updated_state,
    }


@app.post("/api/repertoires/{repertoire_id}/reset-drills")
async def reset_repertoire_drills(
    repertoire_id: UUID,
    user_id: UUID = Query(default=DEFAULT_USER_ID),
    auth_user_id: UUID | None = Depends(resolve_user_id_from_header),
) -> dict:
    """Reset all drill cards for a repertoire back to fresh / due-now state."""
    effective_user = _effective_user_id(auth_user_id, user_id)
    card_state, due_at = create_initial_card_state()
    async with get_conn() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                await cur.execute(
                    """
                    SELECT id FROM repertoires
                    WHERE id = %s AND user_id = %s
                    """,
                    (repertoire_id, effective_user),
                )
                if await cur.fetchone() is None:
                    raise HTTPException(status_code=404, detail="Repertoire not found.")

                await cur.execute(
                    """
                    UPDATE user_srs_cards c
                    SET card_state = %s::jsonb,
                        due_at = %s,
                        last_reviewed_at = NULL
                    FROM repertoire_nodes n
                    WHERE c.node_id = n.id
                      AND n.repertoire_id = %s
                      AND c.user_id = %s
                    """,
                    (json.dumps(card_state), due_at, repertoire_id, effective_user),
                )
                reset_count = cur.rowcount or 0

    return {
        "repertoire_id": str(repertoire_id),
        "reset_count": reset_count,
    }
