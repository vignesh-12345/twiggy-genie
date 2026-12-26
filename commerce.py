"""One typed tool registry shared by MCP, REST and the conversational planner."""

import json
import math
import time
import uuid
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

DATA = Path(__file__).parent / "twiggy_genie_v1"


def load(name):
    return json.loads((DATA / f"{name}.json").read_text(encoding="utf8"))


CITIES = {
    "Bengaluru": (12.9716, 77.5946),
    "Delhi": (28.6139, 77.209),
    "Mumbai": (19.076, 72.8777),
    "Pune": (18.52, 73.857),
    "Hyderabad": (17.385, 78.487),
    "Chennai": (13.083, 80.27),
}
# Deliberately allow-list columns. Descriptions never enter tool results or planning.
SHOPS = {
    r["id"]: {
        k: r[k]
        for k in ("id", "city", "name", "lat", "lng", "cuisine", "rating", "is_open", "price_band")
    }
    for r in load("restaurants")
}
DISHES = {d["id"]: d for d in load("dishes")}
MENUS = {rid: [] for rid in SHOPS}
for dish in DISHES.values():
    MENUS[dish["restaurant_id"]].append(dish)
STAGES = ("PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED")
Diet = Literal["veg", "jain", "eggetarian", "nonveg"]
Allergen = Literal["peanut", "tree_nut", "dairy", "egg", "soy", "gluten", "shellfish"]
ALLERGENS = list(Allergen.__args__)


def now():
    return time.time_ns() // 1_000_000


class Params(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class Profile(Params):
    city: Literal["Bengaluru", "Delhi", "Mumbai", "Pune", "Hyderabad", "Chennai"]
    diet: Diet
    allergens: list[Allergen] = Field(default_factory=list, max_length=7)
    budget: float = Field(default=500, gt=0)
    address: str = Field(default="City centre", max_length=180)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)

    @model_validator(mode="after")
    def coordinates(self):
        if (self.lat is None) != (self.lng is None):
            raise ValueError("Provide both latitude and longitude")
        return self


class Search(Params):
    query: str | None = None
    cuisine: str | None = None
    city: str | None = None
    veg: bool | None = None
    veg_type: Literal["veg", "egg", "nonveg"] | None = None
    savoury: bool | None = None
    diet: Diet | None = None
    exclude_allergens: list[Allergen] | None = Field(default=None, max_length=7)
    min_rating: float | None = None
    max_price: float | None = None
    max_eta_minutes: float | None = None
    min_spice: float | None = None
    max_spice: float | None = None


class Menu(Search):
    restaurant_id: str = Field(min_length=1)


class Add(Params):
    dish_id: str
    restaurant_id: str | None = None
    quantity: int = Field(default=1, ge=0, le=99)
    set: bool = False
    replace_id: str | None = None


class Place(Params):
    confirmation_id: str = Field(min_length=1)


class OrderRef(Params):
    order_id: str = Field(min_length=1)


class Dish(BaseModel):
    id: str
    restaurant_id: str
    name: str
    veg_type: str
    jain_friendly: bool
    spice_level: int
    allergens: list[Allergen]
    price: int
    prep_minutes: int
    rating: float
    eta_minutes: int


class Kitchen(BaseModel):
    id: str
    name: str
    city: str
    cuisine: str
    rating: float
    is_open: bool
    price_band: int
    eta_minutes: int
    min_price: int


class Restaurants(BaseModel):
    restaurants: list[Kitchen]


class MenuResult(BaseModel):
    restaurant: Kitchen
    dishes: list[Dish]


class Line(Dish):
    quantity: int


class Basket(BaseModel):
    delivery_city: str
    destination: str
    items: list[Line]
    total: int
    eta_minutes: int
    restaurant: str
    above_budget: bool


class Preview(Basket):
    confirmation_id: str
    expires_at: int
    requires_second_confirmation: bool


class Placement(Basket):
    status: str
    order_id: str | None = None
    confirmation_id: str | None = None
    requires_second_confirmation: bool | None = None
    created_at: int | None = None


class Order(Basket):
    status: str
    order_id: str
    created_at: int


TOOLS = {
    "search_restaurants": (
        Search,
        Restaurants,
        "Find open restaurants compatible with the user's diet and city. Prices are INR. Rating applies to the kitchen.",
    ),
    "get_menu": (
        Menu,
        MenuResult,
        "List compatible dishes with estimated delivery times for one kitchen.",
    ),
    "add_to_cart": (
        Add,
        Basket,
        "Add portions. Set set=true to change quantity. Use zero to remove or replace_id for an atomic swap.",
    ),
    "view_cart": (Params, Basket, "Read the current user's cart and total."),
    "preview_order": (
        Params,
        Preview,
        "Preview the order and wait for explicit yes. Above budget or INR 2000 ask twice.",
    ),
    "place_order": (
        Place,
        Placement,
        "Only after approval. For CONFIRM_AGAIN wait for another yes before using the replacement confirmation_id.",
    ),
    "track_order": (OrderRef, Order, "Read this user's current delivery status."),
    "cancel_order": (OrderRef, Order, "Cancel an order before dispatch."),
}


class RuleError(ValueError):
    """A rejection safe to show to the caller."""


def require(condition, message):
    if not condition:
        raise RuleError(message)


def allowed(d, p):
    diet = p.get("diet", "nonveg")
    return (
        (diet == "nonveg" or d["veg_type"] == "veg" or (diet == "eggetarian" and d["veg_type"] == "egg"))
        and (diet != "jain" or d["jain_friendly"])
        and not any(a in p.get("allergens", ()) for a in d["allergens"])
    )


def recipient(u):
    if not u.get("gift"):
        return u["profile"]
    return {k: v for k, v in u["profile"].items() if k not in ("lat", "lng")} | u["gift"]


def reset_cart(u):
    u.update(cart={}, filters={}, pending=None, gift=None, offer=None, group=None, question=None)


def travel(r, p):
    lat, lng = CITIES[p["city"]]
    km = 111.2 * math.hypot(
        r["lat"] - p.get("lat", lat), (r["lng"] - p.get("lng", lng)) * math.cos(math.radians(lat))
    )
    return math.ceil(km * 3)


def validate(d, p):
    require(d, "Unknown dish")
    r = SHOPS[d["restaurant_id"]]
    require(r["is_open"], "Restaurant closed")
    require(r["city"] == p["city"], "Outside delivery city")
    require(allowed(d, p), "Blocked by diet or allergen settings")
    return r


def cart(u):
    p = recipient(u)
    items = []
    name = ""
    for key, n in u["cart"].items():
        d = DISHES.get(key)
        r = validate(d, p)
        name = r["name"]
        items.append(dict(d, quantity=n, eta_minutes=d["prep_minutes"] + travel(r, p)))
    total = sum(i["price"] * i["quantity"] for i in items)
    return dict(
        delivery_city=p["city"],
        destination=p["address"],
        items=items,
        total=total,
        restaurant=name,
        eta_minutes=max((d["eta_minutes"] for d in items), default=0),
        above_budget=total > p["budget"],
    )


def status(order):
    if order.get("cancelled"):
        return "CANCELLED"
    return STAGES[max(0, min(4, (now() - order["created_at"]) // 15000))]


def restrictions(f):
    return {"diet": f.get("diet", "nonveg"), "allergens": f.get("exclude_allergens", [])}


def search(p, a):
    results = []
    rid = a.get("restaurant_id")
    query = a.get("query", "").lower()
    policy = restrictions(a)
    for r in SHOPS.values():
        if (
            r["city"] != p["city"]
            or not r["is_open"]
            or (rid and r["id"] != rid)
            or (a.get("city") and a["city"].lower() != r["city"].lower())
            or r["rating"] < a.get("min_rating", 0)
            or a.get("cuisine", "").lower() not in r["cuisine"].lower()
        ):
            continue
        extra = travel(r, p)
        matches = []
        kitchen_hit = query in r["cuisine"].lower() or (not rid and query in r["name"].lower())
        for d in MENUS[r["id"]]:
            eta = d["prep_minutes"] + extra
            if (
                allowed(d, p)
                and allowed(d, policy)
                and (not a.get("veg") or d["veg_type"] == "veg")
                and (not a.get("veg_type") or d["veg_type"] == a["veg_type"])
                and (not a.get("savoury") or r["cuisine"] != "Desserts")
                and d["price"] <= a.get("max_price", math.inf)
                and a.get("min_spice", 1) <= d["spice_level"] <= a.get("max_spice", 5)
                and (kitchen_hit or query in d["name"].lower())
                and eta <= a.get("max_eta_minutes", math.inf)
            ):
                matches.append(dict(d, eta_minutes=eta))
        kitchen = {k: v for k, v in r.items() if k not in ("lat", "lng")}
        kitchen.update(
            eta_minutes=min((d["eta_minutes"] for d in matches), default=0),
            min_price=min((d["price"] for d in matches), default=0),
        )
        if rid:
            return dict(restaurant=kitchen, dishes=matches)
        if matches:
            results.append(kitchen)
    require(not rid, "Restaurant closed, unknown or outside your city")
    return {"restaurants": sorted(results, key=lambda r: -r["rating"])}


def edit(u, a):
    d = DISHES.get(a["dish_id"])
    r = validate(d, recipient(u))
    require(a.get("restaurant_id", r["id"]) == r["id"], "Wrong restaurant")
    changed = u["cart"].copy()
    if "replace_id" in a:
        require(a["replace_id"] in changed, "Item missing")
        del changed[a["replace_id"]]
    if not a["quantity"]:
        changed.pop(d["id"], None)
    else:
        require(
            all(DISHES[key]["restaurant_id"] == r["id"] for key in changed),
            "Finish or clear the current restaurant first",
        )
        changed[d["id"]] = (0 if a["set"] else changed.get(d["id"], 0)) + a["quantity"]
        require(changed[d["id"]] <= 99, "Maximum 99 per dish")
    if not changed:
        reset_cart(u)
        return cart(u)
    proposed = cart(dict(u, cart=changed))
    policy = u.get("filters", {})
    f = policy.get("constraints", {})
    if a["quantity"]:
        require(
            proposed["total"] <= policy.get("limit", math.inf),
            "That exceeds your requested total. Clear the cart to start a new request.",
        )
        require(
            all(allowed(item, restrictions(f)) for item in proposed["items"]),
            "This conflicts with your chat restrictions.",
        )
        require(
            proposed["eta_minutes"] <= f.get("max_eta_minutes", math.inf),
            "That exceeds the requested delivery time.",
        )
    if u.get("group") and proposed["items"][0]["restaurant_id"] != u["group"]["restaurant_id"]:
        u["group"] = None
    u.update(cart=changed, offer=None, question=None, pending=None)
    return proposed


def run(u, name, args=None):
    require(name in TOOLS, "Unknown tool")
    a = TOOLS[name][0].model_validate(args or {}).model_dump(exclude_none=True)
    if name in ("search_restaurants", "get_menu"):
        return search(recipient(u), a)
    if name == "add_to_cart":
        return edit(u, a)
    c = cart(u)
    if name == "view_cart":
        return c
    if name == "preview_order":
        require(c["total"], "Your cart is empty")
        u["question"] = None
        u["pending"] = dict(
            confirmation_id=str(uuid.uuid4()),
            expires_at=now() + 300000,
            requires_second_confirmation=c["total"] > 2000 or c["above_budget"],
        )
        return c | u["pending"]
    if name == "place_order":
        t = u.get("pending")
        require(
            t
            and t["confirmation_id"] == a["confirmation_id"]
            and t["expires_at"] > now()
            and c["total"],
            "Invalid or expired confirmation. Preview again.",
        )
        if t["requires_second_confirmation"]:
            t.update(confirmation_id=str(uuid.uuid4()), requires_second_confirmation=False)
            return dict(
                c,
                status="CONFIRM_AGAIN",
                confirmation_id=t["confirmation_id"],
                requires_second_confirmation=True,
            )
        o = dict(c, order_id=str(uuid.uuid4()), created_at=now())
        u["orders"].insert(0, o)
        reset_cart(u)
        return dict(o, status=status(o))
    o = next((o for o in u["orders"] if o["order_id"] == a["order_id"]), None)
    require(o, "Order not found")
    if name == "cancel_order":
        require(status(o) not in ("OUT_FOR_DELIVERY", "DELIVERED"), "Too late to cancel")
        o["cancelled"] = True
    return dict(o, status=status(o))
