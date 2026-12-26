import { run, shops, allergy } from "./commerce.js";
import { exact, closest, bundle, recommend } from "./planner.js";
import { findChoices, selectChoice, compatible } from "./choices.js";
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
  function call(name, args = {}, scope = u) {
    const entry = { name, args, city: scope.gift?.city ?? scope.profile.city };
    trace.push(entry);
    const result = run(scope, name, args);
    entry.summary = result.restaurants
      ? result.restaurants.length + " kitchens"
      : result.dishes
        ? result.dishes.length + " eligible dishes"
        : (result.status ?? "₹" + result.total);
    return result;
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
        (u.gift
          ? " · Gift to " + c.destination + ", " + c.delivery_city
          : " · " + c.delivery_city) +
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
  let t = text
    .toLowerCase()
    .trim()
    .replace(/[.!?]+$/, "")
    .replace(/biryanis/g, "biryani")
    .replace(/\b(?:a couple of|a pair of)\b/g, "two")
    .replace(/\bone more of the same\b/g, "add another")
    .replace(
      /\b(?:not more than|no more than|less than|at most|up to|a maximum of)\b/g,
      "under",
    )
    .replace(/\bhalf an hour\b/g, "30 minutes")
    .replace(/\b(?:groundnuts?|moongphali)\b/g, "peanut")
    .replace(
      /\b(?:milk|lactose)\s*(?:allergy|intolerant|free)\b/g,
      "without dairy",
    )
    .replace(
      /\b(?:allergy to|can't have|cannot have|exclude|don't include|hold the)\b/g,
      "without",
    )
    .replace(
      /\b(peanuts?|eggs?|soy|shellfish|dairy|tree nuts?|gluten|nuts?) allergy\b/g,
      "without $1",
    )
    .replace(
      /\b(?:without|no|allergic to|avoid) (?:any )?milk\b/g,
      "without dairy",
    )
    .replace(/\b(biriyani|briyani)\b/g, "biryani")
    .replace(/\b(dosa|idli|thali|brownie|paratha|dessert|roll|salad)s\b/g, "$1")
    .replace(
      /\b(\d+)\s*(?:rupees|rs|inr)\b(?!\s*(?:ke andar|se kam|tak))/g,
      "₹$1",
    )
    .replace(/\b(?:inr|rs\.)\s*/g, "₹")
    .replace(/(\d),(\d{3})/g, "$1$2")
    .replace(/teekha|tikha|teekhi|mirchi/g, "spicy")
    .replace(/meetha|mithai/g, "dessert")
    .replace(/bina (?:moongfali|peanuts?)|moongfali nahi/g, "without peanut")
    .replace(/bina doodh|doodh nahi|without milk|no milk/g, "without dairy")
    .replace(
      /(\d+)\s*(?:rupaye|rupees|rs)?\s*(?:ke andar|se kam|tak)\b/g,
      "under $1",
    )
    .replace(/shakahari|pure veg/g, "vegetarian")
    .replace(/^(?:ise |isko )?do (?:kar do|kardo)$/, "make it two")
    .replace(/kar do|kardo|de do|bata do|chahiye|mujhe|please do/g, "")
    .replace(/(?:do|2) (?:logon|logo|log) ke liye/g, "for two")
    .replace(/^(?:ise |isko )?do (?:karo|karna)$/, "make it two")
    .replace(/^(?:haan|han) (?:ji|karna|order)$/, "haan")
    .trim()
    .replace(/sasta/g, "cheap");
  try {
    const chosen = selectChoice(u, text.trim(), call, preview, ask);
    if (chosen) return chosen;
    if (/^(yes( please)?|haan|ha|confirm|yes,? place (it|order))$/.test(t)) {
      if (u.offer)
        return ask(
          "Which option do you want? Choose its number before confirming.",
        );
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
    const question = u.question?.expires > Date.now() ? u.question : null;
    u.question = null;
    u.pending = null;
    u.offer = null;
    if (/^(no|nope|nahi|stop|cancel)$/.test(t))
      return reply("Checkout stopped. Your items are still in the cart.");
    if (
      /track|status|cancel.*order|where(?:'s| is) (?:my |the )?(?:food|order|delivery)|how long (?:until|till|will)|order kab/.test(
        t,
      )
    ) {
      if (!u.orders.length) return reply("No orders yet.");
      const o = call(t.includes("cancel") ? "cancel_order" : "track_order", {
        order_id: u.orders[0].order_id,
      });
      return reply(o.restaurant + " · " + o.status.replaceAll("_", " "));
    }
    const c = call("view_cart"),
      last = c.items.at(-1);
    const answer = question && exact(t);
    if (answer && c.items.some((d) => d.name.toLowerCase().includes(answer))) {
      if (question.kind === "quantity")
        t = "make it " + question.count + " " + t;
      if (question.kind === "remove") t = "remove " + t;
      if (question.kind === "swap")
        t = "swap " + t + " for " + question.replacement;
    } else if (question?.kind === "replacement" && answer) {
      t = "swap " + question.name + " for " + t;
    }
    if (/clear|empty cart/.test(t)) {
      for (const d of c.items)
        call("add_to_cart", { dish_id: d.id, quantity: 0 });
      u.filters = {};
      return reply("Cart cleared.");
    }
    if (/preview|checkout|place (my )?order|show (my )?cart/.test(t))
      return last ? preview() : ask("What should I add first?");
    const named = exact(t.split(/\b(?:for|with|to)\b/)[0]);
    const target = named
      ? c.items.find((d) => d.name.toLowerCase().includes(named))
      : last;
    if (/remove|delete/.test(t)) {
      if (!target || (!named && c.items.length > 1)) {
        if (last) u.question = { kind: "remove", expires: Date.now() + 300000 };
        return ask("Which dish should I remove?");
      }
      return call("add_to_cart", { dish_id: target.id, quantity: 0 }).total
        ? preview()
        : reply("Cart cleared.");
    }
    if (
      /make (it|that) (?:\d+|one|two|three|four|five|ten)|change quantity|^(\d+|two|three|do|teen)( please)?$|^(add another|double it)$/.test(
        t,
      )
    ) {
      const count =
        t === "add another"
          ? (last?.quantity ?? 0) + 1
          : t === "double it"
            ? (last?.quantity ?? 1) * 2
            : quantity(t);
      if (!count || count > 99)
        return ask("How many portions would you like, from 1 to 99?");
      if (!last) {
        u.question = { kind: "newDish", count, expires: Date.now() + 300000 };
        return ask("Which dish would you like " + count + " portions of?");
      }
      if (!target || (!named && c.items.length > 1)) {
        u.question = { kind: "quantity", count, expires: Date.now() + 300000 };
        return ask(
          "Which cart item should I change to " + count + " portions?",
        );
      }
      if (
        target.price * count + c.total - target.price * target.quantity >
        (u.filters?.limit ?? Infinity)
      )
        return refuse(
          "That exceeds your requested amount. Try fewer portions.",
        );
      call("add_to_cart", {
        dish_id: target.id,
        set: true,
        quantity: count,
      });
      return preview();
    }
    const swap =
      /swap|replace|instead/.test(t) ||
      (!!last && /less spicy|milder|kam spicy/.test(t));
    if (swap && (!target || (!named && c.items.length > 1))) {
      if (last)
        u.question = {
          kind: "swap",
          replacement: t.split(/\b(?:for|with|to)\b/).at(-1),
          expires: Date.now() + 300000,
        };
      return ask("Which dish should I replace?");
    }
    const usual = /usual|reorder|same as last/.test(t);
    const past = u.orders
      .find((o) => !o.cancelled && o.delivery_city === u.profile.city)
      ?.items.at(-1);
    if (usual && !past) return ask("No previous order yet. What do you like?");
    const shop = shops.find((r) =>
      new RegExp(r.name.toLowerCase() + "\\b").test(t),
    );
    const previous = question?.kind === "choice" ? question.policy : null;
    const quantityText = (shop ? t.replace(shop.name.toLowerCase(), "") : t)
      .replace(/\d(?:\.\d)?\+?\s*(?:stars?|rated|rating)/g, "")
      .replace(
        /(?:under|below|within|₹|budget|rs\.?|max|up to|less than)\s*₹?\s*\d+|\d+\s*(?:ke andar|minutes?|mins?)|[a-z]+ \d+,/g,
        "",
      );
    const q = swap
      ? target.quantity
      : usual
        ? past.quantity
        : (question?.kind === "newDish" || previous) &&
            !/\b(?:one|two|three|four|five|ten|ek|do|teen|\d+)\b/.test(
              quantityText,
            )
          ? question.count
          : quantity(quantityText);
    const limit = Math.min(
      last ? (u.filters?.limit ?? Infinity) : Infinity,
      previous?.limit ?? Infinity,
      Number(
        t.match(
          /(?:under|below|within|budget|₹|rs\.?|max|up to|less than)\s*₹?\s*(\d+)(?!\d|\s*min)/,
        )?.[1] ??
          t.match(/(\d+) ke andar/)?.[1] ??
          (last ? u.filters?.limit : undefined) ??
          Infinity,
      ),
    );
    const remaining =
      limit - c.total + (swap ? target.quantity * target.price : 0);
    const f = { ...u.filters?.constraints, ...previous?.constraints };
    const excluded = allergy.filter((a) =>
      new RegExp(
        "(no |without |allergic to |avoid |free of )[^,.]{0,25}" +
          a.replace("_", "[ _-]") +
          "|" +
          a.replace("_", "[ _-]") +
          "s?[ -]free",
      ).test(t),
    );
    if (
      /\b(?:no|without|allergic to|avoid) (?:any )?nuts?\b|\bnuts?[ -]free\b/.test(
        t,
      )
    )
      excluded.push("peanut", "tree_nut");
    if (
      /\b(?:no|without|allergic to|avoid) (?:cashews?|almonds?|walnuts?|pistachios?)\b/.test(
        t,
      )
    )
      excluded.push("tree_nut");
    if (/\b(?:no|without|allergic to|avoid) (?:prawns?|shrimp|crab)\b/.test(t))
      excluded.push("shellfish");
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
    if (minutes)
      f.max_eta_minutes = Math.min(f.max_eta_minutes ?? Infinity, +minutes[1]);
    const constraints = { ...f };
    if (!swap && !compatible(c, constraints))
      return refuse(
        "Your existing cart conflicts with the new restrictions. Please remove those items first.",
      );
    const policy = { constraints, ...(Number.isFinite(limit) && { limit }) };
    const alternatives = t
      .split(/\s+(?:or|ya)\s+/)
      .map(exact)
      .filter(Boolean);
    if (new Set(alternatives).size > 1) {
      u.question = {
        kind: "choice",
        count: q,
        policy,
        expires: Date.now() + 300000,
      };
      return ask(
        "Which would you prefer, " +
          [...new Set(alternatives)].join(" or ") +
          "?",
      );
    }
    if (
      /\b(?:pizza|burgers?|pasta|sushi|tacos?|ramen|shawarma|sandwich|mom[o]s?|ice cream)\b/.test(
        t,
      )
    )
      return refuse(
        "I can’t find that dish in this catalogue. Try Explore menus to see available choices.",
      );
    if (!q || q > 99)
      return ask("How many portions would you like, from 1 to 99?");
    if (
      /\bnon[ -]?veg(etarian)?\b/.test(t) &&
      !/\b(no|without|avoid) non[ -]?veg/.test(t)
    ) {
      if (u.profile.diet !== "nonveg" || f.diet)
        return refuse(
          "Your diet excludes non-vegetarian dishes. Would you like a vegetarian option?",
        );
      f.veg_type = "nonveg";
    }
    if (/\b(no|without|avoid) non[ -]?veg/.test(t)) f.veg = true;
    if (
      (/lunch|breakfast|dinner|meal/.test(t) ||
        (swap &&
          !/chikki|jamun|rasmalai|custard|brownie/i.test(target.name))) &&
      !/dessert|sweet|jamun|rasmalai|chikki|custard|brownie/.test(t)
    )
      f.savoury = true;
    const stars = t.match(/\b([1-5](?:\.\d)?)\+?\s*(?:stars?|rated|rating)/);
    if (stars) f.min_rating = +stars[1];
    if (Number.isFinite(limit)) f.max_price = Math.floor(remaining / q);
    if (/less spicy|milder|mild|not spicy|kam spicy/.test(t))
      f.max_spice = swap ? target.spice_level - 1 : 2;
    else if (/spicy|hot/.test(t)) f.min_spice = 4;
    const phrase = swap
      ? t.split(/\b(?:for|with|to)\b/).at(-1)
      : shop
        ? t.replace(shop.name.toLowerCase(), "")
        : t;
    const positive = phrase
      .replace(
        /\b(?:no|without|avoid|allergic to) (?:eggs?|peanuts?|tree nuts?|dairy|soy|gluten|shellfish)\b/g,
        "",
      )
      .replace(/\begg[ -]free\b/g, "");
    let query = usual ? past.name : exact(positive);
    if (swap && phrase === t && /less spicy|milder/.test(t)) query = undefined;
    if (
      swap &&
      !query &&
      !/less spicy|milder|kam spicy|something else|anything else/.test(t)
    ) {
      u.question = {
        kind: "replacement",
        name: target.name.toLowerCase(),
        expires: Date.now() + 300000,
      };
      return ask("What should I replace " + target.name + " with?");
    }
    if (!shop && /\bfrom [\w ]+\d+/.test(t))
      return refuse(
        "That restaurant isn’t listed here. Try another restaurant.",
      );
    const browse =
      /\b(compare|show me|suggest|options|fastest|cheapest|top rated|dikhao|batao)\b/.test(
        t,
      );
    if (!swap && !usual) {
      const parts = positive
        .split(/\s+(?:and|plus|aur|with)\s+|[,+]/)
        .map((s) => ({
          name: exact(s),
          quantity: quantity(
            s.replace(
              /(?:under|below|within|₹|budget|rs\.?|max|up to|less than)\s*₹?\s*\d+|\d+\s*min/g,
              "",
            ),
          ),
        }))
        .filter((x) => x.name);
      if (parts.length > 1) {
        if (
          browse ||
          parts.length > 5 ||
          parts.some((x) => !x.quantity || x.quantity > 99)
        )
          return ask("Which single dish should I look up first?");
        return bundle(u, call, parts, policy, f, shop, preview, refuse);
      }
    }
    if (!query && !last && !shop && !browse) {
      const guess = closest(positive);
      if (guess) {
        const suggestions = findChoices(
          u,
          call,
          { ...f, query: guess },
          q,
          "closest",
          policy,
        );
        if (suggestions)
          return {
            ...suggestions,
            trace,
            message: "Did you mean " + guess + "? " + suggestions.message,
          };
      }
    }
    if (
      !query &&
      !browse &&
      !shop &&
      !swap &&
      !/spicy|mild|lunch|dinner|breakfast|jain|food|recommend|surprise|cheap|kuch|vegetarian|under|light/.test(
        t,
      )
    ) {
      u.question = {
        kind: "choice",
        count: q,
        policy,
        expires: Date.now() + 300000,
      };
      return ask("What dish or cuisine are you in the mood for?");
    }
    if (query) f.query = query;
    const canOffer = !last && !shop && !usual;
    if (browse && canOffer) {
      const choices = findChoices(
        u,
        call,
        f,
        q,
        /fastest/.test(t) ? "fastest" : /cheap/.test(t) ? "cheapest" : "top",
        policy,
      );
      if (choices) return { ...choices, trace };
    }
    const options = call("search_restaurants", f).restaurants.filter(
      (r) =>
        (!shop || r.id === shop.id) &&
        (!usual || r.id === past.restaurant_id) &&
        (!last ||
          (swap && c.items.length === 1) ||
          r.id === last.restaurant_id),
    );
    const picks = options
      .slice(0, 5)
      .flatMap((r) => call("get_menu", { ...f, restaurant_id: r.id }).dishes)
      .filter(
        (d) => (!swap || d.id !== target.id) && (!usual || d.id === past.id),
      );
    const score = (d) =>
      d.rating +
      recommend(u, d) -
      d.eta_minutes / 100 -
      d.price * (/cheap/.test(t) ? 0.02 : 0.001) +
      (/light/.test(t) && /salad|idli|sprouts|upma/i.test(d.name) ? 3 : 0);
    const best = picks.sort((a, b) => score(b) - score(a))[0];
    if (!best) {
      if (
        canOffer &&
        query &&
        /biryani|dessert|paneer|chicken|dosa|salad|thali|paratha|brownie|idli/.test(
          query,
        )
      ) {
        const choices = findChoices(u, call, f, q, "unavailable", policy);
        if (choices) return { ...choices, trace };
      }
      return refuse(
        "No matching open kitchen fits your location, diet, allergens and request. Your cart hasn’t changed.",
      );
    }
    if (
      swap &&
      !compatible(
        {
          ...c,
          items: c.items.filter((d) => d.id !== target.id),
          eta_minutes: Math.max(
            0,
            ...c.items
              .filter((d) => d.id !== target.id)
              .map((d) => d.eta_minutes),
          ),
        },
        constraints,
      )
    )
      return refuse(
        "Other items in this cart conflict with those restrictions.",
      );
    call("add_to_cart", {
      dish_id: best.id,
      quantity: q,
      ...(swap && { replace_id: target.id }),
    });
    u.filters = policy;
    return preview();
  } catch (e) {
    return refuse(
      e.issues ? "Please check the quantity and filters." : e.message,
    );
  }
}
