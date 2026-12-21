#!/usr/bin/env python3
"""Backfill Maia-2 1024-dim neural trunk embeddings for all unindexed repertoire_nodes."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))

import psycopg
from psycopg.rows import dict_row

from app.db import DATABASE_URL
from app.embeddings import compute_structure_embeddings_batch, format_pgvector


def backfill_all(chunk_size: int = 128) -> int:
    total_fens = 0
    with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT DISTINCT normalized_fen
                FROM repertoire_nodes
                WHERE structure_embedding IS NULL
                """
            )
            fens = [row["normalized_fen"] for row in cur.fetchall()]

        if not fens:
            print("All repertoire_nodes already have neural embeddings.")
            return 0

        print(f"Encoding {len(fens)} distinct positions with Maia-2 trunk...")
        for start in range(0, len(fens), chunk_size):
            batch = fens[start : start + chunk_size]
            vecs = compute_structure_embeddings_batch(batch)
            params = [(format_pgvector(v), fen) for fen, v in zip(batch, vecs)]
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.executemany(
                        """
                        UPDATE repertoire_nodes
                        SET structure_embedding = %s::vector
                        WHERE normalized_fen = %s AND structure_embedding IS NULL
                        """,
                        params,
                    )
            total_fens += len(batch)
            if total_fens % (chunk_size * 5) == 0 or total_fens == len(fens):
                print(f"  encoded {total_fens}/{len(fens)} distinct FENs")

    return total_fens


if __name__ == "__main__":
    backfill_all()
