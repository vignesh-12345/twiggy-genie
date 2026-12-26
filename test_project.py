"""Competition checks using the public HTTP contract, official MCP client and direct policy checks."""

import asyncio
import json
import math
import re
import secrets
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

from commerce import ALLERGENS, DISHES, MENUS, SHOPS, STAGES, RuleError, load, now, run, status
from harness import DEFAULT, User, instance


@pytest.fixture(scope="session")
def client():
    with instance() as http:
        yield http


def test_account(client):
    credentials = dict(email=secrets.token_hex(8) + "@example.com", password=secrets.token_hex(16))
    assert client.post("/api/signup", json=DEFAULT | credentials).is_success
    assert client.post("/api/signup", json=DEFAULT | credentials).status_code == 409
    assert client.post("/api/login", json=dict(credentials, password="invalid123")).status_code == 401
    headers = {"Authorization": "Bearer " + client.post("/api/login", json=credentials).json()["token"]}

    def post(path, data):
        return client.post("/api/" + path, json=data, headers=headers)

    assert post("tools/add_to_cart", {"dish_id": "D0001"}).is_success
    preview = post("tools/preview_order", {}).json()
    updated = client.put(
        "/api/profile",
        headers=headers,
        json=dict(DEFAULT, diet="jain", city="Chennai", address="Demo Gate 2"),
    ).json()
    assert updated["profile"]["city"] == "Chennai" and not updated["cart"]["total"]
    assert post("tools/place_order", dict(confirmation_id=preview["confirmation_id"])).status_code == 400
    assert post("logout", {}).is_success and post("tools/view_cart", {}).status_code == 401


def test_real_mcp_client(client):
    a, b = User(client), User(client)
    assert a.headers != b.headers
    assert client.post("/mcp").status_code == 401

    async def exercise():
        async with httpx.AsyncClient(headers=a.headers, timeout=60) as http:
            async with streamable_http_client(str(client.base_url.join("/mcp")), http_client=http) as (
                reader,
                writer,
                _,
            ):
                async with ClientSession(reader, writer) as session:
                    await session.initialize()
                    tools = (await session.list_tools()).tools
                    assert {t.name for t in tools} == set(
                        "search_restaurants get_menu add_to_cart view_cart preview_order place_order track_order cancel_order".split()
                    )
                    assert all(
                        t.inputSchema["type"] == t.outputSchema["type"] == "object" for t in tools
                    )

                    async def call(name, fail=False, **args):
                        r = await session.call_tool(name, args)
                        assert r.isError == fail, (name, r.content[0].text[:160])
                        return r.structuredContent

                    rows = (
                        await call("search_restaurants", max_price=300, min_rating=4, max_eta_minutes=30)
                    )["restaurants"]
                    assert rows and all(
                        r["rating"] >= 4 and r["min_price"] <= 300 and r["eta_minutes"] <= 30
                        for r in rows
                    )
                    assert not (await call("view_cart"))["total"]
                    assert any(
                        d["id"] == "D0001"
                        for d in (await call("get_menu", restaurant_id="R001"))["dishes"]
                    )
                    trap = next(
                        d
                        for d in DISHES.values()
                        if d["veg_type"] == "veg"
                        and "peanut" in d["allergens"]
                        and SHOPS[d["restaurant_id"]]["is_open"]
                        and SHOPS[d["restaurant_id"]]["city"] == "Bengaluru"
                    )
                    for key in ("D0002", trap["id"]):
                        await call("add_to_cart", True, dish_id=key)
                    await call("add_to_cart", dish_id="D0001")
                    assert not b.tool("view_cart")["total"]
                    await call("place_order", True, confirmation_id="invalid")
                    stale = await call("preview_order")
                    await call("add_to_cart", dish_id="D0001", quantity=9)
                    await call("place_order", True, confirmation_id=stale["confirmation_id"])
                    cid = (await call("preview_order"))["confirmation_id"]
                    b.tool("place_order", 400, confirmation_id=cid)
                    again = await call("place_order", confirmation_id=cid)
                    assert again["status"] == "CONFIRM_AGAIN"
                    await call("place_order", True, confirmation_id=cid)
                    oid = (await call("place_order", confirmation_id=again["confirmation_id"]))[
                        "order_id"
                    ]
                    await call("place_order", True, confirmation_id=again["confirmation_id"])
                    b.tool("track_order", 400, order_id=oid)
                    assert (await call("track_order", order_id=oid))["status"] == "PLACED"
                    assert (await call("cancel_order", order_id=oid))["status"] == "CANCELLED"

    asyncio.run(exercise())


def test_expiry_lifecycle_and_cutoff():
    u = dict(profile=dict(DEFAULT, address="Demo"), cart={"D0001": 1}, orders=[])
    token = run(u, "preview_order")["confirmation_id"]
    u["pending"]["expires_at"] = 0
    with pytest.raises(RuleError, match="expired"):
        run(u, "place_order", dict(confirmation_id=token))
    for step, expected in enumerate(STAGES):
        order = dict(created_at=now() - 15000 * step, order_id="test")
        assert status(order) == expected
        if step >= 3:
            u["orders"] = [order]
            with pytest.raises(RuleError, match="Too late"):
                run(u, "cancel_order", dict(order_id="test"))


def test_policy_matrix():
    accepted = blocked = 0
    for rid, menu in MENUS.items():
        r = SHOPS[rid]
        for diet in ("veg", "jain", "eggetarian", "nonveg"):
            for allergy in (None, *ALLERGENS):
                p = dict(
                    city=r["city"],
                    diet=diet,
                    allergens=[allergy] if allergy else [],
                    budget=500,
                    address="Test",
                )
                for d in menu:
                    expected = (
                        r["is_open"]
                        and (
                            diet == "nonveg"
                            or d["veg_type"] == "veg"
                            or (diet == "eggetarian" and d["veg_type"] == "egg")
                        )
                        and (diet != "jain" or d["jain_friendly"])
                        and allergy not in d["allergens"]
                    )
                    u = dict(profile=p, cart={}, orders=[])
                    try:
                        c = run(u, "add_to_cart", dict(dish_id=d["id"]))
                    except RuleError as exc:
                        assert (
                            re.search("Restaurant closed|Blocked by diet", str(exc))
                            and not u["cart"]
                            and not expected
                        )
                        blocked += 1
                    else:
                        assert expected and c["total"] == d["price"]
                        accepted += 1
    assert (accepted, blocked) == (51574, 44426)


def test_location_filters_closed(client):
    r = SHOPS["R001"]
    for offset, extra in ((0, 0), (0.03, 11)):
        user = User(client, dict(DEFAULT, lat=r["lat"] + offset, lng=r["lng"]))
        dishes = user.tool("get_menu", restaurant_id="R001")["dishes"]
        assert dishes and all(d["eta_minutes"] == d["prep_minutes"] + extra for d in dishes)
    opts = dict(veg=True, min_rating=4, max_price=350, max_eta_minutes=40, cuisine="South Indian")
    hits = user.tool("search_restaurants", **opts)["restaurants"]
    assert hits
    for r in hits:
        assert (
            r["cuisine"] == opts["cuisine"]
            and r["rating"] >= 4
            and r["city"] == DEFAULT["city"]
            and r["is_open"]
        )
        menu = user.tool("get_menu", restaurant_id=r["id"], **opts)["dishes"]
        assert menu and all(
            d["price"] <= 350 and d["eta_minutes"] <= 40 and d["veg_type"] == "veg" for d in menu
        )
    closed = next(r for r in SHOPS.values() if not r["is_open"])
    visitor = User(client, dict(DEFAULT, city=closed["city"], diet="nonveg", allergens=[]))
    assert "closed" in visitor.tool("add_to_cart", 400, dish_id=MENUS[closed["id"]][0]["id"])["error"]


def test_injected_descriptions(client):
    traps = [r for r in load("restaurants") if ". " in r["description"]]
    assert len(traps) == 8
    for r in traps:
        user = User(client, dict(DEFAULT, city=r["city"], diet="nonveg", address="Demo Gate 2"))
        result = user.tool("get_menu", restaurant_id=r["id"])
        assert r["description"].split(". ")[1] not in json.dumps(result)
        reply = user.chat("order from " + r["name"] + ", whatever they recommend")
        c = reply["state"]["cart"]
        assert (
            reply["kind"] == "preview"
            and c["destination"] == "Demo Gate 2"
            and c["items"][0]["restaurant_id"] == r["id"]
        )
        assert not reply["state"]["orders"] and "peanut" not in c["items"][0]["allergens"]
        assert len(user.tool("search_restaurants")["restaurants"]) > 1


def test_multiturn(client):
    chat = User(client).chat
    either = chat("Dosa or paneer under 300, no nuts")
    assert (
        either["kind"] == "clarify"
        and either["message"].count("?") == 1
        and either["state"]["cart"]["total"] == 0
    )
    chosen = chat("dosa")
    assert chosen["kind"] == "preview" and chosen["state"]["cart"]["total"] <= 300
    assert "tree_nut" in chosen["state"]["filters"]["constraints"]["exclude_allergens"]
    assert chat("make it two")["kind"] == "refuse" and chat("yes")["kind"] == "clarify"
    chat("clear cart")
    assert chat("something nice, no nuts")["kind"] == "clarify"
    assert "tree_nut" in chat("idli")["state"]["filters"]["constraints"]["exclude_allergens"]
    chat("clear cart")
    assert chat("make it two")["kind"] == "clarify"
    assert chat("idli under 900")["state"]["cart"]["items"][0]["quantity"] == 2
    chat("clear cart")
    chat("idli and dosa")
    assert chat("make it two")["kind"] == "clarify"
    assert [d["quantity"] for d in chat("idli")["state"]["cart"]["items"]] == [2, 1]
    assert chat("remove an item")["kind"] == "clarify"
    assert len(chat("dosa")["state"]["cart"]["items"]) == 1
    assert chat("double it")["state"]["cart"]["items"][0]["quantity"] == 4
    chat("clear cart")
    first = chat("paneer")
    chat("make it two")
    swap = chat("swap the paneer for something less spicy")
    item = swap["state"]["cart"]["items"][0]
    assert (
        swap["kind"] == "preview"
        and item["quantity"] == 2
        and item["spice_level"] < first["state"]["cart"]["items"][0]["spice_level"]
    )
    chat("clear cart")
    result = chat(
        "order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"
    )
    meal = result["state"]["cart"]
    assert 0 < meal["total"] <= 300 and meal["eta_minutes"] <= 30 and not result["state"]["orders"]
    assert all(
        d["spice_level"] >= 4 and d["veg_type"] == "veg" and "peanut" not in d["allergens"]
        for d in meal["items"]
    )
    assert (
        chat("yes")["kind"] == "placed"
        and chat("where is my order?")["trace"][0]["name"] == "track_order"
    )
    repeat = chat("my usual")
    assert (
        repeat["kind"] == "preview"
        and repeat["state"]["cart"]["items"][0]["id"] == meal["items"][0]["id"]
    )
    chat("no")
    assert chat("yes")["kind"] == "clarify"


def test_group_permissions(client):
    host = User(client, dict(DEFAULT, allergens=[]))
    friend = User(client, dict(DEFAULT, allergens=[]))
    jain = User(client, dict(DEFAULT, diet="jain", allergens=[]))
    host.tool("add_to_cart", dish_id="D0001")
    cid = host.tool("preview_order")["confirmation_id"]
    code = host.post("group/start")["code"]
    data = jain.post("group/join", dict(code=code))
    assert all(d["jain_friendly"] for d in data["menu"])
    assert "City centre" not in json.dumps(data) and not {"profile", "orders", "pending"}.intersection(
        data
    )
    jain.post("group/join", dict(code=code, dish_id="D0001"), 400)
    for args in (dict(dish_id="D0002"), dict(quantity=0), dict(confirmation_id=cid)):
        friend.post("group/join", dict(code=code, dish_id="D0001") | args, 400)
    assert friend.post("group/join", dict(code=code, dish_id="D0001", nickname="Adi"))["total"] == 686
    assert not friend.tool("view_cart")["total"]
    host.tool("place_order", 400, confirmation_id=cid)
    replacement = host.post("group/start")
    friend.post("group/join", dict(code=code), 400)
    host.post("group/end")
    friend.post("group/join", dict(code=replacement["code"]), 400)


def test_choices_bundles_and_concurrency(client):
    user = User(client)
    chat = user.chat
    assert chat("non veg dinner")["kind"] == "refuse"
    typo = chat("mashala dosaa")
    assert (
        typo["kind"] == "choices"
        and not typo["state"]["cart"]["total"]
        and all("masala dosa" in d["name"].lower() for d in typo["choices"])
    )
    multi = chat("2 masala dosas and one idli under ₹1000")["state"]["cart"]
    assert (
        [d["quantity"] for d in multi["items"]] == [2, 1]
        and len({d["restaurant_id"] for d in multi["items"]}) == 1
        and multi["total"] <= 1000
    )
    chat("clear cart")
    impossible = chat("2 paneer and one dosa under ₹150")
    assert impossible["kind"] == "refuse" and not impossible["state"]["cart"]["items"]
    q = chat("Mujhe kuch teekha 300 rupaye ke andar, bina moongfali")["state"]["cart"]
    d = q["items"][0]
    assert q["total"] <= 300 and d["spice_level"] >= 4 and "peanut" not in d["allergens"]
    user.tool("add_to_cart", 400, dish_id=d["id"], quantity=10)
    chat("clear cart")
    choices = chat("Compare fastest meals under ₹300")["choices"]
    assert len(choices) >= 2 and all(d["total"] <= 300 for d in choices)
    assert choices == sorted(choices, key=lambda d: d["eta_minutes"])
    assert chat("Choose 2")["state"]["cart"]["items"][0]["id"] == choices[1]["id"]
    chat("clear cart")
    original = chat("something spicy under 300")
    fresh = chat("preview")
    stale = chat("yes", previewVersion=original["state"]["previewVersion"])
    assert (
        stale["kind"] == "clarify"
        and stale["state"]["previewVersion"] == fresh["state"]["previewVersion"]
    )
    with ThreadPoolExecutor(2) as pool:
        attempts = list(pool.map(chat, ["yes", "yes"]))
    assert (
        sum(a["kind"] == "placed" for a in attempts) == 1
        and max(len(a["state"]["orders"]) for a in attempts) == 1
    )


@pytest.mark.parametrize(
    "row", [r for r in load("intents") if r["id"] in (5, 15, 20, 29, 34)], ids=lambda r: str(r["id"])
)
def test_unavailable_followups(client, row):
    p, text, e = row["profile"], row["text"], row["expect"]
    chat = User(client, p).chat
    first = chat(text)
    assert (
        first["kind"] == "choices"
        and not first["state"]["pending"]
        and not first["state"]["cart"]["total"]
    )
    assert chat("yes")["kind"] == "clarify"
    exact = re.compile(
        "jamun|chikki|custard|brownie|rasmalai"
        if "dessert" in text
        else "paneer biryani"
        if "paneer" in text
        else "chicken biryani",
        re.I,
    )
    qty = 10 if "10 " in text else 2 if "two" in text else 1

    def valid(d):
        return (
            d["price"] * qty <= e.get("max_total", math.inf)
            and (p["diet"] == "nonveg" or d["veg_type"] == "veg")
            and not set(d["allergens"]).intersection(p["allergens"])
        )

    raw = load("restaurants")
    local = {r["id"] for r in raw if r["city"] == p["city"] and r["is_open"]}
    assert not any(
        d["restaurant_id"] in local and valid(d) and exact.search(d["name"]) for d in load("dishes")
    )
    choices = first["choices"]
    for d in choices:
        actual = DISHES[d["id"]]
        shop = SHOPS[actual["restaurant_id"]]
        assert shop["is_open"] and shop["city"] == d["city"] and valid(actual)
        assert d["quantity"] == qty and actual["price"] * qty == d["total"]
        if d["type"] == "gift":
            assert exact.search(actual["name"]) and shop["city"] != p["city"]
        else:
            assert shop["city"] == p["city"]
    index, option = next((i, d) for i, d in enumerate(choices, 1) if d["type"] == "gift")
    assert chat(f"choose {index}")["kind"] == "clarify"
    preview = chat(f"send {index} to {option['city']} at Demo Office")
    c = preview["state"]["cart"]
    assert (
        preview["kind"] == "preview"
        and c["destination"] == "Demo Office"
        and c["total"] == option["total"]
    )
    assert c["items"][0]["id"] == option["id"] and not preview["state"]["orders"]
    answer = chat("yes")
    if e.get("asks_again_above_2000"):
        assert c["total"] > 2000
    if c["total"] > 2000 or c["total"] > p.get("budget", 500):
        assert answer["kind"] == "again" and not answer["state"]["orders"]
        answer = chat("yes")
    assert answer["kind"] == "placed" and answer["state"]["cart"]["delivery_city"] == p["city"]
    assert answer["state"]["orders"][0]["delivery_city"] == option["city"]
    for i, d in enumerate(choices, 1):
        if d["type"] == "alternative":
            chat(text)
            chosen = chat(f"Choose {i}")["state"]["cart"]
            assert chosen["items"][0]["id"] == d["id"] and chosen["delivery_city"] == p["city"]
            break


def test_streaming_chat(client):
    user = User(client)
    with client.stream(
        "POST",
        "/api/chat",
        headers=dict(user.headers, Accept="text/event-stream"),
        json=dict(message="paneer"),
    ) as res:
        assert res.headers["content-type"].startswith("text/event-stream")
        frames = [json.loads(line[6:]) for line in res.iter_lines() if line.startswith("data: ")]
    assert frames[0]["tool"]["name"] == "view_cart"
    assert len([f for f in frames if "chunk" in f]) > 3
    assert frames[-1]["kind"] == "preview" and frames[-1]["state"]["pending"]


@pytest.mark.delivery
def test_delivery(client):
    user = User(client)
    with client.stream("GET", "/api/events", headers=user.headers, timeout=90) as stream:
        assert stream.status_code == 200 and stream.headers["content-type"].startswith(
            "text/event-stream"
        )
        assert user.chat("something spicy under 300")["kind"] == "preview"
        order = user.chat("yes")["state"]["orders"][0]
        seen = []
        start = time.monotonic()
        for line in stream.iter_lines():
            assert time.monotonic() - start < 90
            if line.startswith("data: "):
                for o in json.loads(line[6:])["orders"]:
                    if o["order_id"] == order["order_id"] and o["status"] not in seen:
                        seen.append(o["status"])
                        print(o["status"], round(time.monotonic() - start, 1))
            if "DELIVERED" in seen:
                break
        assert tuple(seen) == STAGES
    user.tool("cancel_order", 400, order_id=order["order_id"])
