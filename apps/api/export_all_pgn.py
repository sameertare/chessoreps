#!/usr/bin/env python3
"""Export all repertoires from PostgreSQL into version-controlled PGN files."""

import argparse
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))

import psycopg
from psycopg.rows import dict_row

from app.db import DATABASE_URL
from app.pgn_parser import export_nodes_to_pgn


def _slugify(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-") or "repertoire"


def export_all_repertoires(out_dir: Path) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []

    with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, title, side
                FROM repertoires
                ORDER BY side ASC, title ASC, created_at ASC
                """
            )
            repertoires = cur.fetchall()

            for rep in repertoires:
                cur.execute(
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
                    (rep["id"],),
                )
                nodes = cur.fetchall()
                pgn_text = export_nodes_to_pgn(rep["title"], rep["side"], nodes)

                side_dir = out_dir / rep["side"]
                side_dir.mkdir(parents=True, exist_ok=True)
                short_id = str(rep["id"]).split("-")[0]
                dest = side_dir / f"{_slugify(rep['title'])}-{short_id}.pgn"
                dest.write_text(pgn_text.rstrip() + "\n", encoding="utf-8")
                written.append(dest)

    return written


def main() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description="Export all ChessOpreps repertoires to PGN.")
    parser.add_argument(
        "--out",
        type=Path,
        default=repo_root / "repertoires",
        help="Destination directory for exported .pgn files",
    )
    args = parser.parse_args()
    files = export_all_repertoires(args.out)
    print(f"Exported {len(files)} repertoire PGN files to {args.out}")


if __name__ == "__main__":
    main()
