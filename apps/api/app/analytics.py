from datetime import datetime, timezone
import json
from typing import Any


def _parse_card_state(raw: Any) -> dict[str, Any]:
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except (json.JSONDecodeError, TypeError):
            return {}
    if isinstance(raw, dict):
        return raw
    return {}


def compute_fsrs_analytics(
    rows: list[dict[str, Any]],
    now: datetime | None = None,
) -> dict[str, Any]:
    """Aggregate FSRS card_state metrics across user_srs_cards rows."""
    current = now or datetime.now(timezone.utc)
    today_start = current.replace(hour=0, minute=0, second=0, microsecond=0)

    total_cards = len(rows)
    due_now = 0
    reviewed_cards = 0
    unseen_cards = 0
    mastered_cards = 0
    relearning_cards = 0
    reviewed_today = 0
    stabilities: list[float] = []
    difficulties: list[float] = []

    rep_buckets: dict[str, dict[str, Any]] = {}
    weak_candidates: list[dict[str, Any]] = []

    for row in rows:
        state_dict = _parse_card_state(row.get("card_state"))
        fsrs_state = state_dict.get("state")
        stability = state_dict.get("stability")
        difficulty = state_dict.get("difficulty")
        last_review_raw = state_dict.get("last_review") or row.get("last_reviewed_at")

        due_at = row.get("due_at")
        is_due = bool(due_at is not None and due_at <= current)
        is_reviewed = last_review_raw is not None
        is_mastered = bool(fsrs_state == 2 and isinstance(stability, (int, float)) and stability >= 7.0)
        is_relearning = bool(
            is_reviewed and (fsrs_state == 3 or (isinstance(stability, (int, float)) and stability < 1.0))
        )

        if is_due:
            due_now += 1
        if is_reviewed:
            reviewed_cards += 1
        else:
            unseen_cards += 1
        if is_mastered:
            mastered_cards += 1
        if is_relearning:
            relearning_cards += 1

        last_reviewed_at = row.get("last_reviewed_at")
        if isinstance(last_reviewed_at, datetime) and last_reviewed_at >= today_start:
            reviewed_today += 1

        if is_reviewed and isinstance(stability, (int, float)):
            stabilities.append(float(stability))
        if is_reviewed and isinstance(difficulty, (int, float)):
            difficulties.append(float(difficulty))

        rep_id = str(row["repertoire_id"])
        bucket = rep_buckets.setdefault(
            rep_id,
            {
                "repertoire_id": rep_id,
                "title": row["repertoire_title"],
                "side": row["side"],
                "total_cards": 0,
                "due_now": 0,
                "reviewed_cards": 0,
                "mastered_cards": 0,
                "_stabilities": [],
            },
        )
        bucket["total_cards"] += 1
        if is_due:
            bucket["due_now"] += 1
        if is_reviewed:
            bucket["reviewed_cards"] += 1
            if isinstance(stability, (int, float)):
                bucket["_stabilities"].append(float(stability))
        if is_mastered:
            bucket["mastered_cards"] += 1

        if is_reviewed:
            weak_candidates.append(
                {
                    "node_id": str(row["node_id"]),
                    "repertoire_id": rep_id,
                    "repertoire_title": row["repertoire_title"],
                    "side": row["side"],
                    "move_san": row["move_san"],
                    "opening_name": row.get("opening_name"),
                    "eco_code": row.get("eco_code"),
                    "stability_days": round(float(stability), 2) if isinstance(stability, (int, float)) else 0.0,
                    "difficulty": round(float(difficulty), 2) if isinstance(difficulty, (int, float)) else 0.0,
                    "fsrs_state": fsrs_state,
                    "is_due": is_due,
                }
            )

    by_repertoire = []
    for b in rep_buckets.values():
        stab_list = b.pop("_stabilities")
        b["avg_stability_days"] = round(sum(stab_list) / len(stab_list), 2) if stab_list else 0.0
        by_repertoire.append(b)
    by_repertoire.sort(key=lambda r: (-r["due_now"], r["title"]))

    weak_candidates.sort(key=lambda c: (c["stability_days"], -c["difficulty"], c["move_san"]))

    return {
        "summary": {
            "total_cards": total_cards,
            "due_now": due_now,
            "reviewed_cards": reviewed_cards,
            "unseen_cards": unseen_cards,
            "mastered_cards": mastered_cards,
            "relearning_cards": relearning_cards,
            "reviewed_today": reviewed_today,
            "avg_stability_days": round(sum(stabilities) / len(stabilities), 2) if stabilities else 0.0,
            "avg_difficulty": round(sum(difficulties) / len(difficulties), 2) if difficulties else 0.0,
        },
        "by_repertoire": by_repertoire,
        "weakest_lines": weak_candidates[:10],
    }
