from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
from typing import Literal
from uuid import UUID

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app.db import close_pool, get_conn, open_pool
from app.pgn_parser import (
    create_initial_card_state,
    parse_pgn_grouped,
    parse_pgn_to_edges,
    review_fsrs_card,
)

DEFAULT_USER_ID = UUID(int=1)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await open_pool()
    try:
        yield
    finally:
        await close_pool()


app = FastAPI(title="ChessOpreps API", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class DrillReviewRequest(BaseModel):
    node_id: UUID
    rating: int = Field(ge=1, le=4, description="1=Again, 2=Hard, 3=Good, 4=Easy")
    user_id: UUID = DEFAULT_USER_ID


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/repertoires")
async def list_repertoires(user_id: UUID = Query(DEFAULT_USER_ID)) -> list[dict]:
    async with get_conn() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """
                SELECT
                    r.id::text AS id,
                    r.title,
                    r.side,
                    COUNT(DISTINCT n.id)::int AS total_nodes,
                    COUNT(DISTINCT CASE WHEN c.due_at <= NOW() THEN c.node_id END)::int AS due_count
                FROM repertoires r
                LEFT JOIN repertoire_nodes n ON n.repertoire_id = r.id
                LEFT JOIN user_srs_cards c
                    ON c.node_id = n.id AND c.user_id = r.user_id
                WHERE r.user_id = %s
                GROUP BY r.id, r.title, r.side, r.created_at
                ORDER BY r.created_at DESC, r.title ASC
                """,
                (user_id,),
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
                                is_user_move
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                            ON CONFLICT (repertoire_id, normalized_fen, move_uci)
                            DO UPDATE SET
                                theory_comment = COALESCE(EXCLUDED.theory_comment, repertoire_nodes.theory_comment)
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
) -> dict:
    async with get_conn() as conn:
        async with conn.cursor() as cur:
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
                  AND c.due_at <= NOW()
                ORDER BY c.due_at ASC, n.id ASC
                LIMIT %s
                """,
                (repertoire_id, user_id, limit),
            )
            rows = await cur.fetchall()

    cards = []
    for row in rows:
        item = dict(row)
        if isinstance(item.get("due_at"), datetime):
            item["due_at"] = item["due_at"].isoformat()
        cards.append(item)

    return {"repertoire_id": str(repertoire_id), "cards": cards}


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
