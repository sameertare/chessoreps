from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.analytics import compute_fsrs_analytics  # noqa: E402
from app.auth import (  # noqa: E402
    create_access_token,
    decode_access_token,
    hash_password,
    verify_password,
)
from app.cache import _encode_resp_command  # noqa: E402
from app.coaching import (  # noqa: E402
    active_llm_provider,
    generate_deterministic_coaching,
    generate_game_move_coaching,
    maybe_enhance_with_llm,
)
from app.embeddings import (  # noqa: E402
    EMBEDDING_DIM,
    compute_structure_embedding,
    compute_structure_embeddings_batch,
    format_pgvector,
    is_neural_encoder_available,
)
from app.external_games import (  # noqa: E402
    build_combined_pgn_tree,
    build_multi_game_pgn,
    parse_chesscom_archive,
    parse_lichess_ndjson,
    parse_since_date,
)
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
        english_reversed = compute_structure_embedding(
            "rnbqkbnr/pppp1ppp/8/4p3/2P5/8/PP1PPPPP/RNBQKBNR w KQkq -"
        )
        self.assertEqual(len(caro_a), EMBEDDING_DIM)
        self.assertEqual(EMBEDDING_DIM, 1024)
        norm = math.sqrt(sum(v * v for v in caro_a))
        self.assertAlmostEqual(norm, 1.0, places=4)

        batch = compute_structure_embeddings_batch(
            [
                "rnbqkbnr/pp2pppp/2p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq -",
                "rnbqkbnr/pp2pppp/2p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq -",
            ]
        )
        self.assertEqual(len(batch), 2)
        self.assertEqual(batch[0], batch[1])

        sim_same = sum(a * b for a, b in zip(caro_a, caro_b))
        self.assertGreater(sim_same, 0.7)
        if is_neural_encoder_available():
            sim_reversed = sum(a * b for a, b in zip(sicilian, english_reversed))
            self.assertGreater(sim_reversed, 0.5)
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

    def test_generate_game_move_coaching_compares_engine_and_maia(self) -> None:
        out = generate_game_move_coaching(
            fen_before="rnbqkbnr/pp2pppp/2p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq -",
            played_move_uci="e7e6",
            played_move_san="e6",
            best_move_uci="c8f5",
            best_move_san="Bf5",
            classification="mistake",
            win_loss=12.4,
            opening_name="Caro-Kann Defense",
            human_move_uci="e7e6",
            human_move_san="e6",
            human_probability=0.51,
            maia_elo=1500,
            stockfish_eval_cp=85,
            stockfish_pv_san=["Bf5", "Nf3", "e6"],
        )
        self.assertIn("mistake", out["summary"])
        self.assertIn("Bf5", out["summary"])
        self.assertIsNotNone(out["human_trap_analysis"])
        self.assertIn("51%", out["human_trap_analysis"])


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


class AuthCacheAndExternalGamesTests(unittest.TestCase):
    def test_password_hash_and_token_round_trip(self) -> None:
        pw_hash = hash_password("secret-pass")
        self.assertTrue(verify_password("secret-pass", pw_hash))
        self.assertFalse(verify_password("wrong-pass", pw_hash))

        uid = uuid4()
        tok = create_access_token(uid, "magnus")
        claims = decode_access_token(tok)
        self.assertEqual(claims["sub"], str(uid))
        self.assertEqual(claims["username"], "magnus")
        with self.assertRaises(ValueError):
            decode_access_token(tok + "tamper")

    def test_resp_encoder_and_external_game_parsers(self) -> None:
        encoded = _encode_resp_command("SET", "k", "val")
        self.assertTrue(encoded.startswith(b"*3\r\n$3\r\nSET\r\n"))

        ndjson = json.dumps(
            {
                "id": "abc123",
                "speed": "blitz",
                "createdAt": 1700000000000,
                "winner": "black",
                "opening": {"name": "Caro-Kann Defense"},
                "players": {
                    "white": {"user": {"name": "Alice"}, "rating": 1800},
                    "black": {"user": {"name": "Bob"}, "rating": 1820},
                },
                "pgn": "1. e4 c6 2. d4 d5 *",
            }
        )
        li_games = parse_lichess_ndjson(ndjson)
        self.assertEqual(len(li_games), 1)
        self.assertEqual(li_games[0]["result"], "0-1")
        self.assertEqual(li_games[0]["opening"], "Caro-Kann Defense")

        cc_archive = {
            "games": [
                {
                    "uuid": "g1",
                    "time_class": "rapid",
                    "end_time": 1700000100,
                    "eco": "https://www.chess.com/openings/Caro-Kann-Defense-Advance-Variation-3...Bf5",
                    "white": {"username": "w1", "rating": 1500, "result": "win"},
                    "black": {"username": "b1", "rating": 1490, "result": "checkmated"},
                    "pgn": "1. e4 c6 2. d4 d5 3. e5 Bf5 *",
                }
            ]
        }
        cc_games = parse_chesscom_archive(cc_archive)
        self.assertEqual(len(cc_games), 1)
        self.assertEqual(cc_games[0]["result"], "1-0")
        self.assertIn("Caro Kann Defense", cc_games[0]["opening"])

    def test_combined_pgn_tree_color_date_and_dedup(self) -> None:
        dt = parse_since_date("2026-01-01")
        self.assertIsNotNone(dt)
        self.assertEqual((dt.year, dt.month, dt.day), (2026, 1, 1))

        archive = {
            "games": [
                {
                    "uuid": "old",
                    "end_time": 1700000000,
                    "white": {"username": "hero", "rating": 1600, "result": "win"},
                    "black": {"username": "opp1", "rating": 1590, "result": "resigned"},
                    "pgn": "1. d4 d5 *",
                },
                {
                    "uuid": "new_black",
                    "end_time": dt.timestamp() + 5000,
                    "white": {"username": "opp2", "rating": 1600, "result": "win"},
                    "black": {"username": "hero", "rating": 1610, "result": "resigned"},
                    "pgn": "1. e4 c6 2. d4 d5 *",
                },
            ]
        }
        filtered_black = parse_chesscom_archive(
            archive, limit=10, side="black", username="Hero", since_ts=dt.timestamp()
        )
        self.assertEqual(len(filtered_black), 1)
        self.assertEqual(filtered_black[0]["id"], "new_black")

        combined_games = [
            {"platform": "lichess", "opening": "Caro-Kann", "pgn": "1. e4 c6 2. d4 d5 *"},
            {"platform": "chesscom", "opening": "Caro-Kann", "pgn": "1. e4 c6 2. c4 d5 *"},
        ]
        pgn_str, edges = build_combined_pgn_tree(combined_games, "black", "Combined (Black)", max_ply=6)
        self.assertIn("1. e4 { Played 2x } 1... c6 { Played 2x }", pgn_str)
        self.assertIn("( 2. d4 d5 )", pgn_str)
        e4_edge = next(e for e in edges if e.move_san == "e4")
        self.assertEqual(e4_edge.theory_comment, "Played 2x")
        self.assertFalse(e4_edge.is_user_move)
        c6_edge = next(e for e in edges if e.move_san == "c6")
        self.assertTrue(c6_edge.is_user_move)

    def test_time_control_filtering(self) -> None:
        ndjson = "\n".join(
            [
                json.dumps({"id": "b1", "speed": "bullet", "players": {}, "pgn": "1. e4 e5 *"}),
                json.dumps({"id": "z1", "speed": "blitz", "players": {}, "pgn": "1. d4 d5 *"}),
                json.dumps({"id": "r1", "speed": "rapid", "players": {}, "pgn": "1. c4 e5 *"}),
                json.dumps({"id": "c1", "speed": "classical", "players": {}, "pgn": "1. Nf3 d5 *"}),
            ]
        )
        li_filtered = parse_lichess_ndjson(ndjson, time_controls={"rapid", "classical"})
        self.assertEqual([g["id"] for g in li_filtered], ["r1", "c1"])

        cc_archive = {
            "games": [
                {"uuid": "u_bul", "time_class": "bullet", "time_control": "60", "pgn": "1. e4 *"},
                {"uuid": "u_bli", "time_class": "blitz", "time_control": "180+2", "pgn": "1. e4 *"},
                {"uuid": "u_rap", "time_class": "rapid", "time_control": "600", "pgn": "1. d4 *"},
                {"uuid": "u_cls", "time_class": "rapid", "time_control": "1800+10", "pgn": "1. c4 *"},
                {"uuid": "u_day", "time_class": "daily", "time_control": "1/259200", "pgn": "1. b3 *"},
            ]
        }
        cc_blitz_bullet = parse_chesscom_archive(cc_archive, limit=None, time_controls={"bullet", "blitz"})
        self.assertEqual([g["id"] for g in cc_blitz_bullet], ["u_bli", "u_bul"])

        cc_classical = parse_chesscom_archive(cc_archive, limit=None, time_controls={"classical"})
        self.assertEqual([g["id"] for g in cc_classical], ["u_cls"])

    def test_custom_fen_tree_path_and_export(self) -> None:
        custom_pgn = (
            '[Event "Custom Position Study"]\n'
            '[SetUp "1"]\n'
            '[FEN "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"]\n\n'
            "2. Nf3 d6 3. d4 cxd4 *\n"
        )
        _, edges = parse_pgn_to_edges(custom_pgn, "white")
        self.assertEqual(len(edges), 4)
        nodes = [
            {
                "id": f"n{i}",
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
            for i, e in enumerate(edges, start=1)
        ]

        tree = build_repertoire_tree(nodes, due_node_ids={"n1"})
        self.assertEqual([row["move_san"] for row in tree], ["Nf3", "d6", "d4", "cxd4"])
        self.assertEqual(tree[0]["ply"], 1)

        path = build_path_to_position(nodes, nodes[-1]["parent_normalized_fen"])
        self.assertEqual([step["move_san"] for step in path], ["Nf3", "d6", "d4"])

        exported = export_nodes_to_pgn("Custom Study", "white", nodes)
        self.assertIn('[SetUp "1"]', exported)
        self.assertIn("1. Nf3 d6 2. d4 cxd4", exported)

    def test_build_multi_game_pgn_combines_platforms_and_tags(self) -> None:
        games = [
            {
                "id": "li1",
                "platform": "lichess",
                "white": "Sam",
                "black": "OppA",
                "result": "1-0",
                "opening": "Caro-Kann",
                "pgn": '[Event "Rated Rapid game"]\n[White "Sam"]\n[Black "OppA"]\n[Result "1-0"]\n\n1. e4 c6 2. d4 d5 1-0',
            },
            {
                "id": "cc1",
                "platform": "chesscom",
                "white": "OppB",
                "black": "Sam",
                "result": "0-1",
                "opening": "French",
                "pgn": "1. e4 e6 2. d4 d5 0-1",
            },
        ]
        combined = build_multi_game_pgn(games)
        self.assertIn('[Event "Rated Rapid game"]', combined)
        self.assertIn('[Event "Chess.com Game 2"]', combined)
        self.assertIn('[Opening "French"]', combined)
        self.assertIn("1. e4 c6 2. d4 d5 1-0", combined)
        self.assertIn("1. e4 e6 2. d4 d5 0-1", combined)

    def test_round2_guards_null_moves_eco_truncation_variants_and_coaching(self) -> None:
        # Null moves skipped, sibling variation preserved, long ECO truncated cleanly to <= 8 chars
        _, edges = parse_pgn_to_edges('[ECO "B12-CaroKann"]\n1. e4 -- (1... e5 2. Nf3) *', "white")
        self.assertEqual([e.move_uci for e in edges], ["e2e4", "e7e5", "g1f3"])
        self.assertEqual(edges[0].eco_code, "B12-Caro")

        # Lichess variant & aborted games excluded; Chess.com rules != chess excluded
        ndjson = "\n".join([
            json.dumps({"id": "v1", "variant": "crazyhouse", "speed": "blitz", "status": "mate", "pgn": "1. e4 *"}),
            json.dumps({"id": "a1", "variant": "standard", "speed": "blitz", "status": "aborted", "pgn": "1. e4 *"}),
            json.dumps({"id": "s1", "variant": "standard", "speed": "blitz", "status": "resign", "winner": "white", "pgn": "1. e4 e5 1-0"}),
        ])
        self.assertEqual([g["id"] for g in parse_lichess_ndjson(ndjson)], ["s1"])

        cc_archive = {
            "games": [
                {"uuid": "ch1", "rules": "crazyhouse", "time_class": "blitz", "pgn": "1. e4 *"},
                {"uuid": "std1", "rules": "chess", "time_class": "blitz", "white": {"username": "A", "result": "resigned"}, "black": {"username": "B", "result": "win"}, "pgn": "1. d4 d5 0-1"},
            ]
        }
        self.assertEqual([g["id"] for g in parse_chesscom_archive(cc_archive, limit=None)], ["std1"])

        # Illegal optional best_move_uci / human_move_uci should not crash coaching
        res = generate_game_move_coaching(
            fen_before="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            played_move_uci="e2e4",
            played_move_san="e4",
            best_move_uci="0000",
            human_move_uci="a1h8",
        )
        self.assertIn("summary", res)


if __name__ == "__main__":
    unittest.main()
