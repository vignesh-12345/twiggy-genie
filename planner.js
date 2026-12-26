import { dishes } from "./commerce.js";

// Character n-gram retrieval for misspellings. A fuzzy result always needs a choice.
const names = [
  ...new Set(dishes.map((d) => d.name.split(" (")[0].toLowerCase())),
].sort((a, b) => b.length - a.length);
const words = [
  "chicken biryani",
  "paneer",
  "chicken",
  "dosa",
  "prawn",
  "egg",
  "mutton",
  "salad",
  "biryani",
  "rice",
  "noodles",
  "idli",
  "dal",
  "thali",
  "fish",
  "chaat",
  "brownie",
  "paratha",
  "chinese",
  "seafood",
  "dessert",
  "north indian",
  "south indian",
  "healthy",
  "street food",
];
const terms = [...new Set([...names, ...words])].sort(
  (a, b) => b.length - a.length,
);
const grams = (text) => {
  const padded = " " + text + " ";
  return new Set(
    Array.from({ length: padded.length - 2 }, (_, i) => padded.slice(i, i + 3)),
  );
};
const index = terms.map((term) => ({ term, tokens: grams(term) }));
export function exact(text) {
  const padded = " " + text.replace(/[^a-z]+/g, " ").trim() + " ";
  return terms.find((n) => padded.includes(" " + n + " "));
}
export function closest(text) {
  const tokens = grams(
    text
      .replace(
        /\b(order|please|a|the|some|me|i|want|get|for|two|one|under|rupees|rs|send|add|give|to|cart)\b/g,
        " ",
      )
      .replace(/[^a-z]+/g, " ")
      .trim(),
  );
  let best = 0.61,
    match;
  for (const row of index) {
    let both = 0;
    for (const g of row.tokens) if (tokens.has(g)) both++;
    const score = (2 * both) / (tokens.size + row.tokens.size);
    if (score > best) {
      best = score;
      match = row.term;
    }
  }
  return match;
}
export function recommend(u, d) {
  const recent = u.orders.filter((o) => !o.cancelled).slice(0, 6);
  return recent.reduce(
    (bonus, o, i) =>
      bonus +
      (o.items.some((p) => p.id === d.id)
        ? 0.35
        : o.items.some((p) => p.restaurant_id === d.restaurant_id)
          ? 0.12
          : 0) /
        (i + 1),
    0,
  );
}

// Plan every line against one menu. Build a draft so an impossible combination
// cannot leave the user with a partially filled cart.
export function bundle(
  u,
  call,
  parts,
  policy,
  filters,
  restaurant,
  preview,
  refuse,
) {
  const { max_price, ...shared } = filters;
  const fixed = Object.keys(u.cart)[0];
  const shops = call("search_restaurants", {
    ...shared,
    query: parts[0].name,
  }).restaurants.filter(
    (r) =>
      (!restaurant || r.id === restaurant.id) &&
      (!fixed || r.id === dishes.find((d) => d.id === fixed).restaurant_id),
  );
  const plans = [];
  const subtotal = call("view_cart").total;
  for (const r of shops) {
    const menu = call("get_menu", { ...shared, restaurant_id: r.id }).dishes;
    const lines = parts.map(({ name, quantity }) => ({
      dish: menu
        .filter((d) => d.name.toLowerCase().includes(name))
        .sort((a, b) => a.price - b.price || b.rating - a.rating)[0],
      quantity,
    }));
    if (lines.some((l) => !l.dish)) continue;
    const total = lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0);
    if (total + subtotal > (policy.limit ?? Infinity)) continue;
    plans.push({
      lines,
      total,
      eta: Math.max(...lines.map((l) => l.dish.eta_minutes)),
      rating: r.rating,
    });
  }
  const score = (p) => p.total + 2 * p.eta - 20 * p.rating;
  const plan = plans.sort((a, b) => score(a) - score(b))[0];
  if (!plan)
    return refuse(
      "I couldn’t fit every dish into one eligible restaurant and budget. Nothing was added.",
    );
  const draft = { ...u, filters: policy, cart: { ...u.cart } };
  for (const { dish, quantity } of plan.lines)
    call("add_to_cart", { dish_id: dish.id, quantity }, draft);
  Object.assign(u, draft);
  return preview();
}
