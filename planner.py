"""Language normalization, candidate retrieval, quotes and single-kitchen planning."""

import math
import re

from commerce import CITIES, DISHES, now, recipient

NAMES = {d["name"].split(" (")[0].lower() for d in DISHES.values()}
TERMS = sorted(
    NAMES
    | set(
        "chicken biryani|paneer|chicken|dosa|prawn|egg|mutton|salad|biryani|rice|noodles|idli|dal|thali|fish|chaat|brownie|paratha|chinese|seafood|dessert|north indian|south indian|healthy|street food".split(
            "|"
        )
    ),
    key=lambda x: (-len(x), x),
)
COUNTS = {
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
    "ek": 1,
    "teen": 3,
}
COUNT = r"\b(" + "|".join(COUNTS) + r"|\d+)\b(?!\s*(?:min|rupee|rs|baje))"
PRICE = r"(?:\b(?:under|below|within|budget(?: of)?|max|up to|less than)\s*[:=]?\s*(?:₹|rs\.?)?|₹|\brs\.?)\s*(\d+)(?!\d|\s*min)"
DESSERT = r"chikki|jamun|rasmalai|custard|brownie"
NORMAL = [
    (r"(\d),(\d{3})", r"\1\2"),
    (r"\b(?:biryanis|biriyani|briyani)\b", "biryani"),
    (r"\b(dosa|idli|thali|brownie|paratha|dessert|roll|salad)s\b", r"\1"),
    (r"\b(?:a couple of|a pair of)\b", "two"),
    (r"one more of the same", "add another"),
    (r"not more than|no more than|less than|at most|up to|a maximum of", "under"),
    (r"half an hour", "30 minutes"),
    (r"teekha|tikha|teekhi|mirchi", "spicy"),
    (r"meetha|mithai", "dessert"),
    (r"groundnuts?|moongph?ali", "peanut"),
    (r"bina (?:peanuts?)|peanut nahi", "without peanut"),
    (r"bina doodh|doodh nahi|without milk|no milk", "without dairy"),
    (r"(\d+)\s*(?:rupaye|rupees|rs)?\s*(?:ke andar|se kam|tak)\b", r"under \1"),
    (r"(\d+)\s*(?:rupees|rs|inr)\b", r"₹\1"),
    (r"\b(?:inr|rs\.)\s*", "₹"),
    (r"shakahari|pure veg", "vegetarian"),
    (r"^(?:ise |isko )?do (?:kar do|kardo|karo|karna)$", "make it two"),
    (r"kar do|kardo|de do|bata do|chahiye|mujhe|please do", ""),
    (r"(?:do|2) (?:logon|logo|log) ke liye", "for two"),
    (r"^(?:haan|han) (?:ji|karna|order)$", "haan"),
    (r"sasta", "cheap"),
    (r"\b(?:milk|lactose)[ -]*(?:allergy|intolerant|free)\b", "without dairy"),
    (r"\b(?:allergy to|can't have|cannot have|exclude|don't include|hold the)\b", "without"),
    (r"\b(peanuts?|eggs?|soy|shellfish|dairy|tree nuts?|gluten|nuts?) allergy\b", r"without \1"),
    (r"\b(?:without|no|allergic to|avoid) (?:any )?milk\b", "without dairy"),
]


def normalize(text):
    t = text.lower().strip().replace("’", "'").rstrip(".!?")
    for pattern, replacement in NORMAL:
        t = re.sub(pattern, replacement, t)
    return " ".join(t.split())


def quantity(t, default=1):
    t = re.sub(PRICE, "", t)
    t = re.sub(r"\d(?:\.\d)?\+?\s*(?:stars?|rated|rating)|\d+\s*(?:ke andar|minutes?|mins?)", "", t)
    # Hindi "do" needs a food or serving context. English questions never imply two.
    for match in re.finditer(r"\bdo\s+([a-z]+)", t):
        noun = match[1]
        if noun in {"plate", "plates", "portion", "portions", "meal", "meals"} or any(
            term.split()[0] == noun for term in TERMS
        ):
            t = t[: match.start()] + "two " + t[match.start(1) :]
            break
    m = re.search(COUNT, t)
    if not m:
        return default
    return int(m[1]) if m[1].isdigit() else COUNTS[m[1]]


def exact(text):
    padded = " " + re.sub("[^a-z]+", " ", text.lower()).strip() + " "
    return next((term for term in TERMS if f" {term} " in padded), None)


def grams(t):
    t = " " + t + " "
    return {t[i : i + 3] for i in range(len(t) - 2)}


INDEX = {term: grams(term) for term in TERMS}


def closest(text):
    clean = re.sub(
        r"\b(order|please|a|the|some|me|i|want|get|for|two|one|under|rupees|rs|send|add|give|to|cart)\b",
        " ",
        text,
    )
    tokens = grams(re.sub("[^a-z]+", " ", clean).strip())
    best, match = 0.61, None
    for term, g in INDEX.items():
        score = 2 * len(tokens & g) / (len(tokens) + len(g))
        if score > best:
            best, match = score, term
    return match


def familiar(u, d):
    bonus = 0
    recent = [o for o in u["orders"] if not o.get("cancelled")][:6]
    for n, o in enumerate(recent, 1):
        if any(i["id"] == d["id"] for i in o["items"]):
            bonus += 0.35 / n
        elif any(i["restaurant_id"] == d["restaurant_id"] for i in o["items"]):
            bonus += 0.12 / n
    return bonus


def quotes(u, call, filters, count, reason, policy, shop=None):
    city = recipient(u)["city"]
    choices = []

    def collect(scope, query, slots, kind):
        kitchens = call("search_restaurants", query, scope)["restaurants"]
        if shop:
            kitchens = [r for r in kitchens if r["id"] == shop["id"]]
        if u["cart"]:
            rid = DISHES[next(iter(u["cart"]))]["restaurant_id"]
            kitchens = [r for r in kitchens if r["id"] == rid]
        if reason in ("fastest", "cheapest"):
            kitchens.sort(key=lambda k: k["eta_minutes" if reason == "fastest" else "min_price"])
        options = []
        for r in kitchens[: 2 if kind == "gift" else 6]:
            menu = call("get_menu", dict(query, restaurant_id=r["id"]), scope)
            options.extend(
                dict(
                    d,
                    restaurant=r["name"],
                    city=r["city"],
                    quantity=count,
                    type=kind,
                    total=d["price"] * count,
                )
                for d in menu["dishes"]
            )

        def rank(d):
            if reason == "fastest":
                return d["eta_minutes"]
            if reason == "cheapest":
                return d["price"]
            return d["eta_minutes"] / 100 + d["price"] / 700 - d["rating"]

        seen = set()
        for d in sorted(options, key=rank):
            key = d["name"].split(" (")[0]
            if key not in seen:
                seen.add(key)
                choices.append(d)
            if len(seen) >= slots:
                break

    if reason == "unavailable":
        query = filters["query"]
        ingredient = re.search(r"\b(chicken|paneer|mutton|egg|veg)\b", query)
        if ingredient or "dessert" in query:
            collect(
                u, dict(filters, query=ingredient[0] if ingredient else "Street Food"), 2, "alternative"
            )
        if not filters.get("max_eta_minutes"):
            for other in sorted(CITIES, key=lambda k: math.dist(CITIES[k], CITIES[city])):
                if len(choices) >= 4:
                    break
                if other != city:
                    collect(dict(u, gift=dict(city=other, address="City centre")), filters, 1, "gift")
        intro = f"No eligible {query} in {city}. Local substitutes are different dishes. Gifts require a recipient in the listed city."
    else:
        collect(u, filters, 3, "local")
        intro = f"Here are your {reason} matches."
    if not choices:
        return None
    u["offer"] = dict(choices=choices, policy=policy, cart=u["cart"].copy(), expires=now() + 300000)
    intro += (
        " Choose a local option by number."
        if any(d["type"] != "gift" for d in choices)
        else " Enter a recipient address to continue."
    )
    if any(d["total"] > 2000 for d in choices):
        intro += " Totals above ₹2,000 require two confirmations."
    labels = []
    for n, d in enumerate(choices, 1):
        where = (
            f"send to {d['city']}"
            if d["type"] == "gift"
            else f"{d['restaurant']} · {d['eta_minutes']} min"
        )
        labels.append(f"{n}. {d['quantity']} × {d['name']} · ₹{d['total']} · {where}")
    return dict(kind="choices", message="\n".join([intro, *labels]), choices=choices)


def select(u, text, call, preview, ask):
    choice = re.fullmatch(r"(?:(?:choose|pick|option|select|take)\s+)?([1-4])", text, re.I)
    gift = re.fullmatch(r"send (\d+) to ([a-z]+) at (.+)", text, re.I)
    offer = u.get("offer")
    if not gift and (not choice or (not offer and text.isdigit())):
        return None
    index = int((gift or choice)[1])
    if (
        not offer
        or offer["expires"] <= now()
        or u["cart"] != offer.get("cart", {})
        or not 1 <= index <= len(offer["choices"])
    ):
        return ask("That quote is unavailable. What should I search for again?")
    d = offer["choices"][index - 1]
    if d["type"] == "gift" and (
        not gift or gift[2].lower() != d["city"].lower() or not 3 <= len(gift[3].strip()) <= 180
    ):
        return ask(
            f"Where in {d['city']} should this gift go? Type “send {index} to {d['city']} at <recipient address>”."
        )
    if gift and d["type"] != "gift":
        return ask("Which gift option would you like?")
    draft = dict(
        u, filters=offer["policy"], gift=dict(city=d["city"], address=gift[3].strip()) if gift else None
    )
    call("add_to_cart", {k: d[k] for k in ("restaurant_id", "quantity")} | {"dish_id": d["id"]}, draft)
    u.update(draft)
    return preview()


def bundle(u, call, parts, policy, filters, restaurant):
    shared = {k: v for k, v in filters.items() if k != "max_price"}
    fixed = next(iter(u["cart"]), None)
    shops = call("search_restaurants", dict(shared, query=parts[0][0]))["restaurants"]
    subtotal = call("view_cart")["total"]
    plans = []
    for r in shops:
        if (restaurant and r["id"] != restaurant["id"]) or (
            fixed and DISHES[fixed]["restaurant_id"] != r["id"]
        ):
            continue
        menu = call("get_menu", dict(shared, restaurant_id=r["id"]))["dishes"]
        lines = []
        for name, count in parts:
            candidates = [d for d in menu if name in d["name"].lower()]
            if not candidates:
                break
            lines.append((min(candidates, key=lambda d: (d["price"], -d["rating"])), count))
        if len(lines) != len(parts):
            continue
        total = sum(d["price"] * n for d, n in lines)
        if total + subtotal <= policy.get("limit", math.inf):
            score = total + 2 * max(d["eta_minutes"] for d, _ in lines) - 20 * r["rating"]
            plans.append((score, lines))
    if not plans:
        return False
    draft = dict(u, filters=policy, cart=u["cart"].copy())
    for d, n in min(plans, key=lambda x: x[0])[1]:
        call("add_to_cart", dict(dish_id=d["id"], quantity=n), draft)
    u.update(draft)
    return True
