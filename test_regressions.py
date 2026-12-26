"""Regression checks for reported conversations and simulated Render disk resets."""

import secrets

import pytest

from harness import DEFAULT, User, instance
from planner import normalize, quantity


@pytest.fixture(scope="module")
def http():
    with instance() as client:
        yield client


@pytest.mark.parametrize(
    "text,expected",
    [
        ("Do you have a vegetarian meal under Rs 300?", 1),
        ("What do you serve within 30 min?", 1),
        ("Do not add paneer", 1),
        ("Do you have two dosas for Rs. 500?", 2),
        ("do masala dosas", 2),
        ("do plate idli", 2),
        ("do logon ke liye", 2),
        ("ek dosa under ₹200", 1),
        ("order 10 paneer biryanis", 10),
        ("one meal under Rs 100", 1),
        ("2 portions under Rs 300 in 30 minutes", 2),
    ],
)
def test_count_context(text, expected):
    assert quantity(normalize(text)) == expected


@pytest.mark.parametrize("budget", [100, 300])
def test_dairy_free_singular(http, budget):
    user = User(http, dict(DEFAULT, allergens=[]))
    query = f"a vegetarian meal without dairy under Rs {budget}"
    options = user.chat("Do you have " + query + "?")
    assert options["kind"] == "choices" and options["state"]["cart"]["total"] == 0
    assert all(
        d["quantity"] == 1 and d["total"] <= budget and "dairy" not in d["allergens"]
        for d in options["choices"]
    )
    first = user.chat(query)
    c = first["state"]["cart"]
    assert first["kind"] == "preview" and c["total"] == 92 and c["items"][0]["quantity"] == 1
    assert "dairy" not in c["items"][0]["allergens"]
    again = user.chat(query)
    assert again["state"]["cart"] == c and not again["state"]["orders"]
    assert user.chat("make it two under Rs 100")["kind"] == "refuse"
    assert user.tool("view_cart") == c
    assert user.chat("yes")["kind"] == "clarify"


def test_explicit_quantity_and_browse(http):
    user = User(http, dict(DEFAULT, allergens=[]))
    chat = user.chat
    chat("make it two")
    first = chat("a vegetarian meal without dairy under Rs 300")
    assert first["state"]["cart"]["total"] == 92
    second = chat("show me options under Rs 300")
    assert second["kind"] == "choices" and second["state"]["cart"]["total"] == 92
    assert all(d["total"] <= 208 for d in second["choices"])
    assert chat("make it two under Rs 200")["state"]["cart"]["total"] == 184
    assert chat("make it three")["kind"] == "refuse"
    assert chat("yes")["state"]["orders"] == []
    chat("clear cart")
    assert chat("do idli")["state"]["cart"]["items"][0]["quantity"] == 2


def test_group_guidance_and_transport(http):
    r = http.get("/mcp")
    assert r.status_code == 405 and r.headers["allow"] == "POST"
    user = User(http)
    empty = user.chat("Start a group order")
    assert empty["kind"] == "group" and not empty["state"]["cart"]["items"]
    user.chat("paneer")
    full = user.chat("Start a group order")
    assert full["kind"] == "group" and "Invite friends" in full["message"]
    assert not full["state"]["sharing"] and not full["state"]["pending"]
    assert user.chat("yes")["kind"] == "clarify"


def test_recovery_after_storage_loss(tmp_path, monkeypatch):
    monkeypatch.setenv("DB_PATH", ":memory:")
    from service import Store, Unauthorized

    key = secrets.token_hex(32)
    creds = dict(email="demo@example.com", password=secrets.token_hex(24))
    path = str(tmp_path / "test.sqlite")
    old = Store(path, key)
    session = old.account("signup", dict(DEFAULT, **creds), "test")["token"]
    old.request(session, "profile", dict(DEFAULT, city="Chennai", diet="jain"))
    backup = old.backup(session)
    assert "Chennai" not in backup and creds["email"] not in backup and creds["password"] not in backup
    old.engine.dispose()
    restarted = Store(path, key)
    assert restarted.account("login", creds, "test")["token"]
    restarted.engine.dispose()
    new = Store(":memory:", key)
    for fields, receipt in [
        (creds, None),
        (creds, backup[:22] + "?" + backup[23:]),
        (dict(creds, password="bad-password"), backup),
        (dict(creds, email="other@example.com"), backup),
    ]:
        with pytest.raises(Unauthorized):
            new.account("login", fields, "test", backup=receipt)
    reply = new.account("login", dict(creds, email=" DEMO@example.com "), "test", backup=backup)
    assert reply["restored"]
    result = new.request(reply["token"], "state")
    assert result["profile"]["city"] == "Chennai" and result["profile"]["diet"] == "jain"
    assert not result["cart"]["total"] and not result["orders"] and not result["pending"]
    with pytest.raises(Unauthorized):
        new.request(session, "state")
    other = Store(":memory:", key)
    other.account("signup", dict(DEFAULT, **creds) | {"password": secrets.token_hex(20)}, "test")
    with pytest.raises(Unauthorized):
        other.account("login", creds, "test", backup=backup)
    with pytest.raises(Unauthorized):
        Store(":memory:", secrets.token_hex(32)).account("login", creds, "test", backup=backup)
