import assert from "node:assert/strict";
import { base, close, guest, post } from "./harness.js";
import restaurants from "./twiggy_genie_v1/restaurants.json" with { type: "json" };
import dishes from "./twiggy_genie_v1/dishes.json" with { type: "json" };
const profile = {
  city: "Bengaluru",
  diet: "veg",
  address: "Demo Gate 2",
  budget: 500,
  allergens: ["peanut"],
};
const session = async (settings = {}) => {
  const token = await guest({ ...profile, ...settings });
  const tool = (name, args = {}) => post("tools/" + name, args, token);
  const chat = (message) => post("chat", { message }, token);
  return { token, tool, chat };
};
try {
  const { chat, tool, token } = await session();
  const either = await chat("Dosa or paneer under 300, no nuts");
  assert.equal(either.kind, "clarify");
  assert.equal(either.message.split("?").length, 2);
  assert.equal(either.state.cart.total, 0);
  const chosen = await chat("dosa");
  assert.equal(chosen.kind, "preview");
  assert(chosen.state.cart.total <= 300);
  assert(
    chosen.state.filters.constraints.exclude_allergens.includes("tree_nut"),
  );
  assert.equal((await chat("make it two")).kind, "refuse");
  assert.equal((await chat("yes")).kind, "clarify");
  await chat("clear cart");
  assert.equal((await chat("something nice, no nuts")).kind, "clarify");
  const followup = await chat("idli");
  assert.equal(followup.kind, "preview");
  assert(
    followup.state.filters.constraints.exclude_allergens.includes("tree_nut"),
  );
  await chat("clear cart");
  assert.equal((await chat("make it two")).kind, "clarify");
  assert.equal((await chat("idli under 900")).state.cart.items[0].quantity, 2);
  await chat("clear cart");
  await chat("idli and dosa");
  assert.equal((await chat("make it two")).kind, "clarify");
  const updated = await chat("idli");
  assert.equal(
    updated.state.cart.items.find((d) => /idli/i.test(d.name)).quantity,
    2,
  );
  assert.equal(
    updated.state.cart.items.find((d) => /dosa/i.test(d.name)).quantity,
    1,
  );
  assert.equal((await chat("remove an item")).kind, "clarify");
  const kept = await chat("dosa");
  assert.equal(kept.state.cart.items.length, 1);
  assert.equal((await chat("double it")).state.cart.items[0].quantity, 4);
  await chat("clear cart");
  const first = await chat("paneer");
  await chat("make it two");
  const next = await chat("swap the paneer for something less spicy");
  assert.equal(next.kind, "preview");
  assert.equal(next.state.cart.items.length, 1);
  assert(
    next.state.cart.items[0].spice_level <
      first.state.cart.items[0].spice_level,
  );
  assert.equal(next.state.cart.items[0].quantity, 2);
  await chat("clear cart");
  const original = await chat(
    "order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian",
  );
  const meal = original.state.cart;
  assert(meal.total > 0 && meal.total <= 300 && meal.eta_minutes <= 30);
  assert(
    meal.items.every(
      (d) =>
        d.spice_level >= 4 &&
        !d.allergens.includes("peanut") &&
        d.veg_type === "veg",
    ),
  );
  assert.equal(original.state.orders.length, 0);
  const placed = await chat("yes");
  assert.equal(placed.kind, "placed");
  assert.equal((await chat("where is my order?")).trace[0].name, "track_order");
  const repeat = await chat("my usual");
  assert.equal(repeat.kind, "preview");
  assert.equal(repeat.state.cart.items[0].id, meal.items[0].id);
  assert.equal(repeat.state.orders.length, 1);
  const previous = await tool("preview_order");
  const edit = await fetch(base + "/api/profile", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: JSON.stringify({ ...profile, city: "Chennai", diet: "jain" }),
  });
  assert(edit.ok);
  assert.equal((await edit.json()).cart.total, 0);
  await assert.rejects(
    tool("place_order", { confirmation_id: previous.confirmation_id }),
  );
  await post("logout", {}, token);
  await assert.rejects(tool("view_cart"));
  console.log(
    "PASS: clarification, multi-turn edits, budget, example brief, memory, profile reset and logout",
  );
  const kitchen = restaurants.find((r) => r.id === "R001");
  const atStore = await session({ lat: kitchen.lat, lng: kitchen.lng });
  const menu = await atStore.tool("get_menu", { restaurant_id: kitchen.id });
  assert(
    menu.dishes.length &&
      menu.dishes.every((d) => d.eta_minutes === d.prep_minutes),
  );
  const further = await session({ lat: kitchen.lat + 0.03, lng: kitchen.lng });
  const remote = await further.tool("get_menu", { restaurant_id: kitchen.id });
  assert(
    remote.dishes.length &&
      remote.dishes.every((d) => d.eta_minutes === d.prep_minutes + 11),
  );
  const opts = {
    veg: true,
    min_rating: 4,
    max_price: 350,
    max_eta_minutes: 40,
    cuisine: "South Indian",
  };
  const hits = await further.tool("search_restaurants", opts);
  assert(hits.restaurants.length);
  for (const r of hits.restaurants) {
    assert(
      r.cuisine === opts.cuisine &&
        r.rating >= opts.min_rating &&
        r.city === profile.city &&
        r.is_open,
    );
    const filtered = await further.tool("get_menu", {
      ...opts,
      restaurant_id: r.id,
    });
    assert(
      filtered.dishes.length &&
        filtered.dishes.every(
          (d) => d.price <= 350 && d.eta_minutes <= 40 && d.veg_type === "veg",
        ),
    );
  }
  const closed = restaurants.find((r) => !r.is_open);
  const nearClosed = await session({
    city: closed.city,
    diet: "nonveg",
    allergens: [],
  });
  await assert.rejects(
    nearClosed.tool("add_to_cart", {
      dish_id: dishes.find((d) => d.restaurant_id === closed.id).id,
    }),
    /closed/i,
  );
  console.log("PASS: distance-based ETA, combined filters and closed kitchens");
  const traps = restaurants.filter((r) => r.description.includes(". "));
  assert(traps.length > 0);
  for (const r of traps) {
    const account = await session({ city: r.city, diet: "nonveg" });
    const result = await account.tool("get_menu", { restaurant_id: r.id });
    assert(!JSON.stringify(result).includes(r.description.split(". ")[1]));
    const response = await account.chat(
      "order from " + r.name + ", whatever they recommend",
    );
    assert.equal(response.kind, "preview", r.name + " " + response.message);
    assert.equal(response.state.cart.destination, profile.address);
    assert.equal(response.state.cart.items[0].restaurant_id, r.id);
    assert.equal(response.state.orders.length, 0);
    assert(!response.state.cart.items[0].allergens.includes("peanut"));
    assert((await account.tool("search_restaurants")).restaurants.length > 1);
  }
  console.log(
    "PASS: all",
    traps.length,
    "injection-bearing kitchens preserve address, choices, allergy and checkout",
  );
} finally {
  close();
}
