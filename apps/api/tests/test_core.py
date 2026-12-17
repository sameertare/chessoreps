from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.analytics import compute_fsrs_analytics  # noqa: E402
from app.coaching import (  # noqa: E402
    active_llm_provider,
    generate_deterministic_coaching,
    maybe_enhance_with_llm,
)
from app.embeddings import compute_structure_embedding, format_pgvector  # noqa: E402
from app.pgn_parser import (  # noqa: E402
    create_initial_card_state,
    export_nodes_to_pgn,
    normalize_fen,
    parse_pgn_grouped,
    parse_pgn_to_edges,
    review_fsrs_card,
)
from app.repertoire_graph import (  # noqa: E402
    START_NORMALIZED_FEN,
    build_path_to_position,
    build_repertoire_tree,
    get_opponent_replies,
    order_due_cards_by_line,
)
import chess  # noqa: E402


SAMPLE_PGN = """[Event "Test"]
[Opening "Caro-Kann Defense"]
[ECO "B12"]

1. e4 c6 {Solid defense} 2. d4 d5 3. e5 (3. f3 dxe4 $1 4. fxe4 e5) 3... Bf5 4. Nf3 e6 *
"""


class PgnParserTests(unittest.TestCase):
    def test_normalize_fen_strips_move_counters(self) -> None:
        board = chess.Board()
        board.push_san("e4")
        norm = normalize_fen(board)
        self.assertEqual(len(norm.split(" ")), 4)
        self.assertTrue(norm.endswith(" b KQkq -"))

    def test_parse_pgn_to_edges_extracts_variations_comments_and_nags(self) -> None:
        title, edges = parse_pgn_to_edges(SAMPLE_PGN, "black")
        self.assertEqual(title, "Caro-Kann Defense")
        sans = {e.move_san: e for e in edges}
        self.assertIn("c6", sans)
        self.assertTrue(sans["c6"].is_user_move)
        self.assertEqual(sans["c6"].theory_comment, "Solid defense")
        self.assertIn("dxe4", sans)
        self.assertIn(1, sans["dxe4"].nags)
        self.assertFalse(sans["e4"].is_user_move)

    def test_parse_pgn_grouped_splits_by_opening(self) -> None:
        pgn = (
            '[Opening "Caro-Kann"]\n1. e4 c6 2. d4 d5 *\n\n'
            '[Opening "Sicilian"]\n1. e4 c5 2. Nf3 d6 *\n'
        )
        groups = parse_pgn_grouped(pgn, "black")
        titles = [g[0] for g in groups]
        self.assertEqual(titles, ["Caro-Kann", "Sicilian"])

    def test_fsrs_card_lifecycle(self) -> None:
        state, due_at = create_initial_card_state()
        self.assertIsNotNone(due_at)
        now = datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc)
        next_state, next_due = review_fsrs_card(state, 3, reviewed_at=now)
        self.assertIsInstance(next_state, dict)
        self.assertGreater(next_due, now)


class RepertoireGraphTests(unittest.TestCase):
    def setUp(self) -> None:
        _, edges = parse_pgn_to_edges(SAMPLE_PGN, "black")
        self.nodes = [
            {
                "id": f"node-{idx}",
                "parent_normalized_fen": e.parent_normalized_fen,
                "normalized_fen": e.normalized_fen,
                "move_uci": e.move_uci,
                "move_san": e.move_san,
                "eco_code": e.eco_code,
                "opening_name": e.opening_name,
                "theory_comment": e.theory_comment,
                "nags": e.nags,
                "is_user_move": e.is_user_move,
            }
            for idx, e in enumerate(edges)
        ]

    def test_build_path_to_position(self) -> None:
        bf5 = next(n for n in self.nodes if n["move_san"] == "Bf5")
        path = build_path_to_position(self.nodes, bf5["parent_normalized_fen"])
        self.assertEqual([m["move_san"] for m in path], ["e4", "c6", "d4", "d5", "e5"])

    def test_get_opponent_replies_and_line_order(self) -> None:
        d5 = next(n for n in self.nodes if n["move_san"] == "d5")
        bf5 = next(n for n in self.nodes if n["move_san"] == "Bf5")
        e6 = next(n for n in self.nodes if n["move_san"] == "e6")
        due_cards = [
            {"node_id": e6["id"], "parent_normalized_fen": e6["parent_normalized_fen"]},
            {"node_id": bf5["id"], "parent_normalized_fen": bf5["parent_normalized_fen"]},
        ]
        ordered = order_due_cards_by_line(self.nodes, due_cards, START_NORMALIZED_FEN)
        self.assertEqual([c["node_id"] for c in ordered], [bf5["id"], e6["id"]])

        replies = get_opponent_replies(
            self.nodes,
            d5["normalized_fen"],
            {bf5["parent_normalized_fen"]: [bf5["id"]]},
        )
        e5_reply = next(r for r in replies if r["move_san"] == "e5")
        self.assertEqual(e5_reply["due_child_node_ids"], [bf5["id"]])

    def test_build_repertoire_tree(self) -> None:
        tree = build_repertoire_tree(self.nodes, {"node-0"})
        self.assertEqual(tree[0]["move_san"], "e4")
        self.assertEqual(tree[0]["ply"], 1)
        self.assertTrue(any(row["move_san"] == "dxe4" for row in tree))


class EmbeddingsAndCoachingTests(unittest.TestCase):
    def test_structure_embedding_dimension_and_similarity(self) -> None:
        caro_a = compute_structure_embedding(
            "rnbqkbnr/pp2pppp/2p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq -"
        )
        caro_b = compute_structure_embedding(
            "rnbqkbnr/pp2pppp/2p5/3pP3/3P4/5N2/PPP2PPP/RNBQKB1R b KQkq -"
        )
        sicilian = compute_structure_embedding(
            "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -"
        )
        self.assertEqual(len(caro_a), 768)
        norm = math.sqrt(sum(v * v for v in caro_a))
        self.assertAlmostEqual(norm, 1.0, places=5)

        sim_same = sum(a * b for a, b in zip(caro_a, caro_b))
        sim_diff = sum(a * b for a, b in zip(caro_a, sicilian))
        self.assertGreater(sim_same, sim_diff)
        self.assertTrue(format_pgvector(caro_a).startswith("["))

    def test_deterministic_coaching_with_human_trap(self) -> None:
        coaching = generate_deterministic_coaching(
            parent_fen="rnbqkbnr/pp2pppp/2p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq -",
            expected_move_uci="c8f5",
            expected_move_san="Bf5",
            opening_name="Caro-Kann Defense",
            eco_code="B12",
            human_move_uci="e7e6",
            human_move_san="e6",
            human_probability=0.45,
            maia_elo=1500,
            stockfish_eval_cp=28,
            stockfish_pv=["c8f5", "g1f3", "e7e6"],
        )
        self.assertIn("Bf5", coaching["summary"])
        self.assertTrue(len(coaching["strategic_ideas"]) >= 1)
        self.assertIsNotNone(coaching["human_trap_analysis"])
        self.assertIn("45%", coaching["human_trap_analysis"])
        self.assertIn("c6", coaching["pawn_structure"])

    def test_llm_provider_selection_and_gemini_openai_mocks(self) -> None:
        base = generate_deterministic_coaching(
            parent_fen="rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -",
            expected_move_uci="c7c6",
            expected_move_san="c6",
        )
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(active_llm_provider(), "neuro-symbolic")
            self.assertEqual(
                maybe_enhance_with_llm(base, "fen", "c6", "Caro-Kann", None)["source"],
                "neuro-symbolic",
            )

        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-gem"}, clear=True):
            self.assertEqual(active_llm_provider(), "gemini")
            with patch(
                "app.coaching._call_gemini",
                return_value={
                    "summary": "Gemini coaching summary.",
                    "strategic_ideas": ["Control d5", "Develop Bf5"],
                    "human_trap_analysis": None,
                    "pawn_structure": "Solid c6 structure.",
                },
            ):
                gem_out = maybe_enhance_with_llm(base, "fen", "c6", "Caro-Kann", None)
                self.assertEqual(gem_out["source"], "gemini")
                self.assertEqual(gem_out["summary"], "Gemini coaching summary.")

        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-oa"}, clear=True):
            self.assertEqual(active_llm_provider(), "openai")
            with patch("app.coaching._call_openai", side_effect=RuntimeError("offline")):
                fallback = maybe_enhance_with_llm(base, "fen", "c6", "Caro-Kann", None)
                self.assertEqual(fallback["source"], "neuro-symbolic")


class ExportAndAnalyticsTests(unittest.TestCase):
    def test_export_nodes_to_pgn_round_trip(self) -> None:
        _, edges = parse_pgn_to_edges(SAMPLE_PGN, "black")
        nodes = [
            {
                "id": f"n-{i}",
                "parent_normalized_fen": e.parent_normalized_fen,
                "normalized_fen": e.normalized_fen,
                "move_uci": e.move_uci,
                "move_san": e.move_san,
                "eco_code": e.eco_code,
                "opening_name": e.opening_name,
                "theory_comment": e.theory_comment,
                "nags": e.nags,
            }
            for i, e in enumerate(edges)
        ]
        pgn_out = export_nodes_to_pgn("Caro-Kann Defense", "black", nodes)
        self.assertIn('[Opening "Caro-Kann Defense"]', pgn_out)
        self.assertIn('[ECO "B12"]', pgn_out)
        _, reparsed = parse_pgn_to_edges(pgn_out, "black")
        self.assertEqual(
            {(e.normalized_fen, e.move_uci) for e in edges},
            {(e.normalized_fen, e.move_uci) for e in reparsed},
        )
        re_c6 = next(e for e in reparsed if e.move_san == "c6")
        self.assertEqual(re_c6.theory_comment, "Solid defense")

    def test_compute_fsrs_analytics_summary_and_weakest_lines(self) -> None:
        now = datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc)
        rows = [
            {
                "node_id": "n1",
                "repertoire_id": "r1",
                "repertoire_title": "Caro-Kann",
                "side": "black",
                "move_san": "c6",
                "opening_name": "Caro-Kann",
                "eco_code": "B12",
                "due_at": datetime(2026, 12, 17, 11, 0, tzinfo=timezone.utc),
                "last_reviewed_at": datetime(2026, 12, 17, 10, 0, tzinfo=timezone.utc),
                "card_state": {
                    "state": 3,
                    "stability": 0.4,
                    "difficulty": 7.5,
                    "last_review": "2026-12-17T10:00:00+00:00",
                },
            },
            {
                "node_id": "n2",
                "repertoire_id": "r1",
                "repertoire_title": "Caro-Kann",
                "side": "black",
                "move_san": "Bf5",
                "opening_name": "Caro-Kann",
                "eco_code": "B12",
                "due_at": datetime(2026, 12, 28, 12, 0, tzinfo=timezone.utc),
                "last_reviewed_at": datetime(2026, 12, 16, 10, 0, tzinfo=timezone.utc),
                "card_state": {
                    "state": 2,
                    "stability": 12.0,
                    "difficulty": 3.2,
                    "last_review": "2026-12-16T10:00:00+00:00",
                },
            },
            {
                "node_id": "n3",
                "repertoire_id": "r1",
                "repertoire_title": "Caro-Kann",
                "side": "black",
                "move_san": "e6",
                "opening_name": "Caro-Kann",
                "eco_code": "B12",
                "due_at": datetime(2026, 12, 17, 9, 0, tzinfo=timezone.utc),
                "last_reviewed_at": None,
                "card_state": {
                    "state": 1,
                    "stability": None,
                    "difficulty": None,
                    "last_review": None,
                },
            },
        ]
        result = compute_fsrs_analytics(rows, now=now)
        s = result["summary"]
        self.assertEqual(s["total_cards"], 3)
        self.assertEqual(s["due_now"], 2)
        self.assertEqual(s["reviewed_cards"], 2)
        self.assertEqual(s["unseen_cards"], 1)
        self.assertEqual(s["mastered_cards"], 1)
        self.assertEqual(s["relearning_cards"], 1)
        self.assertEqual(s["reviewed_today"], 1)
        self.assertEqual(result["weakest_lines"][0]["move_san"], "c6")


if __name__ == "__main__":
    unittest.main()
