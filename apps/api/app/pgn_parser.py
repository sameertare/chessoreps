from dataclasses import dataclass, field
from datetime import datetime, timezone
import io
from typing import Any

import chess
import chess.pgn
from fsrs import Card, Rating, Scheduler


@dataclass
class ParsedEdge:
    parent_normalized_fen: str
    normalized_fen: str
    move_uci: str
    move_san: str
    eco_code: str | None
    opening_name: str | None
    theory_comment: str | None
    nags: list[int] = field(default_factory=list)
    is_user_move: bool = True


def normalize_fen(board: chess.Board) -> str:
    """Return FEN with only piece placement, turn, castling rights, and legal ep square."""
    fields = board.fen(en_passant="legal").split(" ")
    return " ".join(fields[:4])


def parse_pgn_to_edges(pgn_text: str, side: str) -> tuple[str | None, list[ParsedEdge]]:
    """Recursively walk all variations in PGN text and merge transpositions by normalized FEN."""
    normalized_side = side.lower()
    if normalized_side not in ("white", "black"):
        raise ValueError("side must be 'white' or 'black'")

    stream = io.StringIO(pgn_text)
    edges_by_key: dict[tuple[str, str], ParsedEdge] = {}
    default_title: str | None = None

    def walk(
        node: chess.pgn.GameNode,
        board: chess.Board,
        eco_code: str | None,
        opening_name: str | None,
    ) -> None:
        for child in node.variations:
            move = child.move
            if move is None or move == chess.Move.null():
                continue

            parent_fen = normalize_fen(board)
            move_san = board.san(move)
            move_uci = move.uci()
            is_user_move = (
                (board.turn == chess.WHITE and normalized_side == "white")
                or (board.turn == chess.BLACK and normalized_side == "black")
            )

            board.push(move)
            child_fen = normalize_fen(board)

            raw_comments = getattr(child, "comments", None)
            if raw_comments:
                joined = "\n".join(c.strip() for c in raw_comments if c and c.strip())
                comment = joined or None
            else:
                single_comment = getattr(child, "comment", "")
                comment = single_comment.strip() if single_comment else None
            nags = sorted(int(nag) for nag in child.nags)
            key = (child_fen, move_uci)

            if key in edges_by_key:
                existing = edges_by_key[key]
                if comment and comment not in (existing.theory_comment or ""):
                    existing.theory_comment = (
                        f"{existing.theory_comment}\n{comment}".strip()
                        if existing.theory_comment
                        else comment
                    )
                if nags:
                    existing.nags = sorted(set(existing.nags) | set(nags))
            else:
                edges_by_key[key] = ParsedEdge(
                    parent_normalized_fen=parent_fen,
                    normalized_fen=child_fen,
                    move_uci=move_uci,
                    move_san=move_san,
                    eco_code=eco_code,
                    opening_name=opening_name,
                    theory_comment=comment,
                    nags=nags,
                    is_user_move=is_user_move,
                )

            walk(child, board, eco_code, opening_name)
            board.pop()

    while True:
        game = chess.pgn.read_game(stream)
        if game is None:
            break

        raw_eco = game.headers.get("ECO")
        eco_code = raw_eco.strip()[:8] if raw_eco and raw_eco.strip() != "?" else None
        opening_name = next(
            (
                v.strip()
                for k in ("Opening", "Variation", "Event")
                if (v := game.headers.get(k)) and v.strip() not in ("", "?")
            ),
            None,
        )
        if default_title is None and opening_name:
            default_title = opening_name

        board = game.board()
        walk(game, board, eco_code, opening_name if opening_name != "?" else None)

    return default_title, list(edges_by_key.values())


def parse_pgn_grouped(
    pgn_text: str,
    side: str,
) -> list[tuple[str, list[ParsedEdge]]]:
    """Parse PGN text into separate edge lists grouped by Opening header (or Variation/Event)."""
    normalized_side = side.lower()
    if normalized_side not in ("white", "black"):
        raise ValueError("side must be 'white' or 'black'")

    stream = io.StringIO(pgn_text)
    groups: dict[str, dict[tuple[str, str], ParsedEdge]] = {}

    def walk(
        node: chess.pgn.GameNode,
        board: chess.Board,
        eco_code: str | None,
        opening_name: str | None,
        edges_by_key: dict[tuple[str, str], ParsedEdge],
    ) -> None:
        for child in node.variations:
            move = child.move
            if move is None or move == chess.Move.null():
                continue

            parent_fen = normalize_fen(board)
            move_san = board.san(move)
            move_uci = move.uci()
            is_user_move = (
                (board.turn == chess.WHITE and normalized_side == "white")
                or (board.turn == chess.BLACK and normalized_side == "black")
            )

            board.push(move)
            child_fen = normalize_fen(board)

            raw_comments = getattr(child, "comments", None)
            if raw_comments:
                joined = "\n".join(c.strip() for c in raw_comments if c and c.strip())
                comment = joined or None
            else:
                single_comment = getattr(child, "comment", "")
                comment = single_comment.strip() if single_comment else None
            nags = sorted(int(nag) for nag in child.nags)
            key = (child_fen, move_uci)

            if key in edges_by_key:
                existing = edges_by_key[key]
                if comment and comment not in (existing.theory_comment or ""):
                    existing.theory_comment = (
                        f"{existing.theory_comment}\n{comment}".strip()
                        if existing.theory_comment
                        else comment
                    )
                if nags:
                    existing.nags = sorted(set(existing.nags) | set(nags))
            else:
                edges_by_key[key] = ParsedEdge(
                    parent_normalized_fen=parent_fen,
                    normalized_fen=child_fen,
                    move_uci=move_uci,
                    move_san=move_san,
                    eco_code=eco_code,
                    opening_name=opening_name,
                    theory_comment=comment,
                    nags=nags,
                    is_user_move=is_user_move,
                )

            walk(child, board, eco_code, opening_name, edges_by_key)
            board.pop()

    while True:
        game = chess.pgn.read_game(stream)
        if game is None:
            break

        raw_eco = game.headers.get("ECO")
        eco_code = raw_eco.strip()[:8] if raw_eco and raw_eco.strip() != "?" else None

        raw_name = next(
            (
                v.strip()
                for k in ("Opening", "Variation", "Event")
                if (v := game.headers.get(k)) and v.strip() not in ("", "?")
            ),
            None,
        )
        group_title = raw_name if raw_name else "Untitled Repertoire"

        edges_by_key = groups.setdefault(group_title, {})
        board = game.board()
        walk(
            game,
            board,
            eco_code,
            group_title if group_title != "Untitled Repertoire" else None,
            edges_by_key,
        )

    return [
        (group_title, list(edges_by_key.values()))
        for group_title, edges_by_key in groups.items()
        if edges_by_key
    ]


_scheduler = Scheduler()

RATING_MAP: dict[int, Rating] = {
    1: Rating.Again,
    2: Rating.Hard,
    3: Rating.Good,
    4: Rating.Easy,
}


def create_initial_card_state() -> tuple[dict[str, Any], datetime]:
    """Create a new FSRS Card and return (JSONB dict, due_at UTC datetime)."""
    card = Card()
    due_at = card.due if getattr(card, "due", None) is not None else datetime.now(timezone.utc)
    return card.to_dict(), due_at


def review_fsrs_card(
    card_state: dict[str, Any],
    rating_value: int,
    reviewed_at: datetime | None = None,
) -> tuple[dict[str, Any], datetime]:
    """Advance an FSRS Card state for rating 1..4 (Again, Hard, Good, Easy)."""
    if rating_value not in RATING_MAP:
        raise ValueError("rating must be 1 (Again), 2 (Hard), 3 (Good), or 4 (Easy)")

    card = Card.from_dict(card_state)
    review_time = reviewed_at or datetime.now(timezone.utc)
    updated_card, _review_log = _scheduler.review_card(
        card,
        RATING_MAP[rating_value],
        review_datetime=review_time,
    )
    return updated_card.to_dict(), updated_card.due


def export_nodes_to_pgn(
    title: str,
    side: str,
    nodes: list[dict[str, Any]],
) -> str:
    """Reconstruct a multi-variation PGN string from repertoire_nodes edges."""
    from app.repertoire_graph import START_NORMALIZED_FEN, resolve_root_fens

    roots = resolve_root_fens(nodes, START_NORMALIZED_FEN)
    children: dict[str, list[dict[str, Any]]] = {}
    first_eco: str | None = None

    for node in nodes:
        if first_eco is None and node.get("eco_code"):
            first_eco = str(node["eco_code"])
        parent = node.get("parent_normalized_fen")
        if parent:
            children.setdefault(parent, []).append(node)

    for bucket in children.values():
        bucket.sort(key=lambda n: (str(n.get("move_san") or ""), str(n.get("move_uci") or "")))

    visited_edges: set[str] = set()
    active_fens: set[str] = set()

    def build_branch(pgn_node: chess.pgn.GameNode, fen: str) -> None:
        if fen in active_fens:
            return
        active_fens.add(fen)
        for edge in children.get(fen, []):
            edge_id = str(edge.get("id") or f"{fen}:{edge['move_uci']}")
            if edge_id in visited_edges:
                continue
            visited_edges.add(edge_id)
            move = chess.Move.from_uci(edge["move_uci"])
            child_pgn = pgn_node.add_variation(move)
            comment = edge.get("theory_comment")
            if comment:
                if hasattr(child_pgn, "comments"):
                    child_pgn.comments = [str(comment)]
                else:
                    child_pgn.comment = str(comment)
            for nag in edge.get("nags") or []:
                child_pgn.nags.add(int(nag))
            build_branch(child_pgn, edge["normalized_fen"])
        active_fens.remove(fen)

    exported_games: list[str] = []
    for root_idx, start_fen in enumerate(roots):
        game = chess.pgn.Game()
        if start_fen != START_NORMALIZED_FEN:
            game.setup(chess.Board(f"{start_fen} 0 1"))
        game.headers["Event"] = title if len(roots) == 1 else f"{title} ({root_idx + 1})"
        game.headers["Opening"] = title
        if side == "white":
            game.headers["White"] = "Repertoire"
            game.headers["Black"] = "Opponent"
        else:
            game.headers["White"] = "Opponent"
            game.headers["Black"] = "Repertoire"
        if first_eco:
            game.headers["ECO"] = first_eco
        game.headers["Result"] = "*"
        build_branch(game, start_fen)
        if root_idx == 0 or game.variations:
            exporter = chess.pgn.StringExporter(headers=True, variations=True, comments=True)
            exported_games.append(game.accept(exporter))

    return "\n\n".join(exported_games)

