import atexit
import json
import math
from pathlib import Path
import select
import shutil
import subprocess
import threading

import chess

EMBEDDING_DIM = 1024
ENCODER_VERSION = "maia2-rapid-trunk-1024"

_API_ROOT = Path(__file__).resolve().parents[1]
_REPO_ROOT = Path(__file__).resolve().parents[3]
_ENCODER_SCRIPT = _API_ROOT / "maia_encoder.mjs"
_MAIA_MODEL_PATH = _REPO_ROOT / "apps" / "web" / "public" / "engines" / "maia2-rapid.fp16.onnx"
_LOCAL_NODE_BIN = _REPO_ROOT / ".tools" / "node" / "bin" / "node"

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


def _resolve_node_bin() -> str | None:
    if _LOCAL_NODE_BIN.exists():
        return str(_LOCAL_NODE_BIN)
    return shutil.which("node")


def is_neural_encoder_available() -> bool:
    return (
        _resolve_node_bin() is not None
        and _ENCODER_SCRIPT.exists()
        and _MAIA_MODEL_PATH.exists()
    )


class _MaiaEncoderClient:
    """Thread-safe persistent Node/ONNX subprocess extracting Maia-2 trunk embeddings."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None

    def _ensure_started(self) -> subprocess.Popen[str]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc

        node_bin = _resolve_node_bin()
        if not node_bin:
            raise RuntimeError("Node.js binary not found for Maia-2 neural encoder")

        proc = subprocess.Popen(
            [node_bin, str(_ENCODER_SCRIPT)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            cwd=str(_REPO_ROOT),
        )
        assert proc.stdout is not None
        try:
            ready_line = proc.stdout.readline()
            if not ready_line:
                raise RuntimeError("Maia-2 encoder failed to start")
            ready = json.loads(ready_line)
            if not isinstance(ready, dict) or not ready.get("ready"):
                raise RuntimeError(f"Unexpected Maia-2 encoder handshake: {ready}")
        except Exception:
            try:
                proc.kill()
                proc.wait(timeout=2)
            except Exception:
                pass
            raise

        self._proc = proc
        return proc

    def _readline_with_timeout(self, proc: subprocess.Popen[str], timeout: float = 30.0) -> str:
        assert proc.stdout is not None
        ready, _, _ = select.select([proc.stdout], [], [], timeout)
        if not ready:
            raise TimeoutError(f"Maia-2 encoder timed out after {timeout}s")
        return proc.stdout.readline()

    def encode_batch(self, fens: list[str], elo: int = 1500) -> list[list[float]]:
        if not fens:
            return []
        with self._lock:
            proc = self._ensure_started()
            assert proc.stdin is not None and proc.stdout is not None
            try:
                proc.stdin.write(json.dumps({"fens": fens, "elo": elo}) + "\n")
                proc.stdin.flush()
                resp_line = self._readline_with_timeout(proc)
                if not resp_line:
                    raise RuntimeError("Maia-2 encoder closed unexpectedly")
                resp = json.loads(resp_line)
            except Exception:
                self._close_unlocked()
                proc = self._ensure_started()
                assert proc.stdin is not None and proc.stdout is not None
                proc.stdin.write(json.dumps({"fens": fens, "elo": elo}) + "\n")
                proc.stdin.flush()
                resp_line = self._readline_with_timeout(proc)
                if not resp_line:
                    raise RuntimeError("Maia-2 encoder closed unexpectedly on retry")
                resp = json.loads(resp_line)

            if "error" in resp:
                raise RuntimeError(resp["error"])
            return resp["embeddings"]

    def _close_unlocked(self) -> None:
        if self._proc is not None:
            proc = self._proc
            self._proc = None
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=2)
                except Exception:
                    pass

    def close(self) -> None:
        with self._lock:
            self._close_unlocked()


_encoder_client = _MaiaEncoderClient()
atexit.register(_encoder_client.close)


def _to_full_fen(fen: str) -> str:
    parts = fen.strip().split()
    if len(parts) >= 6:
        return " ".join(parts[:6])
    return f"{' '.join(parts[:4])} 0 1"


def _fallback_embedding(fen: str) -> list[float]:
    """Deterministic 1024-dim fallback when Maia-2 ONNX runtime is unavailable."""
    board = chess.Board(_to_full_fen(fen))
    vec = [0.0] * EMBEDDING_DIM
    for square, piece in board.piece_map().items():
        plane_idx, weight = PIECE_WEIGHTS[(piece.color, piece.piece_type)]
        vec[plane_idx * 64 + square] = weight
    norm = math.sqrt(sum(v * v for v in vec))
    if norm > 0.0:
        vec = [v / norm for v in vec]
    return vec


def compute_structure_embeddings_batch(fens: list[str], elo: int = 1500) -> list[list[float]]:
    """Encode a batch of FENs into L2-normalized 1024-dim Maia-2 trunk embeddings."""
    if not fens:
        return []
    full_fens = [_to_full_fen(fen) for fen in fens]
    if is_neural_encoder_available():
        return _encoder_client.encode_batch(full_fens, elo=elo)
    return [_fallback_embedding(fen) for fen in full_fens]


def compute_structure_embedding(fen: str, elo: int = 1500) -> list[float]:
    """Encode a single FEN into an L2-normalized 1024-dim Maia-2 trunk embedding."""
    return compute_structure_embeddings_batch([fen], elo=elo)[0]


def format_pgvector(vec: list[float]) -> str:
    """Format a float list as a PostgreSQL pgvector literal string."""
    return "[" + ",".join(f"{v:.6f}" for v in vec) + "]"
