import math

import chess

PIECE_WEIGHTS: dict[tuple[chess.Color, chess.PieceType], tuple[int, float]] = {
    (chess.WHITE, chess.PAWN): (0, 2.5),
    (chess.WHITE, chess.KNIGHT): (1, 1.0),
    (chess.WHITE, chess.BISHOP): (2, 1.0),
    (chess.WHITE, chess.ROOK): (3, 1.0),
    (chess.WHITE, chess.QUEEN): (4, 1.0),
    (chess.WHITE, chess.KING): (5, 0.6),
    (chess.BLACK, chess.PAWN): (6, 2.5),
    (chess.BLACK, chess.KNIGHT): (7, 1.0),
    (chess.BLACK, chess.BISHOP): (8, 1.0),
    (chess.BLACK, chess.ROOK): (9, 1.0),
    (chess.BLACK, chess.QUEEN): (10, 1.0),
    (chess.BLACK, chess.KING): (11, 0.6),
}

EMBEDDING_DIM = 768


def _to_full_fen(fen: str) -> str:
    parts = fen.strip().split()
    if len(parts) >= 6:
        return " ".join(parts[:6])
    return f"{' '.join(parts[:4])} 0 1"


def compute_structure_embedding(fen: str) -> list[float]:
    """Compute an L2-normalized 768-dim pawn-weighted piece-plane embedding for pgvector."""
    board = chess.Board(_to_full_fen(fen))
    vec = [0.0] * EMBEDDING_DIM

    for square, piece in board.piece_map().items():
        plane_idx, weight = PIECE_WEIGHTS[(piece.color, piece.piece_type)]
        vec[plane_idx * 64 + square] = weight

    norm = math.sqrt(sum(v * v for v in vec))
    if norm > 0.0:
        vec = [v / norm for v in vec]
    return vec


def format_pgvector(vec: list[float]) -> str:
    """Format a float list as a PostgreSQL pgvector literal string."""
    return "[" + ",".join(f"{v:.6f}" for v in vec) + "]"
