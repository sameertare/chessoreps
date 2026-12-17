from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
from pathlib import Path
import re
from typing import Literal
from uuid import UUID

import chess
from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app.analytics import compute_fsrs_analytics
from app.coaching import (
    COACHING_MODEL_VERSION,
    active_llm_provider,
    generate_deterministic_coaching,
    maybe_enhance_with_llm,
)
from app.db import close_pool, get_conn, open_pool
from app.embeddings import compute_structure_embedding, format_pgvector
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

DEFAULT_USER_ID = UUID(int=1)
MIGRATIONS_DIR = Path(__file__).resolve().parents[1] / "migrations"


async def _apply_migrations() -> None:
    if not MIGRATIONS_DIR.exists():
        return
    sql_files = sorted(MIGRATIONS_DIR.glob("*.sql"))
    async with get_conn() as conn:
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

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://localhost:3001"],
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
    force_refresh: bool = False


async def _ensure_missing_embeddings(
    conn,
    user_id: UUID,
    batch_limit: int = 500,
) -> None:
    """Backfill structure_embedding in bounded batches for nodes missing pgvector vectors."""
    async with conn.cursor() as cur:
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
            return
        params = [
            (format_pgvector(compute_structure_embedding(row["normalized_fen"])), row["id"])
            for row in missing
        ]
        await cur.executemany(
            """
            UPDATE repertoire_nodes
            SET structure_embedding = %s::vector
            WHERE id = %s
            """,
            params,
        )


async def _query_similar_positions(
    conn,
    node_id: UUID,
    user_id: UUID,
    target_fen: str,
    limit: int = 4,
) -> list[dict]:
    """Return structurally similar positions via pgvector cosine distance."""
    await _ensure_missing_embeddings(conn, user_id)
    target_vec = format_pgvector(compute_structure_embedding(target_fen))
    async with conn.cursor() as cur:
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
        return await cur.fetchall()


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/repertoires")
async def list_repertoires(user_id: UUID = Query(DEFAULT_USER_ID)) -> list[dict]:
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
                (now, user_id),
            )
            return await cur.fetchall()


@app.delete("/api/repertoires/{repertoire_id}")
async def delete_repertoire(
    repertoire_id: UUID,
    user_id: UUID = Query(DEFAULT_USER_ID),
) -> dict:
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """
                DELETE FROM repertoires
                WHERE id = %s AND user_id = %s
                RETURNING id
                """,
                (repertoire_id, user_id),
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
) -> dict:
    raw_pgn = ""
    if file is not None:
        raw_bytes = await file.read()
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
                    await cur.execute(
                        """
                        INSERT INTO repertoires (user_id, title, side)
                        VALUES (%s, %s, %s)
                        RETURNING id
                        """,
                        (user_id, group_title, side),
                    )
                    rep_row = await cur.fetchone()
                    repertoire_id = rep_row["id"]
                    group_cards = 0

                    for edge in edges:
                        embedding_literal = format_pgvector(
                            compute_structure_embedding(edge.normalized_fen)
                        )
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
                                (user_id, node_row["id"], json.dumps(card_state), due_at),
                            )
                            group_cards += cur.rowcount

                    total_nodes += len(edges)
                    total_cards += group_cards
                    created_repertoires.append(
                        {
                            "repertoire_id": str(repertoire_id),
                            "title": group_title,
                            "side": side,
                            "nodes_imported": len(edges),
                            "cards_created": group_cards,
                        }
                    )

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
) -> dict:
    now = datetime.now(timezone.utc)
    async with get_conn() as conn:
        async with conn.cursor() as cur:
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
                (repertoire_id, user_id, now, limit),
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
) -> dict:
    now = datetime.now(timezone.utc)
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id, title, side FROM repertoires WHERE id = %s AND user_id = %s",
                (repertoire_id, user_id),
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
                (now, user_id, repertoire_id),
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
) -> dict:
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
                    (node_id, user_id),
                )
                node = await cur.fetchone()
                if node is None:
                    raise HTTPException(status_code=404, detail="Repertoire node not found.")

            similar = await _query_similar_positions(
                conn, node_id, user_id, node["normalized_fen"], limit=limit
            )

    return {
        "node_id": str(node_id),
        "move_san": node["move_san"],
        "similar_positions": similar,
    }


@app.post("/api/coaching/explain")
async def explain_move_coaching(req: CoachingExplainRequest) -> dict:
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
                    (req.node_id, req.user_id),
                )
                node = await cur.fetchone()
                if node is None:
                    raise HTTPException(status_code=404, detail="Repertoire node not found.")

                provider = active_llm_provider()
                cache_key = (
                    f"{req.node_id}:{req.human_move_uci or 'none'}:"
                    f"{req.maia_elo or 1500}:{provider}:{COACHING_MODEL_VERSION}"
                )

                cached_coaching = None
                if not req.force_refresh:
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
                    coaching = maybe_enhance_with_llm(
                        base_coaching=base,
                        parent_fen=parent_fen,
                        expected_move_san=node["move_san"],
                        opening_name=node["opening_name"],
                        human_move_san=req.human_move_san,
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
                    was_cached = False
                else:
                    coaching = cached_coaching
                    was_cached = True

            similar = await _query_similar_positions(
                conn, req.node_id, req.user_id, node["normalized_fen"], limit=3
            )

    return {
        "node_id": str(req.node_id),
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


@app.post("/api/repertoires/index-embeddings")
async def index_repertoire_embeddings(
    req: IndexEmbeddingsRequest | None = None,
) -> dict:
    payload = req or IndexEmbeddingsRequest()
    indexed_total = 0
    async with get_conn() as conn:
        while True:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    if payload.repertoire_id is not None:
                        await cur.execute(
                            """
                            SELECT n.id, n.normalized_fen
                            FROM repertoire_nodes n
                            JOIN repertoires r ON r.id = n.repertoire_id
                            WHERE r.user_id = %s
                              AND n.repertoire_id = %s
                              AND n.structure_embedding IS NULL
                            LIMIT 1000
                            """,
                            (payload.user_id, payload.repertoire_id),
                        )
                    else:
                        await cur.execute(
                            """
                            SELECT n.id, n.normalized_fen
                            FROM repertoire_nodes n
                            JOIN repertoires r ON r.id = n.repertoire_id
                            WHERE r.user_id = %s
                              AND n.structure_embedding IS NULL
                            LIMIT 1000
                            """,
                            (payload.user_id,),
                        )
                    rows = await cur.fetchall()
                    if not rows:
                        break
                    params = [
                        (
                            format_pgvector(compute_structure_embedding(row["normalized_fen"])),
                            row["id"],
                        )
                        for row in rows
                    ]
                    await cur.executemany(
                        """
                        UPDATE repertoire_nodes
                        SET structure_embedding = %s::vector
                        WHERE id = %s
                        """,
                        params,
                    )
                    indexed_total += len(rows)

    return {"indexed_nodes": indexed_total, "remaining": 0}


@app.patch("/api/nodes/{node_id}")
async def update_node_note(node_id: UUID, req: NodeNoteUpdateRequest) -> dict:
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
                    (cleaned, node_id, req.user_id),
                )
                row = await cur.fetchone()
                if row is None:
                    raise HTTPException(status_code=404, detail="Repertoire node not found.")

                await cur.execute(
                    "DELETE FROM coaching_cache WHERE cache_key LIKE %s",
                    (f"{node_id}:%",),
                )

    return {"node_id": row["node_id"], "theory_comment": row["theory_comment"]}


@app.post("/api/repertoires/{repertoire_id}/nodes")
async def add_repertoire_node(
    repertoire_id: UUID,
    req: RepertoireNodeCreateRequest,
) -> dict:
    async with get_conn() as conn:
        async with conn.transaction():
            async with conn.cursor() as cur:
                await cur.execute(
                    "SELECT id, title, side FROM repertoires WHERE id = %s AND user_id = %s",
                    (repertoire_id, req.user_id),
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

                if move_obj is None:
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
                embedding_literal = format_pgvector(compute_structure_embedding(child_norm))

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
                        (req.user_id, node_row["node_id"], json.dumps(card_state), due_at),
                    )
                    card_created = cur.rowcount > 0

    return {**node_row, "card_created": card_created}


@app.get("/api/repertoires/{repertoire_id}/export")
async def export_repertoire_pgn(
    repertoire_id: UUID,
    user_id: UUID = Query(DEFAULT_USER_ID),
) -> dict:
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id, title, side FROM repertoires WHERE id = %s AND user_id = %s",
                (repertoire_id, user_id),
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
) -> dict:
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
                    (user_id, repertoire_id),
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
                    (user_id,),
                )
            rows = await cur.fetchall()

    return compute_fsrs_analytics(rows, now=now)


@app.post("/api/drills/review")
async def review_drill(req: DrillReviewRequest) -> dict:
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
                    (req.user_id, req.node_id),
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
                        req.user_id,
                        req.node_id,
                    ),
                )

    return {
        "node_id": str(req.node_id),
        "due_at": next_due.isoformat(),
        "card_state": updated_state,
    }
