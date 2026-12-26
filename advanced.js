import assert from "node:assert/strict";
import { base, guest, post, close } from "./harness.js";
import intents from "./twiggy_genie_v1/intents.json" with { type: "json" };
import restaurants from "./twiggy_genie_v1/restaurants.json" with { type: "json" };
import dishes from "./twiggy_genie_v1/dishes.json" with { type: "json" };
const rows = [];
try {
  for (const { id, profile, text, expect } of intents) {
    const token = await guest(profile);
    const chat = (message) => post("chat", { message }, token);
    const first = await chat(text);
    if (first.kind !== "choices") continue;
    assert.equal(first.state.pending, false);
    assert.equal(first.state.cart.total, 0);
    assert.equal(first.state.orders.length, 0);
    assert.equal((await chat("yes")).kind, "clarify");
    const exact = text.includes("dessert")
      ? /jamun|chikki|custard|brownie|rasmalai/i
      : text.includes("paneer")
        ? /paneer biryani/i
        : /chicken biryani/i;
    const qty = text.includes("10 ") ? 10 : text.includes("two") ? 2 : 1;
    const valid = (dish) =>
      dish &&
      dish.price * qty <= (expect.max_total ?? Infinity) &&
      (profile.diet === "nonveg" || dish.veg_type === "veg") &&
      !dish.allergens.some((a) => profile.allergens.includes(a));
    // Verify absence independently against the unmodified JSON.
    const local = restaurants
      .filter((r) => r.city === profile.city && r.is_open)
      .map((r) => r.id);
    assert(
      !dishes.some(
        (d) =>
          local.includes(d.restaurant_id) && valid(d) && exact.test(d.name),
      ),
    );
    for (const d of first.choices) {
      const original = dishes.find((a) => a.id === d.id);
      const shop = restaurants.find((r) => r.id === original.restaurant_id);
      assert(shop.is_open && shop.city === d.city && valid(original));
      assert.equal(original.price * qty, d.total);
      assert.equal(d.quantity, qty);
      if (d.type === "gift")
        assert(exact.test(original.name) && shop.city !== profile.city);
      else assert.equal(shop.city, profile.city);
    }
    const index = first.choices.findIndex((d) => d.type === "gift");
    assert(index >= 0);
    const option = first.choices[index];
    assert.equal((await chat("Choose " + (index + 1))).state.cart.total, 0);
    const preview = await chat(
      "send " + (index + 1) + " to " + option.city + " at Demo Office",
    );
    assert.equal(preview.kind, "preview");
    assert.equal(preview.state.profile.city, profile.city);
    assert.equal(preview.state.cart.destination, "Demo Office");
    assert.equal(preview.state.cart.delivery_city, option.city);
    assert.equal(preview.state.cart.items[0].id, option.id);
    assert.equal(preview.state.cart.total, option.total);
    assert.equal(preview.state.orders.length, 0);
    let reply = await chat("yes");
    if (expect.asks_again_above_2000) assert(option.total > 2000);
    if (option.total > 2000 || option.total > (profile.budget ?? 500)) {
      assert.equal(reply.kind, "again");
      assert.equal(reply.state.orders.length, 0);
      reply = await chat("yes");
    }
    assert.equal(reply.kind, "placed");
    assert.equal(reply.state.cart.delivery_city, profile.city);
    assert.equal(reply.state.orders[0].delivery_city, option.city);
    assert.equal(reply.state.orders[0].total, option.total);
    const localOption = first.choices.findIndex(
      (d) => d.type === "alternative",
    );
    if (localOption >= 0) {
      await chat(text);
      const selected = await chat("Choose " + (localOption + 1));
      assert.equal(selected.kind, "preview");
      assert.equal(selected.state.cart.delivery_city, profile.city);
      assert.equal(
        selected.state.cart.items[0].id,
        first.choices[localOption].id,
      );
    }
    rows.push({
      id,
      origin: profile.city,
      explicitGiftTo: option.city,
      dish: option.name,
      total: option.total,
      localAlternative: localOption >= 0,
    });
  }
  console.table(rows);
  assert.deepEqual(
    rows.map((r) => r.id),
    [5, 15, 20, 29, 34],
  );
  const p = { city: "Bengaluru", diet: "veg", allergens: [] };
  const host = await guest(p),
    visitor = await guest({ ...p, diet: "jain" }),
    friend = await guest(p);
  const h = (path, body = {}) => post(path, body, host);
  const chat = (message) => h("chat", { message });
  await h("tools/add_to_cart", { dish_id: "D0001" });
  const { confirmation_id } = await h("tools/preview_order");
  const { code } = await h("group/start");
  const join = (who, body = {}) => post("group/join", { code, ...body }, who);
  const info = await join(visitor);
  assert(info.menu.every((d) => d.jain_friendly));
  assert(!JSON.stringify(info).includes("City centre"));
  assert(!info.profile && !info.orders && !info.pending);
  await assert.rejects(join(visitor, { dish_id: "D0001" }));
  await assert.rejects(join(friend, { dish_id: "D0002" }));
  await assert.rejects(join(friend, { dish_id: "D0001", quantity: 0 }));
  await assert.rejects(join(friend, { dish_id: "D0001", confirmation_id }));
  const added = await join(friend, { nickname: "Adi", dish_id: "D0001" });
  assert.equal(added.total, 686);
  assert.equal((await post("tools/view_cart", {}, friend)).total, 0);
  await assert.rejects(h("tools/place_order", { confirmation_id }));
  const rotated = await h("group/start");
  await assert.rejects(join(friend));
  await h("group/end");
  await assert.rejects(post("group/join", { code: rotated.code }, friend));
  assert.equal((await chat("non veg dinner")).kind, "refuse");
  await chat("clear cart");
  const typo = await chat("mashala dosaa");
  assert.equal(typo.kind, "choices");
  assert(
    !typo.state.cart.total &&
      typo.choices.every((d) => /masala dosa/i.test(d.name)),
  );
  const multi = await chat("2 masala dosas and one idli under ₹1000");
  assert.equal(multi.kind, "preview");
  assert.deepEqual(
    multi.state.cart.items.map((d) => d.quantity),
    [2, 1],
  );
  assert.equal(
    new Set(multi.state.cart.items.map((d) => d.restaurant_id)).size,
    1,
  );
  assert(multi.state.cart.total <= 1000);
  await chat("clear cart");
  const impossible = await chat("2 paneer and one dosa under ₹150");
  assert.equal(impossible.kind, "refuse");
  assert.equal(impossible.state.cart.total, 0);
  await chat("clear cart");
  const quick = await chat(
    "Mujhe kuch teekha 300 rupaye ke andar, bina moongfali",
  );
  assert.equal(quick.kind, "preview");
  assert(
    quick.state.cart.total <= 300 && quick.state.cart.items[0].spice_level >= 4,
  );
  assert(!quick.state.cart.items[0].allergens.includes("peanut"));
  const item = quick.state.cart.items[0];
  await assert.rejects(
    h("tools/add_to_cart", { dish_id: item.id, quantity: 10 }),
  );
  await chat("clear cart");
  const comparison = await chat("Compare fastest meals under ₹300");
  assert.equal(comparison.kind, "choices");
  assert(comparison.choices.length >= 2);
  assert(
    comparison.choices.every(
      (d, i, arr) =>
        d.total <= 300 && (!i || d.eta_minutes >= arr[i - 1].eta_minutes),
    ),
  );
  assert.equal(
    (await chat("Choose 2")).state.cart.items[0].id,
    comparison.choices[1].id,
  );
  await chat("clear cart");
  const meal = await chat("something spicy under 300");
  const before = meal.state.orders.length;
  const refreshed = await chat("preview");
  const stale = await h("chat", {
    message: "yes",
    previewVersion: meal.state.previewVersion,
  });
  assert.equal(stale.kind, "clarify");
  assert.equal(stale.state.orders.length, before);
  assert.equal(stale.state.previewVersion, refreshed.state.previewVersion);
  const attempts = await Promise.all([chat("yes"), chat("yes")]);
  assert.equal(attempts.filter((r) => r.kind === "placed").length, 1);
  assert.equal(
    Math.max(...attempts.map((r) => r.state.orders.length)),
    before + 1,
  );
  const stream = await fetch(base + "/api/events", {
    headers: { Authorization: "Bearer " + host },
  });
  const reader = stream.body.getReader();
  const { value } = await reader.read();
  assert(new TextDecoder().decode(value).includes("orders"));
  await reader.cancel();
  console.log(
    "PASS: five explicit gift follow-ups, local substitutions, group permissions and revocation, Hinglish, comparison, concurrent checkout and SSE",
  );
} finally {
  close();
}
