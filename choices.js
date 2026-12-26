import { cities, recipient, allowed } from "./commerce.js";

// A choice is a quote, never a cart mutation. All prices come from get_menu.
export function findChoices(u, call, filters, quantity, reason, policy) {
  const city = recipient(u).city;
  const choices = [];
  function collect(scope, search, slots, type) {
    const venues = call("search_restaurants", search, scope).restaurants;
    if (reason === "fastest")
      venues.sort((a, b) => a.eta_minutes - b.eta_minutes);
    if (reason === "cheapest") venues.sort((a, b) => a.min_price - b.min_price);
    const all = venues.slice(0, type === "gift" ? 2 : 6).flatMap((r) =>
      call("get_menu", { ...search, restaurant_id: r.id }, scope).dishes.map(
        (d) => ({
          ...d,
          restaurant: r.name,
          city: r.city,
          quantity,
          type,
          total: d.price * quantity,
        }),
      ),
    );
    const value = (d) => d.rating - d.eta_minutes / 100 - d.price / 700;
    const ranking =
      reason === "fastest"
        ? (a, b) => a.eta_minutes - b.eta_minutes
        : reason === "cheapest"
          ? (a, b) => a.price - b.price
          : (a, b) => value(b) - value(a);
    const seen = new Set();
    for (const d of all.sort(ranking)) {
      const key = d.name.split(" (")[0];
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push(d);
      if (seen.size >= slots) break;
    }
  }
  if (reason !== "unavailable") collect(u, filters, 3, "local");
  else {
    const { query, ...base } = filters;
    const ingredient = query?.match(
      /\b(chicken|paneer|mutton|egg|veg)\b/i,
    )?.[0];
    if (ingredient || /dessert/i.test(query ?? "")) {
      collect(
        u,
        { ...base, query: ingredient ?? "Street Food" },
        2,
        "alternative",
      );
    }
    // Only look across cities for catalogue items unavailable locally. Do not relax restrictions.
    if (query && !filters.max_eta_minutes) {
      const [lat, lng] = cities[city];
      const distance = (key) =>
        Math.hypot(cities[key][0] - lat, cities[key][1] - lng);
      for (const other of Object.keys(cities)
        .filter((k) => k !== city)
        .sort((a, b) => distance(a) - distance(b))) {
        if (choices.length >= 4) break;
        collect(
          { ...u, gift: { city: other, address: "City centre" } },
          filters,
          1,
          "gift",
        );
      }
    }
  }
  if (!choices.length) return null;
  u.offer = { choices, policy, expires: Date.now() + 300000 };
  const labels = choices.map(
    (d, i) =>
      i +
      1 +
      ". " +
      d.quantity +
      " × " +
      d.name +
      " · ₹" +
      d.total +
      " · " +
      (d.type === "gift"
        ? "send to " + d.city
        : d.restaurant + " · " + d.eta_minutes + " min"),
  );
  const intro =
    reason === "unavailable"
      ? "No eligible " +
        (filters.query || "match") +
        " in " +
        city +
        ". " +
        (choices.some((d) => d.type === "alternative")
          ? "Local substitutes are different dishes. "
          : "") +
        (choices.some((d) => d.type === "gift")
          ? "Send a gift only if your recipient is in the listed city. "
          : "")
      : "Here are your " + reason + " matches. ";
  const action = choices.every((d) => d.type === "gift")
    ? "Enter a recipient address to continue."
    : "Choose a local option by number.";
  const warning = choices.some((d) => d.total > 2000)
    ? " Totals above ₹2,000 require two confirmations."
    : "";
  return {
    message: intro + action + warning + "\n" + labels.join("\n"),
    kind: "choices",
    choices,
  };
}

export function selectChoice(u, t, call, preview, ask) {
  const selection = t.match(
    /^(?:(?:choose|pick|option|select|take)\s+)?([1-4])$/i,
  );
  const gift = t.match(/^send (\d+) to ([a-z]+) at (.+)$/i);
  if (!selection && !gift) return;
  const offer = u.offer;
  if (!offer && !gift && !/choose|pick|select|option/i.test(t)) return;
  const d = offer?.choices[Number((gift ?? selection)[1]) - 1];
  if (!d || offer.expires < Date.now() || Object.keys(u.cart).length)
    return ask("That quote isn’t available. What should I search for again?");
  if (
    d.type === "gift" &&
    (!gift ||
      gift[2].toLowerCase() !== d.city.toLowerCase() ||
      gift[3].trim().length < 3)
  )
    return ask(
      "Where in " +
        d.city +
        " should this gift go? Type “send " +
        (gift ?? selection)[1] +
        " to " +
        d.city +
        " at <recipient address>”.",
    );
  if (gift && d.type !== "gift")
    return ask("Which gift option would you like?");
  const draft = {
    ...u,
    filters: offer.policy,
    gift: gift ? { city: d.city, address: gift[3].trim().slice(0, 180) } : null,
  };
  call(
    "add_to_cart",
    { dish_id: d.id, restaurant_id: d.restaurant_id, quantity: d.quantity },
    draft,
  );
  Object.assign(u, draft);
  return preview();
}

export function compatible(cart, constraints) {
  return (
    cart.eta_minutes <= (constraints.max_eta_minutes ?? Infinity) &&
    cart.items.every((d) =>
      allowed(d, {
        diet: constraints.diet ?? "nonveg",
        allergens: constraints.exclude_allergens ?? [],
      }),
    )
  );
}
