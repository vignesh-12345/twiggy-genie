import assert from "node:assert/strict";
import { base, guest, post, close } from "./harness.js";

// One continuous subscription. No track_order, polling or manual refresh.
const token = await guest({ city: "Bengaluru", diet: "veg", budget: 500 });
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 90000);
try {
  const res = await fetch(base + "/api/events", {
    headers: { Authorization: "Bearer " + token, Accept: "text/event-stream" },
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const chat = (message) => post("chat", { message }, token);
  const preview = await chat("something spicy under 300");
  assert.equal(preview.kind, "preview");
  const placed = await chat("yes");
  assert.equal(placed.kind, "placed");
  const id = placed.state.orders[0].order_id;
  const start = Date.now(),
    seen = [];
  let partial = "";
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const blocks = (partial + chunk).replaceAll("\r\n", "\n").split("\n\n");
    partial = blocks.pop();
    for (const block of blocks) {
      if (!block.startsWith("data: ")) continue;
      const order = JSON.parse(block.slice(6)).orders.find(
        (o) => o.order_id === id,
      );
      if (!order || seen.at(-1) === order.status) continue;
      seen.push(order.status);
      console.log(order.status, Math.round((Date.now() - start) / 1000) + "s");
    }
    if (seen.at(-1) === "DELIVERED") break;
  }
  assert.deepEqual(seen, [
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
  ]);
  console.log("PASS: all five stages received over one SSE connection");
} finally {
  clearTimeout(timeout);
  controller.abort();
  close();
}
