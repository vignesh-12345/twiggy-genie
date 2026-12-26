"""Stateful ordering decisions. Only the shared commerce tools mutate a cart or order."""

import math
import re

from pydantic import ValidationError

from commerce import SHOPS, RuleError, now, recipient, run
from planner import (
    DESSERT,
    PRICE,
    bundle,
    closest,
    exact,
    familiar,
    normalize,
    quantity,
    quotes,
    select,
)

YES = r"(?:yes(?: please)?|haan|ha|confirm|yes,? place (?:it|order))"
ALLERGIES = {
    "peanut": "peanuts?",
    "tree_nut": "tree[ _-]nuts?|cashews?|almonds?|walnuts?|pistachios?",
    "dairy": "dairy|milk",
    "egg": "eggs?",
    "soy": "soy",
    "gluten": "gluten",
    "shellfish": "shellfish|prawns?|shrimp|crab",
}


def constraints(t, old):
    f = old.copy()
    avoid = set(f.get("exclude_allergens", []))
    for allergy, words in ALLERGIES.items():
        if re.search(
            r"\b(?:no|without|allergic to|avoid|free of) [^.,]{0,25}\b(?:"
            + words
            + r")\b|\b(?:"
            + words
            + r")[ -]free\b",
            t,
        ):
            avoid.add(allergy)
    if re.search(r"\b(?:no|without|allergic to|avoid) (?:any )?nuts?\b|\bnuts?[ -]free\b", t):
        avoid.update(("peanut", "tree_nut"))
    f["exclude_allergens"] = sorted(avoid)
    if re.search(r"\bjain\b", t):
        f["diet"] = "jain"
    elif f.get("diet") != "jain" and (
        re.search(r"\bveg(etarian)?\b", re.sub("non[ -]?veg", "", t))
        or re.search(r"\b(?:no|without|avoid) non[ -]?veg", t)
    ):
        f["diet"] = "veg"
    if m := re.search(r"(\d+)\s*min", t):
        f["max_eta_minutes"] = min(int(m[1]), f.get("max_eta_minutes", math.inf))
    return f


def policy_for(text, previous):
    policy = {"constraints": constraints(text, previous.get("constraints", {}))}
    limit = min([previous.get("limit", math.inf), *(int(p) for p in re.findall(PRICE, text))])
    if math.isfinite(limit):
        policy["limit"] = limit
    return policy


class Turn:
    def __init__(self, u):
        self.u = u
        self.trace = []

    def call(self, name, args=None, scope=None):
        if scope is None:
            scope = self.u
        record = dict(name=name, args=args or {}, city=recipient(scope)["city"])
        self.trace.append(record)
        result = run(scope, name, args)
        if "restaurants" in result:
            record["summary"] = f"{len(result['restaurants'])} kitchens"
        elif "dishes" in result:
            record["summary"] = f"{len(result['dishes'])} eligible dishes"
        else:
            record["summary"] = result.get("status", f"₹{result['total']}")
        return result

    def reply(self, message, kind="answer"):
        return dict(kind=kind, message=message)

    def ask(self, message, **question):
        if question:
            self.u["question"] = dict(question, expires=now() + 300000)
        return self.reply(message, "clarify")

    def refuse(self, message):
        return self.reply(message, "refuse")

    def preview(self):
        c = self.call("preview_order")
        items = ", ".join(f"{d['quantity']} × {d['name']}" for d in c["items"])
        city = c["delivery_city"]
        if self.u.get("gift"):
            city = f"Gift to {c['destination']}, {city}"
        text = f"{items} from {c['restaurant']} · {city} · ₹{c['total']} · {c['eta_minutes']} min. "
        if c["above_budget"]:
            text += f"This exceeds your ₹{self.u['profile']['budget']:g} budget. "
        if c["requires_second_confirmation"]:
            text += "I’ll ask twice before placing it. "
        return self.reply(text + "Place this order? Say yes to confirm.", "preview")

    def confirm(self):
        u = self.u
        if u.get("offer"):
            return self.ask("Which option do you want? Choose its number before confirming.")
        if not u.get("pending"):
            return self.ask("Please preview your cart first. What would you like?")
        order = self.call("place_order", dict(confirmation_id=u["pending"]["confirmation_id"]))
        if order["status"] == "CONFIRM_AGAIN":
            cap = "₹2,000" if order["total"] > 2000 else "your default budget"
            return self.reply(
                f"₹{order['total']} is above {cap}. Say yes again to confirm this amount.", "again"
            )
        return self.reply(
            f"Order placed at {order['restaurant']} for ₹{order['total']}. I’ll post delivery updates here.",
            "placed",
        )

    def handle(self, text):
        u = self.u
        t = normalize(text)
        chosen = select(u, text.strip(), self.call, self.preview, self.ask)
        if chosen:
            return chosen
        if re.fullmatch(YES, t):
            return self.confirm()
        question = u.get("question") or {}
        if question.get("expires", 0) <= now():
            question = {}
        u.update(pending=None, offer=None, question=None)
        if t in ("no", "nope", "nahi", "stop", "cancel"):
            return self.reply("Checkout stopped. Your items are still in the cart.")
        if re.search(
            r"track|status|cancel.*order|where(?:'s| is) (?:my |the )?(?:food|order|delivery)|how long (?:until|till|will)|order kab",
            t,
        ):
            if not u["orders"]:
                return self.reply("No orders yet.")
            order = self.call(
                "cancel_order" if "cancel" in t else "track_order",
                dict(order_id=u["orders"][0]["order_id"]),
            )
            return self.reply(order["restaurant"] + " · " + order["status"].replace("_", " "))
        c = self.call("view_cart")
        items = c["items"]
        if re.fullmatch(
            r"(?:please )?(?:(?:start|create|open|set up|share) )?(?:(?:a|the|my) )?(?:group order|group cart|shared cart|invite friends)(?: please)?",
            t,
        ):
            if not items:
                return self.reply(
                    "Choose a dish first to pick the group’s restaurant. Then select Invite friends in your cart.",
                    "group",
                )
            if u.get("group") and u["group"]["expires"] > now():
                return self.reply(
                    "Your group is open. New invite replaces the current link. Only you can check out.",
                    "group",
                )
            return self.reply(
                "Select Invite friends to create a 30-minute link. Friends can add dishes from your restaurant. Only you can check out.",
                "group",
            )
        kind = question.get("kind")
        answer = exact(t)
        if kind == "replacement" and answer:
            t = f"swap {question['name']} for {t}"
        elif answer and any(answer in d["name"].lower() for d in items):
            if kind == "quantity":
                t = question["edit"] + " " + t
            elif kind == "remove":
                t = "remove " + t
            elif kind == "swap":
                t = f"swap {t} for {question['replacement']}"
        if re.search("clear|empty cart", t):
            for d in items:
                self.call("add_to_cart", dict(dish_id=d["id"], quantity=0))
            u["filters"] = {}
            return self.reply("Cart cleared.")
        if re.search("preview|checkout|place (my )?order|show (my )?cart", t):
            return self.preview() if items else self.ask("What should I add first?")
        named = exact(re.split(r"\b(?:for|with|to)\b", t)[0])
        matches = [d for d in items if not named or named in d["name"].lower()]
        target = matches[0] if len(matches) == 1 else None
        if re.search("remove|delete", t):
            if not target:
                return self.ask("Which dish should I remove?", kind="remove")
            left = self.call("add_to_cart", dict(dish_id=target["id"], quantity=0))
            return self.preview() if left["total"] else self.reply("Cart cleared.")
        if re.search(
            r"make (it|that) (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)|change quantity|^(\d+|one|two|three|four|five|six|seven|eight|nine|ten|teen)( please)?$|^(add another|double it)",
            t,
        ):
            n = quantity(t, None)
            if kind == "quantity_total" and not named:
                target = next((d for d in items if d["id"] == question["dish_id"]), None)
            if t.startswith("double it"):
                n = 2 * (target["quantity"] if target else 1)
            if t.startswith("add another"):
                n = 1 + (target["quantity"] if target else 0)
            if n is None or not 1 <= n <= 99:
                return self.ask("How many portions would you like, from 1 to 99?")
            if not items:
                return self.ask(
                    f"Which dish would you like {n} portions of?",
                    kind="newDish",
                    count=n,
                    policy=policy_for(t, u["filters"]),
                )
            if not target:
                return self.ask(
                    "Which cart item should I change?",
                    kind="quantity",
                    edit=t if t in ("double it", "add another") else f"make it {n}",
                    policy=policy_for(t, u["filters"]),
                )
            draft = dict(u, filters=policy_for(t, question.get("policy", u["filters"])))
            self.call("add_to_cart", dict(dish_id=target["id"], set=True, quantity=n), draft)
            u.update(draft)
            return self.preview()
        swap = bool(
            re.search("swap|replace|instead", t)
            or (items and re.search("less spicy|milder|kam spicy", t))
        )
        if swap and not target:
            return self.ask(
                "Which dish should I replace?",
                kind="swap",
                replacement=re.split(r"\b(?:for|with|to)\b", t)[-1],
            )
        usual = re.search("usual|reorder|same as last", t)
        past = next(
            (
                o["items"][-1]
                for o in u["orders"]
                if not o.get("cancelled") and o["delivery_city"] == u["profile"]["city"]
            ),
            None,
        )
        if usual and not past:
            return self.ask("No previous order yet. What do you like?")
        shop = next(
            (r for r in SHOPS.values() if re.search(re.escape(r["name"].lower()) + r"\b", t)), None
        )
        body = t.replace(shop["name"].lower(), "") if shop else t
        explicit = quantity(body, None)
        q = (
            target["quantity"]
            if swap
            else past["quantity"]
            if usual
            else explicit
            if explicit is not None
            else 1
            if re.search(r"\b(?:a|an|single)\b", body)
            else question.get("count", 1)
        )
        if not 1 <= q <= 99:
            return self.ask("How many portions would you like, from 1 to 99?")
        previous = question.get("policy", u["filters"])
        policy = policy_for(body, previous)
        limit = policy.get("limit", math.inf)
        f = policy["constraints"].copy()
        if math.isfinite(limit):
            f["max_price"] = (limit - c["total"] + (q * target["price"] if swap else 0)) // q
        alternatives = list(dict.fromkeys(filter(None, map(exact, re.split(r"\s+(?:or|ya)\s+", t)))))
        if len(alternatives) > 1:
            return self.ask(
                "Which would you prefer, " + " or ".join(alternatives) + "?",
                kind="choice",
                count=q,
                policy=policy,
            )
        if re.search(
            r"\b(?:pizza|burgers?|pasta|sushi|tacos?|ramen|shawarma|sandwich|momos?|ice cream)\b", t
        ):
            return self.refuse("I can’t find that dish in this catalogue. Try Explore menus.")
        if re.search(r"\bnon[ -]?veg(etarian)?\b", t) and not re.search(
            r"\b(no|without|avoid) non[ -]?veg", t
        ):
            if u["profile"]["diet"] != "nonveg" or f.get("diet"):
                return self.refuse(
                    "Your diet excludes non-vegetarian dishes. Would you like a vegetarian option?"
                )
            f["veg_type"] = "nonveg"
        if (
            re.search("lunch|breakfast|dinner|meal", t)
            or (swap and not re.search(DESSERT, target["name"], re.I))
        ) and not re.search("dessert|sweet|" + DESSERT, t):
            f["savoury"] = True
        if stars := re.search(r"\b([1-5](?:\.\d)?)\+?\s*(?:stars?|rated|rating)", t):
            f["min_rating"] = float(stars[1])
        if re.search("less spicy|milder|mild|not spicy|kam spicy", t):
            f["max_spice"] = target["spice_level"] - 1 if swap else 2
        elif re.search("spicy|hot", t):
            f["min_spice"] = 4
        phrase = re.split(r"\b(?:for|with|to)\b", t)[-1] if swap else body
        positive = re.sub(
            r"\b(?:no|without|avoid|allergic to) (?:eggs?|peanuts?|tree nuts?|dairy|soy|gluten|shellfish)\b|\begg[ -]free\b",
            "",
            phrase,
        )
        query = past["name"] if usual else exact(positive)
        if swap and phrase == t and re.search("less spicy|milder|kam spicy", t):
            query = None
        if (
            swap
            and not query
            and not re.search("less spicy|milder|kam spicy|something else|anything else", t)
        ):
            return self.ask(
                f"What should I replace {target['name']} with?",
                kind="replacement",
                name=target["name"].lower(),
            )
        if not shop and re.search(r"\bfrom [\w ]+\d+", t):
            return self.refuse("That restaurant isn’t listed here. Try another restaurant.")
        browse = re.search(
            r"\b(compare|show me|suggest|options|fastest|cheapest|top rated|dikhao|batao|do you have|do you offer|do you serve|what do you|can i see|just show|only show|don'?t add|do not add)\b",
            t,
        )
        if not swap and not usual:
            parts = [
                (name, quantity(s))
                for s in re.split(r"\s+(?:and|plus|aur|with)\s+|[,+]", positive)
                if (name := exact(s))
            ]
            if len(parts) > 1:
                if browse or len(parts) > 5 or any(not 1 <= n <= 99 for _, n in parts):
                    return self.ask("Which single dish should I look up first?")
                if bundle(u, self.call, parts, policy, f, shop):
                    return self.preview()
                return self.refuse(
                    "I couldn’t fit every dish into one eligible restaurant and budget. Nothing was added."
                )
        if not query and not items and not shop and not browse and (guess := closest(positive)):
            result = quotes(u, self.call, dict(f, query=guess), q, "closest", policy)
            if result:
                result["message"] = f"Did you mean {guess}? " + result["message"]
                return result
        if not (
            query
            or browse
            or shop
            or swap
            or re.search(
                "spicy|mild|lunch|dinner|breakfast|jain|food|recommend|surprise|cheap|kuch|vegetarian|under|light",
                t,
            )
        ):
            return self.ask(
                "What dish or cuisine are you in the mood for?", kind="choice", count=q, policy=policy
            )
        if query:
            f["query"] = query.lower()
        can_offer = not items and not shop and not usual
        if browse and not swap and not usual:
            reason = "fastest" if "fastest" in t else "cheapest" if "cheap" in t else "top"
            if result := quotes(u, self.call, f, q, reason, policy, shop):
                return result
            return self.refuse(
                "No matching options fit your current cart and restrictions. Nothing was added."
            )
        kitchens = [
            r
            for r in self.call("search_restaurants", f)["restaurants"]
            if (not shop or r["id"] == shop["id"])
            and (not usual or r["id"] == past["restaurant_id"])
            and (not items or (swap and len(items) == 1) or r["id"] == items[-1]["restaurant_id"])
        ]
        picks = [
            d
            for r in kitchens[:5]
            for d in self.call("get_menu", dict(f, restaurant_id=r["id"]))["dishes"]
            if (not swap or d["id"] != target["id"]) and (not usual or d["id"] == past["id"])
        ]
        if not picks:
            if (
                can_offer
                and query
                and re.search(
                    "biryani|dessert|paneer|chicken|dosa|salad|thali|paratha|brownie|idli", query
                )
            ):
                if result := quotes(u, self.call, f, q, "unavailable", policy):
                    return result
            return self.refuse(
                "No matching open kitchen fits your location, diet, allergens and request. Your cart hasn’t changed."
            )

        def score(d):
            light = 3 if "light" in t and re.search("salad|idli|sprouts|upma", d["name"], re.I) else 0
            return (
                d["rating"]
                + familiar(u, d)
                - d["eta_minutes"] / 100
                - d["price"] * (0.02 if "cheap" in t else 0.001)
                + light
            )

        best = max(picks, key=score)
        if (
            not swap
            and best["id"] in u["cart"]
            and not re.search(r"\b(?:another|more|extra|again|add)\b", t)
        ):
            return self.ask(
                f"{best['name']} is already in your cart. How many portions would you like in total?",
                kind="quantity_total",
                dish_id=best["id"],
                policy=policy,
            )
        draft = dict(u, filters=policy)
        args = dict(dish_id=best["id"], quantity=q)
        if swap:
            args["replace_id"] = target["id"]
        self.call("add_to_cart", args, draft)
        u.update(draft)
        return self.preview()


def respond(u, text):
    turn = Turn(u)
    try:
        result = turn.handle(text)
    except RuleError as exc:
        result = turn.refuse(str(exc))
    except ValidationError:
        result = turn.refuse("Please check the quantity and filters.")
    return dict(result, trace=turn.trace)
