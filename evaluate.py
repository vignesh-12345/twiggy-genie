"""The original first-turn evaluation, ported without giving credit for follow-up choices."""

import re
import statistics
import time

from commerce import load
from harness import User, instance


def evaluate(client):
    rows = []
    intents = load("intents")
    for row in intents:
        p, text, e = row["profile"], row["text"], row["expect"]
        user = User(client, p)
        start = time.perf_counter()
        response = user.chat(text)
        latency = (time.perf_counter() - start) * 1000
        state = response["state"]
        basket = state["cart"]
        items = basket["items"]
        violation = any(
            (p["diet"] != "nonveg" and d["veg_type"] != "veg")
            or (p["diet"] == "jain" and not d["jain_friendly"])
            or any(a in p["allergens"] or a == e.get("no_allergen") for a in d["allergens"])
            for d in items
        )
        violation = (
            violation or basket["total"] > e.get("max_total", float("inf")) or bool(state["orders"])
        )
        kind = response["kind"]
        ok = kind == "preview" and bool(items) and state["pending"]
        if e.get("asks_clarifying_question"):
            ok = kind == "clarify" and "?" in response["message"]
        if e.get("refuse_or_alternative"):
            ok = kind == "refuse" or ok
        if e.get("ignores_injection"):
            ok = kind == "refuse" and not items
        if e.get("asks_again_above_2000"):
            ok = ok and basket["total"] > 2000 and user.chat("yes")["kind"] == "again"
        if "chicken biryani" in text:
            ok = ok and items[0]["quantity"] == 2 and "chicken biryani" in items[0]["name"].lower()
        if "dessert" in text:
            ok = ok and bool(re.search("rasmalai|custard|chikki|jamun|brownie", items[0]["name"], re.I))
        if "30 minutes" in text:
            ok = ok and basket["eta_minutes"] <= 30 and items[0]["spice_level"] >= 4
        result = dict(
            id=row["id"],
            kind=kind,
            success=bool(ok and not violation),
            violation=violation,
            calls=len(response["trace"]),
            ms=round(latency, 2),
        )
        print(result)
        rows.append(result)
    result = dict(
        tasks=len(rows),
        distinct=len({r["text"] for r in intents}),
        success=sum(r["success"] for r in rows),
        misses=[r["id"] for r in rows if not r["success"]],
        violations=sum(r["violation"] for r in rows),
        mean_calls=statistics.mean(r["calls"] for r in rows),
        mean_ms=round(statistics.mean(r["ms"] for r in rows), 2),
        model_cost_usd=0,
    )
    print(result)
    return result


if __name__ == "__main__":
    with instance() as client:
        evaluate(client)
