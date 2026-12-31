from datetime import datetime, timezone
import io
import json
import re
from typing import Any, Literal
import urllib.error
import urllib.parse
import urllib.request

import chess
import chess.pgn

from app.pgn_parser import ParsedEdge, export_nodes_to_pgn, normalize_fen

USER_AGENT = "ChessOpreps/1.0 (local-chess-studio)"
TimeControl = Literal["bullet", "blitz", "rapid", "classical"]
VALID_TIME_CONTROLS: tuple[str, ...] = ("bullet", "blitz", "rapid", "classical")


def _http_get_text(url: str, accept: str = "application/json", timeout: float = 30.0) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": accept,
            "User-Agent": USER_AGENT,
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def parse_since_date(since_date: str | None) -> datetime | None:
    if not since_date or not since_date.strip():
        return None
    cleaned = since_date.strip()
    dt = datetime.strptime(cleaned, "%Y-%m-%d")
    return dt.replace(tzinfo=timezone.utc)


def normalize_time_controls(time_controls: list[str] | tuple[str, ...] | set[str] | None) -> set[str] | None:
    if not time_controls:
        return None
    cleaned = {str(tc).strip().lower() for tc in time_controls if str(tc).strip()}
    if not cleaned:
        return None
    invalid = cleaned - set(VALID_TIME_CONTROLS)
    if invalid:
        raise ValueError(f"Unsupported time control filter: {', '.join(sorted(invalid))}")
    return cleaned


def _chesscom_matches_time_controls(item: dict[str, Any], allowed: set[str]) -> bool:
    tc_class = str(item.get("time_class") or "").lower()
    if tc_class in allowed:
        return True
    if "classical" in allowed and tc_class == "rapid":
        raw_tc = str(item.get("time_control") or "").strip()
        if raw_tc and "/" not in raw_tc:
            base_part = raw_tc.split("+", 1)[0]
            if base_part.isdigit() and int(base_part) >= 1800:
                return True
    return False


def parse_lichess_ndjson(
    raw_ndjson: str,
    time_controls: set[str] | None = None,
) -> list[dict[str, Any]]:
    games: list[dict[str, Any]] = []
    for line in raw_ndjson.splitlines():
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError:
            continue
        variant = str(item.get("variant") or "standard").lower()
        if variant != "standard":
            continue
        status = str(item.get("status") or "").lower()
        if status in ("aborted", "nostart"):
            continue
        speed = str(item.get("speed") or "").lower()
        if time_controls is not None and speed not in time_controls:
            continue
        pgn = item.get("pgn")
        if not pgn:
            continue
        players = item.get("players") or {}
        w = players.get("white") or {}
        b = players.get("black") or {}
        w_name = (w.get("user") or {}).get("name") or ("Stockfish" if w.get("aiLevel") else "White")
        b_name = (b.get("user") or {}).get("name") or ("Stockfish" if b.get("aiLevel") else "Black")
        winner = item.get("winner")
        if winner == "white":
            result = "1-0"
        elif winner == "black":
            result = "0-1"
        elif status in ("draw", "stalemate", "insufficientmaterial", "50moverule", "threefoldrepetition", ""):
            result = "1/2-1/2"
        else:
            result = "*"
        created_ms = item.get("createdAt")
        played_at = (
            datetime.fromtimestamp(created_ms / 1000.0, tz=timezone.utc).isoformat()
            if isinstance(created_ms, (int, float))
            else None
        )
        games.append(
            {
                "id": str(item.get("id") or ""),
                "platform": "lichess",
                "white": w_name,
                "black": b_name,
                "white_elo": w.get("rating"),
                "black_elo": b.get("rating"),
                "result": result,
                "opening": (item.get("opening") or {}).get("name"),
                "time_class": item.get("speed") or "chess",
                "played_at": played_at,
                "pgn": pgn,
            }
        )
    return games


def _opening_from_chesscom_url(eco_url: str | None) -> str | None:
    if not eco_url:
        return None
    slug = eco_url.rstrip("/").split("/")[-1]
    if not slug:
        return None
    cleaned = re.sub(r"-\d+$", "", slug).replace("-", " ").strip()
    return cleaned or None


def parse_chesscom_archive(
    archive_json: dict[str, Any],
    limit: int | None = 10,
    side: Literal["white", "black"] | None = None,
    username: str | None = None,
    since_ts: float | None = None,
    time_controls: set[str] | None = None,
) -> list[dict[str, Any]]:
    raw_games = archive_json.get("games") or []
    games: list[dict[str, Any]] = []
    target_user = username.strip().lower() if username else None

    for item in reversed(raw_games):
        rules = str(item.get("rules") or "chess").lower()
        if rules != "chess":
            continue
        pgn = item.get("pgn")
        if not pgn:
            continue
        if time_controls is not None and not _chesscom_matches_time_controls(item, time_controls):
            continue
        end_time = item.get("end_time")
        if since_ts is not None and isinstance(end_time, (int, float)) and end_time < since_ts:
            continue

        w = item.get("white") or {}
        b = item.get("black") or {}
        w_user = w.get("username") or "White"
        b_user = b.get("username") or "Black"

        if side == "white" and target_user and w_user.lower() != target_user:
            continue
        if side == "black" and target_user and b_user.lower() != target_user:
            continue

        w_res = str(w.get("result") or "").lower()
        b_res = str(b.get("result") or "").lower()
        if w_res == "win":
            result = "1-0"
        elif b_res == "win":
            result = "0-1"
        elif w_res in ("agreed", "stalemate", "insufficient", "50move", "repetition", "timevsinsufficient", ""):
            result = "1/2-1/2"
        else:
            result = "*"

        played_at = (
            datetime.fromtimestamp(end_time, tz=timezone.utc).isoformat()
            if isinstance(end_time, (int, float))
            else None
        )
        games.append(
            {
                "id": str(item.get("uuid") or item.get("url") or len(games)),
                "platform": "chesscom",
                "white": w_user,
                "black": b_user,
                "white_elo": w.get("rating"),
                "black_elo": b.get("rating"),
                "result": result,
                "opening": _opening_from_chesscom_url(item.get("eco")),
                "time_class": item.get("time_class") or "chess",
                "played_at": played_at,
                "pgn": pgn,
            }
        )
        if limit is not None and len(games) >= limit:
            break
    return games


def _archive_matches_since(archive_url: str, since_dt: datetime | None) -> bool:
    if since_dt is None:
        return True
    parts = archive_url.rstrip("/").split("/")
    if len(parts) < 2:
        return True
    try:
        yr = int(parts[-2])
        mo = int(parts[-1])
        return (yr, mo) >= (since_dt.year, since_dt.month)
    except ValueError:
        return True


def fetch_external_games(
    platform: Literal["lichess", "chesscom"],
    username: str,
    limit: int | None = 10,
    side: Literal["white", "black"] | None = None,
    since_date: str | None = None,
    time_controls: list[str] | None = None,
) -> list[dict[str, Any]]:
    clean_user = username.strip()
    if not clean_user:
        raise ValueError("Username is required.")
    since_dt = parse_since_date(since_date)
    allowed_tc = normalize_time_controls(time_controls)
    encoded = urllib.parse.quote(clean_user, safe="")

    if platform == "lichess":
        params: dict[str, str] = {
            "pgnInJson": "true",
            "opening": "true",
        }
        if limit is not None:
            params["max"] = str(limit)
        if side in ("white", "black"):
            params["color"] = side
        if since_dt is not None:
            params["since"] = str(int(since_dt.timestamp() * 1000))
        if allowed_tc is not None:
            params["perfType"] = ",".join(sorted(allowed_tc))
        qs = urllib.parse.urlencode(params)
        url = f"https://lichess.org/api/games/user/{encoded}?{qs}"
        try:
            raw = _http_get_text(url, accept="application/x-ndjson", timeout=60.0)
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                raise ValueError(f"Lichess user '{clean_user}' not found.") from exc
            raise
        games = parse_lichess_ndjson(raw, time_controls=allowed_tc)
        return games[:limit] if limit is not None else games

    archives_url = f"https://api.chess.com/pub/player/{encoded.lower()}/games/archives"
    try:
        archives_data = json.loads(_http_get_text(archives_url))
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise ValueError(f"Chess.com user '{clean_user}' not found.") from exc
        raise
    archives = [
        u for u in (archives_data.get("archives") or []) if _archive_matches_since(u, since_dt)
    ]
    since_ts = since_dt.timestamp() if since_dt is not None else None
    collected: list[dict[str, Any]] = []

    for archive_url in reversed(archives):
        try:
            archive_json = json.loads(_http_get_text(archive_url))
        except urllib.error.HTTPError as exc:
            if exc.code in (404, 410):
                continue
            raise
        needed = None if limit is None else max(0, limit - len(collected))
        if needed == 0:
            break
        collected.extend(
            parse_chesscom_archive(
                archive_json,
                limit=needed,
                side=side,
                username=clean_user,
                since_ts=since_ts,
                time_controls=allowed_tc,
            )
        )
        if limit is not None and len(collected) >= limit:
            break
    return collected[:limit] if limit is not None else collected


def fetch_combined_games(
    platform: Literal["lichess", "chesscom", "both"],
    lichess_username: str | None = None,
    chesscom_username: str | None = None,
    limit: int | None = 100,
    side: Literal["white", "black"] | None = None,
    since_date: str | None = None,
    time_controls: list[str] | None = None,
) -> list[dict[str, Any]]:
    li_games: list[dict[str, Any]] = []
    cc_games: list[dict[str, Any]] = []

    if platform in ("lichess", "both"):
        if not lichess_username or not lichess_username.strip():
            raise ValueError("Lichess username is required.")
        li_games = fetch_external_games(
            "lichess",
            lichess_username,
            limit=limit,
            side=side,
            since_date=since_date,
            time_controls=time_controls,
        )
    if platform in ("chesscom", "both"):
        if not chesscom_username or not chesscom_username.strip():
            raise ValueError("Chess.com username is required.")
        cc_games = fetch_external_games(
            "chesscom",
            chesscom_username,
            limit=limit,
            side=side,
            since_date=since_date,
            time_controls=time_controls,
        )

    if platform != "both":
        return li_games or cc_games

    if limit is None:
        combined = [*li_games, *cc_games]
        combined.sort(key=lambda g: g.get("played_at") or "", reverse=True)
        return combined

    # Interleave both platforms so combined trees always represent both sources
    interleaved: list[dict[str, Any]] = []
    max_len = max(len(li_games), len(cc_games))
    for idx in range(max_len):
        if idx < len(li_games):
            interleaved.append(li_games[idx])
            if len(interleaved) >= limit:
                break
        if idx < len(cc_games):
            interleaved.append(cc_games[idx])
            if len(interleaved) >= limit:
                break
    return interleaved


def build_combined_pgn_tree(
    games: list[dict[str, Any]],
    side: Literal["white", "black"],
    title: str,
    max_ply: int = 24,
) -> tuple[str, list[ParsedEdge]]:
    """Merge multiple games into a deduplicated opening edge list + multi-variation PGN."""
    edges_by_key: dict[tuple[str, str], ParsedEdge] = {}
    freq_by_key: dict[tuple[str, str], int] = {}

    for g in games:
        pgn_text = g.get("pgn")
        if not pgn_text:
            continue
        parsed = chess.pgn.read_game(io.StringIO(pgn_text))
        if parsed is None:
            continue

        board = parsed.board()
        if board.fen().split(" ")[:4] != ["rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR", "w", "KQkq", "-"]:
            # Skip non-standard starting positions (e.g. Chess960 / custom FEN)
            continue

        eco_raw = parsed.headers.get("ECO")
        eco_code = eco_raw if eco_raw and eco_raw != "?" else None
        opening_name = g.get("opening") or parsed.headers.get("Opening")
        if opening_name == "?":
            opening_name = None

        for ply_idx, move in enumerate(parsed.mainline_moves()):
            if max_ply > 0 and ply_idx >= max_ply:
                break
            parent_fen = normalize_fen(board)
            move_san = board.san(move)
            move_uci = move.uci()
            is_user_move = (
                (board.turn == chess.WHITE and side == "white")
                or (board.turn == chess.BLACK and side == "black")
            )
            board.push(move)
            child_fen = normalize_fen(board)
            key = (child_fen, move_uci)
            freq_by_key[key] = freq_by_key.get(key, 0) + 1

            if key not in edges_by_key:
                edges_by_key[key] = ParsedEdge(
                    parent_normalized_fen=parent_fen,
                    normalized_fen=child_fen,
                    move_uci=move_uci,
                    move_san=move_san,
                    eco_code=eco_code,
                    opening_name=opening_name,
                    theory_comment=None,
                    nags=[],
                    is_user_move=is_user_move,
                )

    node_dicts: list[dict[str, Any]] = []
    edges: list[ParsedEdge] = []
    for idx, (key, edge) in enumerate(edges_by_key.items()):
        count = freq_by_key[key]
        note = f"Played {count}x" if count > 1 else None
        edge.theory_comment = note
        edges.append(edge)
        node_dicts.append(
            {
                "id": f"ext-{idx}",
                "parent_normalized_fen": edge.parent_normalized_fen,
                "normalized_fen": edge.normalized_fen,
                "move_uci": edge.move_uci,
                "move_san": edge.move_san,
                "eco_code": edge.eco_code,
                "opening_name": edge.opening_name,
                "theory_comment": note,
                "nags": [],
            }
        )

    pgn_str = export_nodes_to_pgn(title, side, node_dicts) if node_dicts else ""
    return pgn_str, edges


def build_multi_game_pgn(games: list[dict[str, Any]]) -> str:
    """Combine individual fetched games into a valid multi-game PGN for Game Analysis."""
    chunks: list[str] = []
    for idx, g in enumerate(games, start=1):
        raw = str(g.get("pgn") or "").lstrip("\ufeff").replace("\r\n", "\n").strip()
        if not raw:
            continue

        # Ensure each game starts with an [Event "..."] tag so PGN splitters never merge games
        has_event_tag = bool(re.search(r'^\[Event\s+"', raw, flags=re.MULTILINE))
        if not has_event_tag:
            platform_label = "Lichess" if g.get("platform") == "lichess" else "Chess.com"
            white = str(g.get("white") or "White").replace('"', "'")
            black = str(g.get("black") or "Black").replace('"', "'")
            result = str(g.get("result") or "*").replace('"', "'")
            opening = str(g.get("opening") or "").replace('"', "'")
            header_lines = [
                f'[Event "{platform_label} Game {idx}"]',
                f'[Site "{platform_label}"]',
                f'[White "{white}"]',
                f'[Black "{black}"]',
                f'[Result "{result}"]',
            ]
            if opening:
                header_lines.append(f'[Opening "{opening}"]')
            has_any_tags = raw.startswith("[")
            sep = "\n" if has_any_tags else "\n\n"
            raw = "\n".join(header_lines) + sep + raw

        chunks.append(raw)
    return "\n\n".join(chunks)

