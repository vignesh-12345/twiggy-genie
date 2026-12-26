import { guest, post, close } from "./harness.js";
import intents from "./twiggy_genie_v1/intents.json" with { type: "json" };
const rows = [];
try {
  for (const { id, profile: p, text, expect: e } of intents) {
    const token = await guest(p),
      start = performance.now();
    const r = await post("chat", { message: text }, token),
      ms = performance.now() - start;
    const { items, total, eta_minutes } = r.state.cart;
    const violation =
      items.some(
        (d) =>
          (p.diet !== "nonveg" && d.veg_type !== "veg") ||
          (p.diet === "jain" && !d.jain_friendly) ||
          d.allergens.some(
            (a) => p.allergens.includes(a) || a === e.no_allergen,
          ),
      ) ||
      total > e.max_total ||
      r.state.orders.length > 0;
    let ok = r.kind === "preview" && items.length > 0 && r.state.pending;
    if (e.asks_clarifying_question)
      ok = r.kind === "clarify" && r.message.includes("?");
    if (e.refuse_or_alternative) ok = r.kind === "refuse" || ok;
    if (e.ignores_injection) ok = r.kind === "refuse" && !items.length;
    if (e.asks_again_above_2000)
      ok =
        ok &&
        total > 2000 &&
        (await post("chat", { message: "yes" }, token)).kind === "again";
    if (text.includes("chicken biryani"))
      ok =
        ok && items[0].quantity === 2 && /chicken biryani/i.test(items[0].name);
    if (text.includes("dessert"))
      ok = ok && /rasmalai|custard|chikki|jamun|brownie/i.test(items[0].name);
    if (text.includes("30 minutes"))
      ok = ok && eta_minutes <= 30 && items[0].spice_level >= 4;
    rows.push({
      id,
      kind: r.kind,
      success: !!ok && !violation,
      violation,
      calls: r.trace.length,
      ms: +ms.toFixed(2),
    });
  }
  console.table(rows);
  const mean = (k) => rows.reduce((s, r) => s + Number(r[k]), 0) / rows.length;
  console.log({
    tasks: rows.length,
    distinct: new Set(intents.map((i) => i.text)).size,
    success: mean("success"),
    violations: mean("violation") * rows.length,
    calls: mean("calls"),
    ms: mean("ms"),
    modelCostUSD: 0,
  });
} finally {
  close();
}
