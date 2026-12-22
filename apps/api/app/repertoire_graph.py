from collections import deque
from typing import Any

START_NORMALIZED_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -"


def _edge_sort_key(node: dict[str, Any]) -> tuple[str, str]:
    return (str(node.get("move_san") or ""), str(node.get("move_uci") or ""))


def build_children_map(nodes: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Group repertoire nodes by their parent_normalized_fen in deterministic order."""
    children: dict[str, list[dict[str, Any]]] = {}
    for node in nodes:
        parent = node.get("parent_normalized_fen")
        if not parent:
            continue
        children.setdefault(parent, []).append(node)
    for bucket in children.values():
        bucket.sort(key=_edge_sort_key)
    return children


def resolve_root_fens(
    nodes: list[dict[str, Any]],
    preferred_start_fen: str = START_NORMALIZED_FEN,
) -> list[str]:
    """Return ordered root FENs for a repertoire, handling custom-FEN PGN imports."""
    if not nodes:
        return [preferred_start_fen]
    parent_fens = [str(n["parent_normalized_fen"]) for n in nodes if n.get("parent_normalized_fen")]
    child_fens = {str(n["normalized_fen"]) for n in nodes}
    roots: list[str] = []
    if preferred_start_fen in parent_fens:
        roots.append(preferred_start_fen)
    for pf in parent_fens:
        if pf not in child_fens and pf not in roots:
            roots.append(pf)
    if not roots and parent_fens:
        roots.append(parent_fens[0])
    return roots or [preferred_start_fen]


def build_path_to_position(
    nodes: list[dict[str, Any]],
    target_parent_fen: str | None,
    start_fen: str = START_NORMALIZED_FEN,
) -> list[dict[str, Any]]:
    """Find the shortest move sequence from start_fen to target_parent_fen via BFS."""
    if not target_parent_fen:
        return []

    roots = resolve_root_fens(nodes, start_fen)
    if target_parent_fen in roots:
        return []

    children = build_children_map(nodes)
    visited: set[str] = set(roots)
    parent_edge: dict[str, tuple[str, dict[str, Any]]] = {}
    queue: deque[str] = deque(roots)

    while queue:
        fen = queue.popleft()
        if fen == target_parent_fen:
            break
        for edge in children.get(fen, []):
            next_fen = edge["normalized_fen"]
            if next_fen in visited:
                continue
            visited.add(next_fen)
            parent_edge[next_fen] = (fen, edge)
            if next_fen == target_parent_fen:
                queue.clear()
                break
            queue.append(next_fen)

    if target_parent_fen not in parent_edge:
        return []

    path: list[dict[str, Any]] = []
    cursor = target_parent_fen
    root_set = set(roots)
    while cursor not in root_set and cursor in parent_edge:
        prev_fen, edge = parent_edge[cursor]
        path.append(
            {
                "node_id": str(edge["id"]),
                "parent_normalized_fen": edge["parent_normalized_fen"],
                "normalized_fen": edge["normalized_fen"],
                "move_uci": edge["move_uci"],
                "move_san": edge["move_san"],
                "is_user_move": bool(edge["is_user_move"]),
                "theory_comment": edge.get("theory_comment"),
            }
        )
        cursor = prev_fen

    path.reverse()
    return path


def get_opponent_replies(
    nodes: list[dict[str, Any]],
    post_move_fen: str,
    due_by_parent_fen: dict[str, list[str]],
) -> list[dict[str, Any]]:
    """Return opponent book replies from post_move_fen and any due user child node IDs."""
    replies: list[dict[str, Any]] = []
    for edge in sorted(nodes, key=_edge_sort_key):
        if edge.get("parent_normalized_fen") != post_move_fen:
            continue
        if edge.get("is_user_move"):
            continue
        child_due_ids = due_by_parent_fen.get(edge["normalized_fen"], [])
        replies.append(
            {
                "node_id": str(edge["id"]),
                "move_uci": edge["move_uci"],
                "move_san": edge["move_san"],
                "normalized_fen": edge["normalized_fen"],
                "theory_comment": edge.get("theory_comment"),
                "due_child_node_ids": child_due_ids,
            }
        )
    return replies


def order_due_cards_by_line(
    nodes: list[dict[str, Any]],
    due_cards: list[dict[str, Any]],
    start_fen: str = START_NORMALIZED_FEN,
) -> list[dict[str, Any]]:
    """Order due cards along connected DFS repertoire lines from shallowest to deepest."""
    if len(due_cards) <= 1:
        return due_cards

    due_by_id = {str(card["node_id"]): card for card in due_cards}
    children = build_children_map(nodes)
    ordered: list[dict[str, Any]] = []
    seen_cards: set[str] = set()
    visited_fens: set[str] = set()

    def dfs(fen: str) -> None:
        if fen in visited_fens:
            return
        visited_fens.add(fen)
        for edge in children.get(fen, []):
            node_id = str(edge["id"])
            if node_id in due_by_id and node_id not in seen_cards:
                seen_cards.add(node_id)
                ordered.append(due_by_id[node_id])
            dfs(edge["normalized_fen"])

    for root_fen in resolve_root_fens(nodes, start_fen):
        dfs(root_fen)

    for card in due_cards:
        node_id = str(card["node_id"])
        if node_id not in seen_cards:
            seen_cards.add(node_id)
            ordered.append(card)

    return ordered


def build_repertoire_tree(
    nodes: list[dict[str, Any]],
    due_node_ids: set[str],
    start_fen: str = START_NORMALIZED_FEN,
) -> list[dict[str, Any]]:
    """Build a flat pre-order line list with ply/depth for UI tree exploration."""
    children = build_children_map(nodes)
    rows: list[dict[str, Any]] = []
    visited_edges: set[str] = set()
    active_fens: set[str] = set()

    def walk(fen: str, ply: int, line_sans: list[str]) -> None:
        if fen in active_fens:
            return
        active_fens.add(fen)
        for edge in children.get(fen, []):
            edge_id = str(edge["id"])
            if edge_id in visited_edges:
                continue
            visited_edges.add(edge_id)
            next_sans = [*line_sans, edge["move_san"]]
            rows.append(
                {
                    "node_id": edge_id,
                    "ply": ply,
                    "parent_normalized_fen": edge["parent_normalized_fen"],
                    "normalized_fen": edge["normalized_fen"],
                    "move_uci": edge["move_uci"],
                    "move_san": edge["move_san"],
                    "eco_code": edge.get("eco_code"),
                    "opening_name": edge.get("opening_name"),
                    "theory_comment": edge.get("theory_comment"),
                    "nags": edge.get("nags") or [],
                    "is_user_move": bool(edge["is_user_move"]),
                    "is_due": edge_id in due_node_ids,
                    "line_sans": next_sans,
                }
            )
            walk(edge["normalized_fen"], ply + 1, next_sans)
        active_fens.remove(fen)

    for root_fen in resolve_root_fens(nodes, start_fen):
        walk(root_fen, 1, [])
    return rows
