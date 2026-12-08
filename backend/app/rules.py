"""Deterministic, testable business rules. No LLM involvement."""
import math
from datetime import datetime, timezone

CAT_BASE = {"trapped_person": 40, "fire": 40, "medical_emergency": 35, "flood": 30, "structural_damage": 25,
            "missing_person": 20, "shelter": 15, "drinking_water": 15, "food_shortage": 12, "other": 5}
CATEGORIES = tuple(CAT_BASE)

# resource_category, units per person per day (transparent assumptions, not a trained model)
NEEDS = {"drinking_water": [("water", 3.0)], "food_shortage": [("food", 2.0)],
         "medical_emergency": [("medicine", 0.2), ("firstaid", 0.2)],
         "shelter": [("shelter", 0.25), ("blanket", 1.0)], "flood": [("water", 3.0), ("food", 2.0)],
         "fire": [("firstaid", 0.2)], "structural_damage": [("shelter", 0.25)],
         "trapped_person": [], "missing_person": [], "other": []}
UNITS = {"water": "litre", "food": "meal", "medicine": "dose-pack", "firstaid": "kit", "shelter": "tent",
         "blanket": "piece"}
RESOURCE_CATEGORIES = tuple(UNITS) + ("clothing", "sanitation", "baby", "equipment")
VEHICLE_CATEGORIES = ("ambulance", "rescue", "truck", "van", "boat", "volunteer", "other")
SPEED_KMH = {"boat": 15, "truck": 35, "van": 40, "ambulance": 50, "rescue": 40, "volunteer": 35, "other": 30}
KW = {"medical": ("bleeding", "unconscious", "insulin", "pregnan", "oxygen", "injur"),
      "vulnerable": ("child", "elderly", "baby", "infant", "disabled", "wheelchair")}


def priority(s, at=None):
    at = at or datetime.now(timezone.utc)
    c = s.created_at if s.created_at.tzinfo else s.created_at.replace(tzinfo=timezone.utc)
    hrs = max(0.0, (at - c).total_seconds() / 3600)
    parts = {"life_threat": CAT_BASE.get(s.category, 5), "medical": 15 if s.medical else 0,
             "vulnerable": 10 if s.vulnerable else 0, "isolated": 10 if s.isolated else 0,
             "people": round(min(10, s.people / 2), 1), "waiting_time": round(min(10, hrs), 1),
             "alternative_support": -10 if s.alternative_support else 0}
    score = float(max(0, min(100, sum(parts.values()))))
    label = "CRITICAL" if score >= 70 else "HIGH" if score >= 50 else "MEDIUM" if score >= 30 else "LOW"
    return score, label, parts


def days_for(score):
    return 1 if score < 50 else 2 if score < 70 else 3


def demand(category, people, score):
    d = days_for(score)
    return [{"category": c, "unit": UNITS[c], "rate_per_person_day": r, "days": d,
             "demand": math.ceil(people * r * d)} for c, r in NEEDS.get(category, [])]


def fair_cap(available, other_open_requests, share=0.6):
    """No single request may take more than `share` of a stock while others are waiting."""
    return available if other_open_requests == 0 else max(1, math.ceil(available * share))
