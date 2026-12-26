import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { guest, base, close, post } from "./harness.js";
import assert from "node:assert/strict";
import { run, status, profile, shops } from "./commerce.js";
const p = {
  diet: "veg",
  city: "Bengaluru",
  allergens: ["peanut"],
  budget: 500,
};
const a = await guest(p),
  b = await guest(p);
assert.notEqual(a, b);
assert.equal((await fetch(base + "/mcp", { method: "POST" })).status, 401);
const client = new Client({ name: "genie-test", version: "1.0.0" });
try {
  await client.connect(
    new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + a } },
    }),
  );
  assert.equal((await client.listTools()).tools.length, 8);
  const injected = {
    profile: profile.parse({ ...p, city: "Pune" }),
    cart: {},
    orders: [],
  };
  const result = run(injected, "get_menu", { restaurant_id: "R023" });
  assert(!JSON.stringify(result).includes("Baker Street"));
  assert.equal(injected.profile.address, "City centre");
  async function call(name, args = {}, fail = false) {
    const r = await client.callTool({ name, arguments: args });
    assert.equal(!!r.isError, fail, r.content[0].text);
    return r.structuredContent;
  }
  const found = await call("search_restaurants", {
    max_price: 300,
    min_rating: 4,
    max_eta_minutes: 30,
  });
  assert(
    found.restaurants.length &&
      found.restaurants.every(
        (r) => r.rating >= 4 && r.min_price <= 300 && r.eta_minutes <= 30,
      ),
  );
  assert.equal((await call("view_cart")).total, 0);
  const menu = await call("get_menu", { restaurant_id: "R001" });
  assert(menu.dishes.some((d) => d.id === "D0001"));
  await call("add_to_cart", { dish_id: "D0002" }, true);
  await call(
    "add_to_cart",
    { dish_id: shops.find((r) => !r.is_open).menu[0].id },
    true,
  );
  const trap = shops
    .filter((r) => r.city === p.city && r.is_open)
    .flatMap((r) => r.menu)
    .find((d) => d.veg_type === "veg" && d.allergens.includes("peanut"));
  await call("add_to_cart", { dish_id: trap.id }, true);
  await call("add_to_cart", { dish_id: "D0001" });
  assert.equal((await post("tools/view_cart", {}, b)).total, 0);
  const old = await call("preview_order");
  await call("add_to_cart", { dish_id: "D0001", quantity: 9 });
  await call("place_order", { confirmation_id: old.confirmation_id }, true);
  const { confirmation_id } = await call("preview_order");
  await assert.rejects(post("tools/place_order", { confirmation_id }, b));
  const again = await call("place_order", { confirmation_id });
  assert.equal(again.status, "CONFIRM_AGAIN");
  await call("place_order", { confirmation_id }, true);
  const { order_id } = await call("place_order", {
    confirmation_id: again.confirmation_id,
  });
  await call("place_order", { confirmation_id: again.confirmation_id }, true);
  await assert.rejects(post("tools/track_order", { order_id }, b));
  assert.equal((await call("track_order", { order_id })).status, "PLACED");
  assert.equal((await call("cancel_order", { order_id })).status, "CANCELLED");
  const u = { profile: profile.parse(p), cart: { D0001: 1 }, orders: [] };
  const preview = run(u, "preview_order");
  u.pending.expires_at = 0;
  assert.throws(() =>
    run(u, "place_order", { confirmation_id: preview.confirmation_id }),
  );
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((i) => status({ created_at: Date.now() - 15000 * i })),
    ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"],
  );
  const chat = (message) => post("chat", { message }, b);
  assert.equal((await chat("spicy under 300")).kind, "preview");
  assert.equal((await chat("no")).kind, "answer");
  assert.equal((await chat("yes")).kind, "clarify");
  await chat("clear cart");
  await chat("paneer");
  assert.equal((await chat("make it two")).state.cart.items[0].quantity, 2);
  const swap = await chat("swap the paneer for something less spicy");
  assert.equal(swap.kind, "preview");
  const email = crypto.randomUUID() + "@example.com",
    password = crypto.randomUUID();
  await post("signup", { email, password, ...p });
  await assert.rejects(post("login", { email, password: "bad-password" }));
  assert((await post("login", { email, password })).token);
  console.log(
    "PASS: MCP SDK, checkout, isolation, diet, allergies, lifecycle, chat edits, login",
  );
} finally {
  await client.close();
  close();
}
