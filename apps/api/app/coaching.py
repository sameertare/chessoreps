import json
import os
from typing import Any
import urllib.request

import chess

COACHING_MODEL_VERSION = "neuro-symbolic-v1"
CENTRAL_SQUARES = {chess.D4, chess.E4, chess.D5, chess.E5}
EXTENDED_CENTER = CENTRAL_SQUARES | {chess.C4, chess.C5, chess.F4, chess.F5}


def _to_full_fen(fen: str) -> str:
    parts = fen.strip().split()
    if len(parts) >= 6:
        return " ".join(parts[:6])
    return f"{' '.join(parts[:4])} 0 1"


def _format_cp(cp: int | None) -> str | None:
    if cp is None:
        return None
    pawns = cp / 100.0
    return f"{pawns:+.2f}"


def describe_pawn_structure(board: chess.Board) -> str:
    """Summarize central pawn tension and open/half-open files from the board."""
    white_pawns = board.pieces(chess.PAWN, chess.WHITE)
    black_pawns = board.pieces(chess.PAWN, chess.BLACK)

    open_files: list[str] = []
    half_open_white: list[str] = []
    half_open_black: list[str] = []

    for file_idx, file_name in enumerate("abcdefgh"):
        file_bb = chess.BB_FILES[file_idx]
        has_w = bool(white_pawns & file_bb)
        has_b = bool(black_pawns & file_bb)
        if not has_w and not has_b:
            open_files.append(file_name)
        elif not has_w and has_b:
            half_open_white.append(file_name)
        elif has_w and not has_b:
            half_open_black.append(file_name)

    notes: list[str] = []
    if open_files:
        notes.append(f"Open file(s): {', '.join(open_files)}")
    if half_open_white:
        notes.append(f"Half-open for White: {', '.join(half_open_white)}")
    if half_open_black:
        notes.append(f"Half-open for Black: {', '.join(half_open_black)}")

    if (chess.C6 in black_pawns and chess.D5 in black_pawns) or (
        chess.E6 in black_pawns and chess.D5 in black_pawns
    ):
        if chess.C6 in black_pawns and chess.D5 in black_pawns:
            notes.append("Caro-Kann / Slav c6–d5 light-square support structure")
        else:
            notes.append("French-style e6–d5 central chain")
    elif chess.C5 in black_pawns and chess.D4 in white_pawns:
        notes.append("Asymmetric c5 vs d4 center tension")
    elif chess.E4 in white_pawns and chess.E5 in black_pawns:
        notes.append("Symmetrical e4/e5 central pawn blockade")

    return "; ".join(notes) if notes else "Balanced pawn structure with central maneuvering space"


def _analyze_single_move(board: chess.Board, move_uci: str) -> dict[str, Any]:
    """Extract deterministic tactical & positional facts about a candidate move."""
    move = chess.Move.from_uci(move_uci)
    if not move or move not in board.legal_moves:
        raise ValueError(f"Illegal move UCI: {move_uci}")
    san = board.san(move)
    mover_color = board.turn
    piece = board.piece_at(move.from_square)
    if piece is None:
        raise ValueError(f"No piece on source square for {move_uci}")
    is_capture = board.is_capture(move)
    is_castling = board.is_castling(move)
    from_rank = chess.square_rank(move.from_square)
    back_rank = 0 if mover_color == chess.WHITE else 7

    board_after = board.copy()
    board_after.push(move)
    gives_check = board_after.is_check()

    attacked_targets: list[str] = []
    for sq in board_after.attacks(move.to_square):
        target = board_after.piece_at(sq)
        if target and target.color != mover_color and target.piece_type != chess.PAWN:
            attacked_targets.append(f"{chess.piece_symbol(target.piece_type).upper()} on {chess.square_name(sq)}")

    facts: list[str] = []
    if is_castling:
        facts.append(f"{san} safeguards the king and activates a rook toward the center.")
    if gives_check:
        facts.append(f"{san} lands with check, forcing an immediate response.")
    if is_capture:
        captured = board.piece_at(move.to_square)
        cap_name = chess.piece_name(captured.piece_type) if captured else "pawn"
        facts.append(f"{san} resolves tension by capturing the {cap_name} on {chess.square_name(move.to_square)}.")
    if piece and piece.piece_type == chess.PAWN and move.to_square in EXTENDED_CENTER:
        facts.append(f"{san} stakes a claim in the center on {chess.square_name(move.to_square)}.")
    elif piece and piece.piece_type in (chess.KNIGHT, chess.BISHOP) and from_rank == back_rank:
        facts.append(f"{san} develops a minor piece from the back rank toward active squares.")
    if attacked_targets:
        facts.append(f"{san} creates pressure against opponent's {', '.join(attacked_targets[:2])}.")

    if not facts:
        facts.append(f"{san} improves piece coordination and maintains flexibility.")

    return {
        "san": san,
        "uci": move_uci,
        "facts": facts,
        "is_capture": is_capture,
        "gives_check": gives_check,
        "is_castling": is_castling,
    }


def generate_deterministic_coaching(
    parent_fen: str,
    expected_move_uci: str,
    expected_move_san: str,
    opening_name: str | None = None,
    eco_code: str | None = None,
    theory_comment: str | None = None,
    human_move_uci: str | None = None,
    human_move_san: str | None = None,
    human_probability: float | None = None,
    maia_elo: int | None = None,
    stockfish_eval_cp: int | None = None,
    stockfish_pv: list[str] | None = None,
) -> dict[str, Any]:
    """Build structured chess coaching from python-chess features, theory notes, and engine signals."""
    board = chess.Board(_to_full_fen(parent_fen))
    expected_info = _analyze_single_move(board, expected_move_uci)
    pawn_structure = describe_pawn_structure(board)

    opening_label = " ".join(part for part in [eco_code, opening_name] if part) or "Opening Repertoire"
    eval_text = _format_cp(stockfish_eval_cp)

    summary_parts = [f"In this {opening_label} position, {expected_move_san} is your repertoire move."]
    if theory_comment:
        summary_parts.append(theory_comment.strip())
    else:
        summary_parts.append(expected_info["facts"][0])
    if eval_text is not None:
        summary_parts.append(f"Stockfish evaluates the position at {eval_text} (White perspective).")

    ideas = list(expected_info["facts"])
    if stockfish_pv:
        ideas.append(f"Key engine continuation: {' '.join(stockfish_pv[:5])}.")

    trap_analysis: str | None = None
    if human_move_uci and human_move_uci != expected_move_uci:
        try:
            human_info = _analyze_single_move(board, human_move_uci)
            label_san = human_move_san or human_info["san"]
            pct_str = f" (~{round(human_probability * 100)}%)" if human_probability is not None else ""
            elo_str = f" at {maia_elo} Elo" if maia_elo else ""
            trap_analysis = (
                f"Maia-2{elo_str} shows players commonly opt for {label_san}{pct_str}. "
                f"{human_info['facts'][0]} Your preparation favors {expected_move_san} instead: {expected_info['facts'][0]}"
            )
        except (ValueError, AssertionError, TypeError):
            trap_analysis = None

    return {
        "summary": " ".join(summary_parts),
        "strategic_ideas": ideas[:4],
        "human_trap_analysis": trap_analysis,
        "pawn_structure": pawn_structure,
        "source": "neuro-symbolic",
    }


def generate_game_move_coaching(
    fen_before: str,
    played_move_uci: str,
    played_move_san: str,
    best_move_uci: str | None = None,
    best_move_san: str | None = None,
    classification: str = "good",
    win_loss: float = 0.0,
    opening_name: str | None = None,
    human_move_uci: str | None = None,
    human_move_san: str | None = None,
    human_probability: float | None = None,
    maia_elo: int | None = None,
    stockfish_eval_cp: int | None = None,
    stockfish_pv_san: list[str] | None = None,
) -> dict[str, Any]:
    """Build structured coaching comparing a played game move against Stockfish & Maia-2."""
    board = chess.Board(_to_full_fen(fen_before))
    played_info = _analyze_single_move(board, played_move_uci)
    pawn_structure = describe_pawn_structure(board)
    eval_text = _format_cp(stockfish_eval_cp)

    best_info = None
    if best_move_uci and best_move_uci != played_move_uci:
        try:
            best_info = _analyze_single_move(board, best_move_uci)
        except (ValueError, AssertionError, TypeError):
            best_info = None

    best_label = best_move_san or (best_info["san"] if best_info else None)
    summary_parts = [f"{played_move_san} is rated '{classification}'"]
    if win_loss >= 2.0:
        summary_parts.append(f"(costing ~{win_loss:.1f}% win probability).")
    else:
        summary_parts.append("and maintains the evaluation.")

    if best_info and best_label:
        summary_parts.append(
            f"Stockfish prefers {best_label}: {best_info['facts'][0]}"
        )
    else:
        summary_parts.append(played_info["facts"][0])

    if eval_text is not None:
        summary_parts.append(f"Resulting eval: {eval_text} (White perspective).")

    ideas = [f"Played {played_move_san}: {played_info['facts'][0]}"]
    if best_info and best_label:
        ideas.append(f"Engine choice {best_label}: {best_info['facts'][0]}")
    if stockfish_pv_san:
        ideas.append(f"Best engine continuation: {' '.join(stockfish_pv_san[:6])}.")
    if opening_name:
        ideas.append(f"Opening context: {opening_name}.")

    trap_analysis: str | None = None
    if human_move_uci:
        try:
            human_info = _analyze_single_move(board, human_move_uci)
            h_san = human_move_san or human_info["san"]
            pct_str = f" (~{round(human_probability * 100)}%)" if human_probability is not None else ""
            elo_str = f" at {maia_elo} Elo" if maia_elo else ""
            if human_move_uci == played_move_uci and classification in ("inaccuracy", "mistake", "blunder"):
                trap_analysis = (
                    f"Natural human trap: Maia-2{elo_str} predicts {h_san}{pct_str} is the top human choice, "
                    f"making this an easy mistake to fall into."
                )
            elif human_move_uci != played_move_uci:
                trap_analysis = (
                    f"Maia-2{elo_str} expected {h_san}{pct_str} most often here. {human_info['facts'][0]}"
                )
        except (ValueError, AssertionError, TypeError):
            trap_analysis = None

    return {
        "summary": " ".join(summary_parts),
        "strategic_ideas": ideas[:4],
        "human_trap_analysis": trap_analysis,
        "pawn_structure": pawn_structure,
        "source": "neuro-symbolic",
    }


def active_llm_provider(preferred_override: str | None = None) -> str:
    """Return configured LLM provider ('gemini', 'openai', or 'neuro-symbolic')."""
    raw = preferred_override if preferred_override and preferred_override.strip() else os.getenv("CHESSOPREPS_COACH_PROVIDER", "auto")
    preferred = raw.strip().lower()
    has_gemini = bool(os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY"))
    has_openai = bool(os.getenv("OPENAI_API_KEY"))

    if preferred == "gemini":
        return "gemini" if has_gemini else "neuro-symbolic"
    if preferred == "openai":
        return "openai" if has_openai else "neuro-symbolic"
    if preferred in ("none", "off", "neuro-symbolic"):
        return "neuro-symbolic"
    if has_gemini:
        return "gemini"
    if has_openai:
        return "openai"
    return "neuro-symbolic"


def _build_llm_prompt(
    base_coaching: dict[str, Any],
    parent_fen: str,
    expected_move_san: str,
    opening_name: str | None,
    human_move_san: str | None,
) -> str:
    return (
        f"You are a concise chess opening coach. Position FEN: {parent_fen}. "
        f"Opening: {opening_name or 'Unknown'}. Repertoire move: {expected_move_san}. "
        f"Common human alternative: {human_move_san or 'none'}. "
        f"Baseline analysis: {json.dumps(base_coaching)}. "
        "Return strict JSON with keys: summary (string), strategic_ideas (array of 2-3 short strings), "
        "human_trap_analysis (string or null), pawn_structure (string)."
    )


def _merge_llm_json(
    parsed: Any,
    base_coaching: dict[str, Any],
    source: str,
) -> dict[str, Any] | None:
    if not isinstance(parsed, dict) or not isinstance(parsed.get("summary"), str):
        return None
    ideas = parsed.get("strategic_ideas")
    return {
        "summary": parsed["summary"].strip(),
        "strategic_ideas": ideas if isinstance(ideas, list) and ideas else base_coaching["strategic_ideas"],
        "human_trap_analysis": parsed.get("human_trap_analysis", base_coaching["human_trap_analysis"]),
        "pawn_structure": parsed.get("pawn_structure") or base_coaching["pawn_structure"],
        "source": source,
    }


def _call_gemini(prompt: str, api_key: str) -> dict[str, Any]:
    model = os.getenv("CHESSOPREPS_GEMINI_MODEL", "gemini-3.5-flash-lite")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = json.dumps(
        {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.3,
                "responseMimeType": "application/json",
            },
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        url,
        data=payload,
        headers={
            "x-goog-api-key": api_key,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    text = body["candidates"][0]["content"]["parts"][0]["text"]
    return json.loads(text)


def _call_openai(prompt: str, api_key: str) -> dict[str, Any]:
    model = os.getenv("CHESSOPREPS_COACH_MODEL", "gpt-4o-mini")
    payload = json.dumps(
        {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "response_format": {"type": "json_object"},
            "temperature": 0.3,
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        "https://api.openai.com/v1/chat/completions",
        data=payload,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    content = body["choices"][0]["message"]["content"]
    return json.loads(content)


def maybe_enhance_with_llm(
    base_coaching: dict[str, Any],
    parent_fen: str,
    expected_move_san: str,
    opening_name: str | None,
    human_move_san: str | None,
    provider_override: str | None = None,
) -> dict[str, Any]:
    """Optionally polish coaching text with Gemini or OpenAI when an API key is configured."""
    provider = active_llm_provider(provider_override)
    if provider == "neuro-symbolic":
        return base_coaching

    prompt = _build_llm_prompt(
        base_coaching, parent_fen, expected_move_san, opening_name, human_move_san
    )
    try:
        if provider == "gemini":
            api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or ""
            parsed = _call_gemini(prompt, api_key)
            return _merge_llm_json(parsed, base_coaching, "gemini") or base_coaching
        if provider == "openai":
            api_key = os.getenv("OPENAI_API_KEY") or ""
            parsed = _call_openai(prompt, api_key)
            return _merge_llm_json(parsed, base_coaching, "openai") or base_coaching
    except Exception:
        return base_coaching

    return base_coaching


def _build_guided_review_fallback(
    *,
    played_move_san: str,
    best_move_san: str | None,
    best_pv_san: list[str],
    classification: str,
    win_loss: float,
    cp_loss: float,
    opening_name: str | None,
    phase: str | None,
    user_thought: str,
) -> dict[str, Any]:
    thought = user_thought.strip()
    best_label = best_move_san or "the engine line"
    pv_text = " ".join(best_pv_san[:5]) if best_pv_san else best_label
    phase_label = (phase or "critical").capitalize()

    if thought:
        snippet = thought[:140] + ("..." if len(thought) > 140 else "")
        acknowledgement = (
            f'You noted: "{snippet}" — checking the intent behind {played_move_san} is the right habit.'
        )
    else:
        acknowledgement = (
            f"Reviewing {played_move_san} in the {phase_label.lower()} phase"
            + (f" ({opening_name})" if opening_name else "")
            + "."
        )

    what_went_wrong = (
        f"{played_move_san} was classified as a {classification} "
        f"(-{win_loss:.1f}% win chance, {round(cp_loss)} cp loss). "
        f"Stockfish prefers {best_label} (line: {pv_text})."
    )
    thinking_fix = (
        f"Before playing {played_move_san}, run a 3-step check: "
        "(1) opponent's checks/captures/threats, "
        "(2) your forcing candidate moves, "
        f"(3) compare your plan against {best_label}."
    )
    takeaway_drill = (
        f"Spar this position from before {played_move_san} against Maia-2 and find {best_label} without hints."
    )
    return {
        "source": "neuro-symbolic",
        "acknowledgement": acknowledgement,
        "what_went_wrong": what_went_wrong,
        "thinking_fix": thinking_fix,
        "takeaway_drill": takeaway_drill,
    }


def generate_guided_review_feedback(
    *,
    fen_before: str,
    played_move_san: str,
    best_move_san: str | None,
    best_pv_san: list[str],
    classification: str,
    win_loss: float,
    cp_loss: float,
    opening_name: str | None,
    phase: str | None,
    user_thought: str,
    provider_override: str | None = None,
    follow_up_question: str | None = None,
    chat_history: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    """Generate a thought-first coaching reply (or multi-turn follow-up answer) on a critical moment."""
    fallback = _build_guided_review_fallback(
        played_move_san=played_move_san,
        best_move_san=best_move_san,
        best_pv_san=best_pv_san,
        classification=classification,
        win_loss=win_loss,
        cp_loss=cp_loss,
        opening_name=opening_name,
        phase=phase,
        user_thought=user_thought,
    )

    fq = (follow_up_question or "").strip()
    if fq:
        best_label = best_move_san or "the engine move"
        pv_text = " ".join(best_pv_san[:6]) if best_pv_san else best_label
        fallback = {
            **fallback,
            "acknowledgement": f'Good question: "{fq[:140]}"',
            "what_went_wrong": (
                f"In this {phase or 'critical'} position, {best_label} outperforms {played_move_san} "
                f"by about {round(cp_loss)} cp (PV: {pv_text})."
            ),
            "thinking_fix": (
                f"Compare your idea directly against {best_label}: check forcing replies (checks, captures, threats) first."
            ),
        }

    provider = active_llm_provider(provider_override)
    if provider == "neuro-symbolic":
        return fallback

    best_label = best_move_san or "the engine move"
    pv_text = " ".join(best_pv_san[:6]) if best_pv_san else best_label
    history_text = ""
    if chat_history:
        lines = []
        for turn in chat_history[-6:]:
            role = turn.get("role", "user")
            text = (turn.get("text") or "").strip()[:300]
            if text:
                lines.append(f"{role.upper()}: {text}")
        if lines:
            history_text = "\nPrior conversation:\n" + "\n".join(lines) + "\n"

    follow_up_block = (
        f"\nPlayer's follow-up question: {fq}\nAnswer the follow-up directly and concretely.\n"
        if fq
        else ""
    )

    prompt = (
        "You are a concise, encouraging chess coach doing a thought-first game review.\n"
        f"Position FEN: {fen_before}\n"
        f"Phase: {phase or 'unknown'} | Opening: {opening_name or 'unknown'}\n"
        f"Move played: {played_move_san} ({classification}, -{win_loss:.1f}% win, {round(cp_loss)} cp loss)\n"
        f"Stockfish best move: {best_label} | PV: {pv_text}\n"
        f"Player's stated thinking: {user_thought.strip() or '(Player did not type a thought yet.)'}\n"
        f"{history_text}{follow_up_block}\n"
        "Respond ONLY with valid JSON containing these 4 string keys:\n"
        '{"acknowledgement": "1 sentence addressing the player\'s thinking or question directly", '
        '"what_went_wrong": "1-2 concrete sentences comparing ideas vs best move", '
        '"thinking_fix": "1 actionable mental habit / checklist step", '
        '"takeaway_drill": "1 short drill suggestion"}'
    )
    try:
        if provider == "gemini":
            api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or ""
            parsed = _call_gemini(prompt, api_key)
        elif provider == "openai":
            api_key = os.getenv("OPENAI_API_KEY") or ""
            parsed = _call_openai(prompt, api_key)
        else:
            return fallback

        if not isinstance(parsed, dict):
            return fallback
        return {
            "source": provider,
            "acknowledgement": str(parsed.get("acknowledgement") or fallback["acknowledgement"]),
            "what_went_wrong": str(parsed.get("what_went_wrong") or fallback["what_went_wrong"]),
            "thinking_fix": str(parsed.get("thinking_fix") or fallback["thinking_fix"]),
            "takeaway_drill": str(parsed.get("takeaway_drill") or fallback["takeaway_drill"]),
        }
    except Exception:
        return fallback
