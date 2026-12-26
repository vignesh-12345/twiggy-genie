import { z } from "zod";
import { randomUUID } from "node:crypto";
import restaurants from "./twiggy_genie_v1/restaurants.json" with { type: "json" };
import dishes from "./twiggy_genie_v1/dishes.json" with { type: "json" };

export const cities = {
  Bengaluru: [12.9716, 77.5946],
  Delhi: [28.6139, 77.209],
  Mumbai: [19.076, 72.8777],
  Pune: [18.52, 73.857],
  Hyderabad: [17.385, 78.487],
  Chennai: [13.083, 80.27],
};
const str = z.string(),
  num = z.number(),
  bool = z.boolean(),
  diet = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
export const allergy = [
  "peanut",
  "tree_nut",
  "dairy",
  "egg",
  "soy",
  "gluten",
  "shellfish",
];
const allergens = z.array(z.enum(allergy)).max(7);
export const profile = z
  .object({
    city: z.enum(Object.keys(cities)),
    diet,
    allergens: allergens.default([]),
    budget: num.positive().default(500),
    address: str.max(180).default("City centre"),
    lat: num.min(-90).max(90).optional(),
    lng: num.min(-180).max(180).optional(),
  })
  .refine((p) => (p.lat == null) === (p.lng == null));
const byId = new Map(dishes.map((d) => [d.id, d]));
const shops = restaurants.map(({ description, ...r }) => ({
  ...r,
  menu: dishes.filter((d) => d.restaurant_id === r.id),
}));
const dish = z.object({
  id: str,
  restaurant_id: str,
  name: str,
  veg_type: str,
  jain_friendly: bool,
  spice_level: num,
  allergens,
  price: num,
  prep_minutes: num,
  rating: num,
  eta_minutes: num,
});
const shop = z.object({
  id: str,
  name: str,
  city: str,
  cuisine: str,
  rating: num,
  is_open: bool,
  price_band: num,
  eta_minutes: num,
  min_price: num,
});
const line = dish.extend({ quantity: num });
const basket = {
  delivery_city: str,
  destination: str,
  items: z.array(line),
  total: num,
  eta_minutes: num,
  restaurant: str,
  above_budget: bool,
};
const order = { ...basket, order_id: str, status: str, created_at: num };
const filters = {
  query: str.optional(),
  cuisine: str.optional(),
  city: str.optional(),
  veg: bool.optional(),
  veg_type: z.enum(["veg", "egg", "nonveg"]).optional(),
  savoury: bool.optional(),
  diet: diet.optional(),
  exclude_allergens: allergens.optional(),
  min_rating: num.optional(),
  max_price: num.optional(),
  max_eta_minutes: num.optional(),
  min_spice: num.optional(),
  max_spice: num.optional(),
};
const rid = { restaurant_id: str },
  oid = { order_id: str };
export const specs = {
  search_restaurants: [
    "Find open, compatible restaurants. Prices in INR, rating applies to restaurant.",
    filters,
    { restaurants: z.array(shop) },
  ],
  get_menu: [
    "List compatible dishes at a restaurant with delivery times.",
    { ...filters, ...rid },
    { restaurant: shop, dishes: z.array(dish) },
  ],
  add_to_cart: [
    "Add quantity. Use set=true to replace quantity, zero to remove, or replace_id for atomic swap.",
    {
      dish_id: str,
      restaurant_id: str.optional(),
      quantity: num.int().min(0).max(99).default(1),
      set: bool.optional(),
      replace_id: str.optional(),
    },
    basket,
  ],
  view_cart: ["Read current cart.", {}, basket],
  preview_order: [
    "Preview total. Show to user and wait for explicit yes. Above budget or INR 2000 requires a second yes.",
    {},
    {
      ...basket,
      confirmation_id: str,
      expires_at: num,
      requires_second_confirmation: bool,
    },
  ],
  place_order: [
    "Only after yes. If prompted again, wait for another yes then call with returned new confirmation_id.",
    { confirmation_id: str.min(1) },
    {
      ...basket,
      order_id: str.optional(),
      status: str,
      created_at: num.optional(),
      confirmation_id: str.optional(),
      requires_second_confirmation: bool.optional(),
    },
  ],
  track_order: ["Get simulated delivery status.", oid, order],
  cancel_order: ["Cancel before dispatch.", oid, order],
};
export function allowed(d, p) {
  return (
    (p.diet === "nonveg" ||
      d.veg_type === "veg" ||
      (p.diet === "eggetarian" && d.veg_type === "egg")) &&
    (p.diet !== "jain" || d.jain_friendly) &&
    !d.allergens.some((a) => p.allergens.includes(a))
  );
}
// Gift destinations are order-scoped. The saved address never migrates to another city.
export function recipient(u) {
  if (!u.gift) return u.profile;
  const { lat, lng, ...p } = u.profile;
  return { ...p, city: u.gift.city, address: u.gift.address };
}
export function resetCart(u) {
  u.cart = {};
  u.filters = {};
  u.pending = null;
  u.gift = null;
  u.offer = null;
  u.group = null;
  u.question = null;
}
function eta(r, d, p) {
  const [lat, lng] = cities[p.city],
    rad = Math.PI / 180;
  const km =
    111.2 *
    Math.hypot(
      r.lat - (p.lat ?? lat),
      (r.lng - (p.lng ?? lng)) * Math.cos(lat * rad),
    );
  return d.prep_minutes + Math.ceil(km * 3);
}
function check(ok, message) {
  if (!ok) throw Error(message);
}
function validate(d, p) {
  check(d, "Unknown dish");
  const r = shops.find((s) => s.id === d.restaurant_id);
  check(r.is_open, "Restaurant closed");
  check(r.city === p.city, "Outside delivery city");
  check(allowed(d, p), "Blocked by diet or allergen settings");
  return r;
}
export function cart(u) {
  const p = recipient(u);
  let restaurant = "";
  const items = Object.entries(u.cart).map(([id, quantity]) => {
    const d = byId.get(id),
      r = validate(d, p);
    restaurant = r.name;
    return { ...d, quantity, eta_minutes: eta(r, d, p) };
  });
  const total = items.reduce((s, d) => s + d.price * d.quantity, 0);
  return {
    delivery_city: p.city,
    destination: p.address,
    items,
    total,
    restaurant,
    eta_minutes: Math.max(0, ...items.map((d) => d.eta_minutes)),
    above_budget: total > u.profile.budget,
  };
}
export function status(o) {
  return o.cancelled
    ? "CANCELLED"
    : ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"][
        Math.min(4, Math.floor((Date.now() - o.created_at) / 15000))
      ];
}
export function run(u, name, args = {}) {
  check(Object.hasOwn(specs, name), "Unknown tool");
  const a = z.object(specs[name][1]).strict().parse(args),
    p = recipient(u);
  if (name === "search_restaurants" || name === "get_menu") {
    const results = [];
    for (const { menu, ...r } of shops) {
      if (
        r.city !== p.city ||
        !r.is_open ||
        (a.city && a.city.toLowerCase() !== r.city.toLowerCase()) ||
        (a.restaurant_id && a.restaurant_id !== r.id) ||
        r.rating < (a.min_rating ?? 0) ||
        !r.cuisine.toLowerCase().includes(a.cuisine?.toLowerCase() ?? "")
      )
        continue;
      const matches = menu
        .filter(
          (d) =>
            allowed(d, p) &&
            allowed(d, {
              diet: a.diet ?? "nonveg",
              allergens: a.exclude_allergens ?? [],
            }) &&
            (!a.veg || d.veg_type === "veg") &&
            (!a.veg_type || d.veg_type === a.veg_type) &&
            (!a.savoury || r.cuisine !== "Desserts") &&
            d.price <= (a.max_price ?? Infinity) &&
            d.spice_level >= (a.min_spice ?? 1) &&
            d.spice_level <= (a.max_spice ?? 5) &&
            [r.cuisine, d.name, ...(a.restaurant_id ? [] : [r.name])].some(
              (s) => s.toLowerCase().includes(a.query?.toLowerCase() ?? ""),
            ),
        )
        .map((d) => ({ ...d, eta_minutes: eta(r, d, p) }))
        .filter((d) => d.eta_minutes <= (a.max_eta_minutes ?? Infinity));
      const restaurant = {
        ...r,
        eta_minutes: matches.length
          ? Math.min(...matches.map((d) => d.eta_minutes))
          : 0,
        min_price: matches.length
          ? Math.min(...matches.map((d) => d.price))
          : 0,
      };
      if (a.restaurant_id) return { restaurant, dishes: matches };
      if (matches.length) results.push(restaurant);
    }
    check(!a.restaurant_id, "Restaurant closed, unknown or outside your city");
    return { restaurants: results.sort((a, b) => b.rating - a.rating) };
  }
  if (name === "add_to_cart") {
    const d = byId.get(a.dish_id),
      r = validate(d, p),
      next = { ...u.cart };
    check(!a.restaurant_id || r.id === a.restaurant_id, "Wrong restaurant");
    if (a.replace_id) {
      check(Object.hasOwn(next, a.replace_id), "Item missing");
      delete next[a.replace_id];
    }
    if (!a.quantity) delete next[d.id];
    else {
      check(
        Object.keys(next).every((id) => byId.get(id).restaurant_id === r.id),
        "Finish or clear the current restaurant first",
      );
      next[d.id] = (a.set ? 0 : (next[d.id] ?? 0)) + a.quantity;
      check(next[d.id] <= 99, "Maximum 99 per dish");
    }
    if (Object.keys(next).length) {
      const proposed = cart({ ...u, cart: next });
      const constraints = u.filters?.constraints ?? {};
      if (a.quantity) {
        check(
          proposed.total <= (u.filters?.limit ?? Infinity),
          "That exceeds your requested total. Clear the cart to start a new request.",
        );
        check(
          proposed.items.every((item) =>
            allowed(item, {
              diet: constraints.diet ?? "nonveg",
              allergens: constraints.exclude_allergens ?? [],
            }),
          ),
          "This conflicts with your chat restrictions.",
        );
        check(
          proposed.eta_minutes <= (constraints.max_eta_minutes ?? Infinity),
          "That exceeds the requested delivery time.",
        );
      }
      if (u.group && proposed.items[0].restaurant_id !== u.group.restaurant_id)
        u.group = null;
      u.cart = next;
    } else resetCart(u);
    u.offer = null;
    u.question = null;
    u.pending = null;
  }
  const c = cart(u);
  if (name === "view_cart" || name === "add_to_cart") return c;
  if (name === "preview_order") {
    check(c.total, "Your cart is empty");
    u.question = null;
    u.pending = {
      confirmation_id: randomUUID(),
      expires_at: Date.now() + 300000,
      requires_second_confirmation: c.total > 2000 || c.above_budget,
    };
    return { ...c, ...u.pending };
  }
  if (name === "place_order") {
    const t = u.pending;
    check(
      t &&
        t.confirmation_id === a.confirmation_id &&
        t.expires_at > Date.now() &&
        c.total,
      "Invalid or expired confirmation. Preview again.",
    );
    if (t.requires_second_confirmation) {
      t.confirmation_id = randomUUID();
      t.requires_second_confirmation = false;
      return {
        ...c,
        status: "CONFIRM_AGAIN",
        confirmation_id: t.confirmation_id,
        requires_second_confirmation: true,
      };
    }
    const o = { ...c, order_id: randomUUID(), created_at: Date.now() };
    u.orders.unshift(o);
    resetCart(u);
    return { ...o, status: status(o) };
  }
  const o = u.orders.find((x) => x.order_id === a.order_id);
  check(o, "Order not found");
  if (name === "cancel_order") {
    check(
      !["OUT_FOR_DELIVERY", "DELIVERED"].includes(status(o)),
      "Too late to cancel",
    );
    o.cancelled = true;
  }
  return { ...o, status: status(o) };
}
export { shops, dishes };
