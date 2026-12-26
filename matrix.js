import { run, allergy, shops } from "./commerce.js";
import assert from "node:assert/strict";

// Independent direct-add oracle. No search or client filtering can mask failures.
let accepted = 0,
  blocked = 0;
for (const shop of shops) {
  for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
    for (const a of [null, ...allergy]) {
      const profile = {
        city: shop.city,
        diet,
        allergens: a ? [a] : [],
        budget: 500,
      };
      for (const dish of shop.menu) {
        const ok =
          shop.is_open &&
          (diet === "nonveg" ||
            dish.veg_type === "veg" ||
            (diet === "eggetarian" && dish.veg_type === "egg")) &&
          (diet !== "jain" || dish.jain_friendly) &&
          !dish.allergens.includes(a);
        const u = { profile, cart: {}, orders: [] };
        let result;
        try {
          result = run(u, "add_to_cart", { dish_id: dish.id });
        } catch (e) {
          assert.match(e.message, /Restaurant closed|Blocked by diet/);
          assert.deepEqual(u.cart, {});
        }
        assert.equal(!!result, ok, dish.id + " " + diet + " " + a);
        if (ok) {
          accepted++;
          assert.equal(result.total, dish.price);
        } else blocked++;
      }
    }
  }
}
console.log("PASS: direct cart policy", {
  accepted,
  blocked,
  total: accepted + blocked,
});
