import { run, shops, dishes, allergy } from "./commerce.js";
const names = [
  ...new Set(dishes.map((d) => d.name.split(" (")[0].toLowerCase())),
].sort((a, b) => b.length - a.length);
const quantityWords = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  ten: 10,
  ek: 1,
  do: 2,
  teen: 3,
};
function quantity(t) {
  const word = t.match(
    /\b(one|two|three|four|five|ten|ek|do|teen|\d+)\b(?!\s*(?:min|rupee|rs|baje))/,
  )?.[1];
  return quantityWords[word] ?? Number(word || 1);
}
export function respond(u, text) {
  const trace = [];
  function call(name, args = {}) {
    trace.push({ name, args });
    return run(u, name, args);
  }
  const reply = (message, kind = "answer") => ({ message, kind, trace });
  const ask = (m) => reply(m, "clarify");
  const refuse = (m) => reply(m, "refuse");
  function preview() {
    const c = call("preview_order");
    return reply(
      c.items.map((d) => d.quantity + " × " + d.name).join(", ") +
        " from " +
        c.restaurant +
        " · ₹" +
        c.total +
        " · " +
        c.eta_minutes +
        " min. " +
        (c.above_budget
          ? "This exceeds your ₹" + u.profile.budget + " budget. "
          : "") +
        (c.requires_second_confirmation
          ? "I’ll ask twice before placing it. "
          : "") +
        "Place this order? Say yes to confirm.",
      "preview",
    );
  }
  const t = text
    .toLowerCase()
    .trim()
    .replace(/[.!?]+$/, "")
    .replace(/biryanis/g, "biryani")
    .replace(/teekha|tikha/g, "spicy")
    .replace(/meetha/g, "dessert")
    .replace(/sasta/g, "cheap");
  try {
    if (/^(yes( please)?|haan|ha|confirm|yes,? place (it|order))$/.test(t)) {
      if (!u.pending)
        return ask("Please preview your cart first. What would you like?");
      const o = call("place_order", {
        confirmation_id: u.pending.confirmation_id,
      });
      if (o.status === "CONFIRM_AGAIN")
        return reply(
          "₹" +
            o.total +
            " is above " +
            (o.total > 2000 ? "₹2,000" : "your default budget") +
            ". Say yes again to confirm this amount.",
          "again",
        );
      return reply(
        "Order placed at " +
          o.restaurant +
          " for ₹" +
          o.total +
          ". I’ll post delivery updates here.",
        "placed",
      );
    }
    u.pending = null;
    if (/^(no|nope|nahi|stop|cancel)$/.test(t))
      return reply("Checkout stopped. Your items are still in the cart.");
    if (/track|status|cancel.*order/.test(t)) {
      if (!u.orders.length) return reply("No orders yet.");
      const o = call(t.includes("cancel") ? "cancel_order" : "track_order", {
        order_id: u.orders[0].order_id,
      });
      return reply(o.restaurant + " · " + o.status.replaceAll("_", " "));
    }
    const c = call("view_cart"),
      last = c.items.at(-1);
    if (/clear|empty cart/.test(t)) {
      for (const d of c.items)
        call("add_to_cart", { dish_id: d.id, quantity: 0 });
      u.filters = {};
      return reply("Cart cleared.");
    }
    if (/preview|checkout|place (my )?order|show (my )?cart/.test(t))
      return last ? preview() : ask("What should I add first?");
    const target =
      c.items.find((d) => t.includes(d.name.toLowerCase().split(" ")[0])) ??
      last;
    if (/remove|delete/.test(t)) {
      if (!target) return ask("Which dish should I remove?");
      return call("add_to_cart", { dish_id: target.id, quantity: 0 }).total
        ? preview()
        : reply("Cart cleared.");
    }
    if (
      /make (it|that)|change quantity|^(\d+|two|three|do|teen)( please)?$/.test(
        t,
      )
    ) {
      if (!last)
        return ask("Which dish would you like, and from which cuisine?");
      if (
        last.price * quantity(t) + c.total - last.price * last.quantity >
        (u.filters?.limit ?? Infinity)
      )
        return refuse(
          "That exceeds your requested amount. Try fewer portions.",
        );
      call("add_to_cart", {
        dish_id: last.id,
        set: true,
        quantity: quantity(t),
      });
      return preview();
    }
    const swap = /swap|replace|less spicy|milder|instead/.test(t);
    if (swap && !last) return ask("Which dish should I replace?");
    const usual = /usual|reorder|same as last/.test(t);
    const past = u.orders.find((o) => !o.cancelled)?.items.at(-1);
    if (usual && !past) return ask("No previous order yet. What do you like?");
    const shop = shops.find((r) => t.includes(r.name.toLowerCase()));
    const q = swap
      ? target.quantity
      : usual
        ? past.quantity
        : quantity(
            (shop ? t.replace(shop.name.toLowerCase(), "") : t).replace(
              /(?:under|below|within|₹|budget|rs\.?|max|up to|less than)\s*₹?\s*\d+|\d+\s*(?:ke andar|minutes?|mins?)|[a-z]+ \d+,/g,
              "",
            ),
          );
    const limit = Number(
      t.match(
        /(?:under|below|budget|₹|rs\.?|max|up to|less than)\s*₹?\s*(\d+)(?!\d|\s*min)/,
      )?.[1] ??
        t.match(/(\d+) ke andar/)?.[1] ??
        (last ? u.filters?.limit : undefined) ??
        Infinity,
    );
    const remaining =
      limit - c.total + (swap ? target.quantity * target.price : 0);
    const f = last ? { ...u.filters?.constraints } : {};
    const excluded = allergy.filter((a) =>
      new RegExp(
        "(no |without |allergic to |avoid |free of )[^,.]{0,25}" +
          a.replace("_", "[ _-]") +
          "|" +
          a.replace("_", "[ _-]") +
          "s?[ -]free",
      ).test(t),
    );
    if (/no nuts|nut.free|without nuts/.test(t))
      excluded.push("peanut", "tree_nut");
    f.exclude_allergens = [
      ...new Set([...(f.exclude_allergens ?? []), ...excluded]),
    ];
    if (/\bjain\b/.test(t)) f.diet = "jain";
    else if (
      /\bveg(etarian)?\b/.test(t.replace(/non[ -]?veg/g, "")) &&
      f.diet !== "jain"
    )
      f.diet = "veg";
    const minutes = t.match(/(\d+)\s*min/);
    if (minutes) f.max_eta_minutes = +minutes[1];
    const constraints = { ...f };
    if (Number.isFinite(limit)) f.max_price = Math.floor(remaining / q);
    if (/less spicy|milder|mild|not spicy|kam spicy/.test(t))
      f.max_spice = swap ? target.spice_level - 1 : 2;
    else if (/spicy|hot/.test(t)) f.min_spice = 4;
    const phrase = swap ? t.split(/\b(?:for|with|to)\b/).at(-1) : shop ? t.replace(shop.name.toLowerCase(), "") : t;
    let query = usual
      ? past.name
      : (names.find((n) => phrase.includes(n)) ??
        phrase.match(
          /\b(chicken biryani|paneer|chicken|dosa|prawn|egg|mutton|salad|biryani|rice|noodles|idli|dal|thali|fish|chaat|brownie|paratha|chinese|seafood|dessert|north indian|south indian|healthy|street food)\b/,
        )?.[0]);
    if (swap && phrase === t && /less spicy|milder/.test(t)) query = undefined;
    if (!shop && /\bfrom [\w ]+\d+/.test(t))
      return refuse(
        "That restaurant isn’t listed here. Try another restaurant.",
      );
    if (
      !query &&
      !shop &&
      !swap &&
      !/something (spicy|mild)|lunch|dinner|breakfast|jain|food|recommend|surprise|cheap|kuch|vegetarian|under|light/.test(
        t,
      )
    )
      return ask("What dish or cuisine are you in the mood for?");
    if (query) f.query = query;
    const options = call("search_restaurants", f).restaurants.filter(
      (r) =>
        (!shop || r.id === shop.id) && (!usual || r.id === past.restaurant_id) &&
        (!last ||
          (swap && c.items.length === 1) ||
          r.id === last.restaurant_id),
    );
    if (!options.length)
      return refuse(
        "No matching open kitchen in " +
          u.profile.city +
          " fits your diet, allergies and request. Try another dish or cuisine.",
      );
    const picks = options
      .slice(0, 5)
      .flatMap((r) => call("get_menu", { ...f, restaurant_id: r.id }).dishes)
      .filter((d) => (!swap || d.id !== target.id) && (!usual || d.id === past.id));
    const score = (d) =>
      d.rating -
      d.eta_minutes / 100 -
      d.price * (/cheap/.test(t) ? 0.02 : 0.001) +
      (/light/.test(t) && /salad|idli|sprouts|upma/i.test(d.name) ? 3 : 0);
    const best = picks.sort((a, b) => score(b) - score(a))[0];
    if (!best)
      return refuse(
        "I couldn’t find a matching alternative. Your cart hasn’t changed.",
      );
    call("add_to_cart", {
      dish_id: best.id,
      quantity: q,
      ...(swap && { replace_id: target.id }),
    });
    u.filters = { constraints, ...(Number.isFinite(limit) && { limit }) };
    return preview();
  } catch (e) {
    return refuse(
      e.issues ? "Please check the quantity and filters." : e.message,
    );
  }
}
