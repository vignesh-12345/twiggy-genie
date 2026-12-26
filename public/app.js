const $ = (id) => document.getElementById(id);
const form = $("settings"),
  fields = form.elements;
let token = localStorage.token,
  mode,
  state,
  busy = false,
  speak = false;
function el(parent, tag, text, cls) {
  const node = document.createElement(tag);
  node.textContent = text ?? "";
  node.className = cls || "";
  parent.append(node);
  return node;
}
function button(parent, label, action, cls) {
  const b = el(parent, "button", label, cls);
  b.onclick = action;
  return b;
}
async function api(
  path,
  body,
  method = body ? "POST" : "GET",
  stream = false,
  signal,
) {
  const r = await fetch("/api/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: stream ? "text/event-stream" : "application/json",
    },
    signal,
    cache: "no-store",
    body: method === "GET" ? undefined : JSON.stringify(body),
  });
  if (!r.ok)
    throw Error(
      (await r.json().catch(() => ({}))).error ||
        "Request failed. Please retry.",
    );
  return stream ? r : r.json();
}
async function events(r, handle, heartbeat = () => {}) {
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    heartbeat();
    buffer = (buffer + value).replaceAll("\r\n", "\n");
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop();
    for (const s of blocks)
      if (s.startsWith("data: ")) handle(JSON.parse(s.slice(6)));
  }
}
function message(text, cls = "") {
  $("welcome").hidden = true;
  const m = el($("feed"), "div", text, "msg " + cls);
  $("feed").scrollTop = $("feed").scrollHeight;
  return m;
}
const stages = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];
const labels = [
  "Placed",
  "Accepted",
  "Preparing",
  "Out for delivery",
  "Delivered",
];
const activeOrder = (o) =>
  stages.includes(o.status) && o.status !== "DELIVERED";
function trackDelivery(s) {
  const panel = $("tracker");
  const order = s.orders.find(activeOrder) ?? s.orders[0];
  panel.hidden =
    !order ||
    order.status === "CANCELLED" ||
    (!activeOrder(order) && s.cart.total > 0);
  if (panel.hidden) return;
  const index = stages.indexOf(order.status);
  panel.replaceChildren();
  const header = el(panel, "div", "", "row");
  el(header, "b", order.restaurant + " · " + labels[index]);
  el(
    header,
    "small",
    activeOrder(order) ? "Demo · 15s per stage" : "Delivery complete",
  );
  const line = el(panel, "ol");
  labels.forEach((label, i) => {
    const item = el(line, "li", label, i <= index ? "done" : "");
    if (i === index && activeOrder(order))
      item.setAttribute("aria-current", "step");
  });
}
function render(s) {
  if (state?.snapshot > s.snapshot) return;
  if (
    state &&
    JSON.stringify({ ...state, snapshot: 0 }) ===
      JSON.stringify({ ...s, snapshot: 0 })
  ) {
    state = s;
    return;
  }
  const p = s.profile,
    c = s.cart,
    b = $("basket");
  if (
    state &&
    state.sharing &&
    s.sharing?.contributions.length > state.sharing.contributions.length
  ) {
    const added = s.sharing.contributions.at(-1);
    message(
      added.nickname +
        " added " +
        added.quantity +
        " × " +
        added.name +
        ". Review the updated total before checkout.",
    );
  }
  if (state)
    for (const o of s.orders) {
      const old = state.orders.find((a) => a.order_id === o.order_id);
      if (!old || old.status === o.status) continue;
      if (o.status === "CANCELLED") {
        message(o.restaurant + " · Cancelled");
        continue;
      }
      // Reconstruct missed stages from the confirmed server state after a tab sleeps.
      for (
        let i = stages.indexOf(old.status) + 1;
        i <= stages.indexOf(o.status);
        i++
      ) {
        message(o.restaurant + " · " + labels[i], "delivery");
      }
    }
  state = s;
  trackDelivery(s);
  $("locationBtn").textContent = p.city + " ▾";
  $("account").textContent = localStorage.member ? "Profile" : "Sign in";
  $("prefs").textContent =
    {
      veg: "Vegetarian",
      jain: "Jain",
      nonveg: "Non-vegetarian",
      eggetarian: "Eggetarian",
    }[p.diet] +
    " · ₹" +
    p.budget +
    " budget · " +
    (p.allergens.length ? "Avoid " + p.allergens.join(", ") : "No exclusions");
  const count = c.items.reduce((a, d) => a + d.quantity, 0);
  $("count").textContent = count + (count === 1 ? " item" : " items");
  b.replaceChildren();
  if (!c.total)
    b.innerHTML =
      '<div class="empty"><svg width="84" height="84" viewBox="0 0 84 84"><circle cx="42" cy="42" r="42" fill="#f6f4eb"/><g stroke="#667862" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" fill="none"><path d="M20 35h44l-6 24H26zM27 35l9-13M57 35l-9-13M35 43l1 8M49 43l-1 8M42 43v8"/></g></svg><b>Your cart is empty</b><p>Ask Genie to find your first dish.</p></div>';
  else {
    el(b, "b", c.restaurant);
    el(b, "div", c.delivery_city + " · " + c.destination, "muted");
    for (const d of c.items) {
      const div = el(b, "div", "", "item");
      el(div, "div", d.name);
      el(
        div,
        "small",
        "Spice " +
          d.spice_level +
          "/5 · " +
          (d.allergens.join(", ") || "No listed allergens"),
      );
      const row = el(div, "div", "", "row");
      for (const delta of [-1, 1]) {
        if (delta === 1) el(row, "span", d.quantity);
        button(row, delta === 1 ? "+" : "−", async () => {
          if (busy) return;
          try {
            await api("tools/add_to_cart", {
              dish_id: d.id,
              set: true,
              quantity: d.quantity + delta,
            });
            render(await api("state"));
          } catch (e) {
            message(e.message);
          }
        });
      }
      el(row, "b", "₹" + d.price * d.quantity);
    }
    el(b, "b", "Total ₹" + c.total + " · " + c.eta_minutes + " min");
    const meter = el(b, "progress", "", "budget");
    const cap = Math.min(p.budget, s.filters?.limit ?? Infinity);
    meter.max = cap;
    meter.value = c.total;
    el(
      b,
      "small",
      c.above_budget
        ? "₹" + (c.total - p.budget) + " over budget · confirm twice"
        : "₹" + (cap - c.total) + " left in budget",
      c.above_budget ? "warning" : "",
    );
    button(
      b,
      s.pending ? "Yes, confirm" : "Review order",
      () => send(s.pending ? "yes" : "preview"),
      "primary",
    );
    button(b, "Clear cart", () => send("clear cart"));
  }
  showGroup(s);
  const h = $("history");
  h.replaceChildren();
  for (const o of s.orders.slice(0, 3)) {
    el(h, "h3", o.restaurant + " · ₹" + o.total, "rule");
    el(h, "small", o.status.replaceAll("_", " "));
    if (o.status !== "CANCELLED") {
      const bar = el(h, "progress", "", "trip");
      bar.max = 5;
      bar.value =
        1 +
        [
          "PLACED",
          "ACCEPTED",
          "PREPARING",
          "OUT_FOR_DELIVERY",
          "DELIVERED",
        ].indexOf(o.status);
    }
    const receipt = el(h, "details");
    el(receipt, "summary", "Receipt · " + o.delivery_city);
    for (const d of o.items)
      el(
        receipt,
        "div",
        d.quantity + " × " + d.name + " · ₹" + d.price * d.quantity,
      );
    el(
      receipt,
      "small",
      "Order " + o.order_id.slice(0, 8) + " · " + o.destination,
    );
    if (
      o === s.orders[0] &&
      ["PLACED", "ACCEPTED", "PREPARING"].includes(o.status)
    )
      button(h, "Cancel order", () => send("cancel order"));
  }
  const suggestions = $("suggest");
  suggestions.replaceChildren();
  const hour = Number(
    new Date().toLocaleString("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      hourCycle: "h23",
    }),
  );
  const meal =
    hour < 11
      ? "Light breakfast"
      : hour < 16
        ? "Light lunch"
        : "Vegetarian dinner";
  for (const [label, q] of [
    ["🌶️  Spicy under ₹300", "Something spicy under ₹300"],
    ["🥗  " + meal, meal],
    ["Mumbai", "Hyderabad", "Chennai"].includes(p.city)
      ? ["🍚  Biryani for two", "Biryani for two"]
      : ["🍲  Paneer for two", "Paneer for two"],
    ["Mumbai", "Hyderabad", "Chennai"].includes(p.city)
      ? ["🥞  Masala dosa", "Masala dosa"]
      : ["🍮  Dessert under ₹150", "Dessert under ₹150"],
  ])
    button(suggestions, label, () => send(q));
  if (s.orders.length) button(suggestions, "My usual", () => send("my usual"));
  button(suggestions, "Compare quick meals →", () =>
    send("Show me the fastest options under ₹" + p.budget),
  );
}
async function send(q) {
  if (busy || !state || !q.trim()) return;
  busy = true;
  document.querySelectorAll("#feed button").forEach((b) => {
    if (!b.closest("#welcome")) b.disabled = true;
  });
  $("prompt").value = "";
  message(q, "user");
  const box = message(""),
    trace = el(box, "details", "", "trace"),
    summary = el(trace, "summary", "Thinking…"),
    answer = el(box, "div", "");
  let count = 0;
  try {
    await events(
      await api(
        "chat",
        { message: q, previewVersion: state.previewVersion },
        "POST",
        true,
      ),
      (e) => {
        if (e.tool) {
          count++;
          summary.textContent =
            count + (count === 1 ? " tool call" : " tool calls");
          el(
            trace,
            "div",
            e.tool.name +
              " · " +
              e.tool.city +
              " · " +
              e.tool.summary +
              " " +
              JSON.stringify(e.tool.args, (k, v) =>
                k === "confirmation_id" ? "[private]" : v,
              ),
          );
        }
        if (e.chunk) answer.textContent += e.chunk;
        if (e.state) {
          trace.hidden = !count;
          render(e.state);
          if (e.choices) {
            answer.textContent = answer.textContent.split(/\s1\. /)[0];
            showChoices(box, e.choices);
          }
          if (e.state.pending && ["preview", "again"].includes(e.kind))
            button(
              box,
              e.kind === "again" ? "Yes, confirm amount" : "Yes, place order",
              () => {
                if (
                  state.pending &&
                  state.previewVersion === e.state.previewVersion &&
                  JSON.stringify(state.cart) === JSON.stringify(e.state.cart)
                )
                  send("yes");
                else send("preview");
              },
              "primary",
            );
          if (speak)
            speechSynthesis.speak(
              new SpeechSynthesisUtterance(answer.textContent),
            );
        }
        $("feed").scrollTop = $("feed").scrollHeight;
      },
    );
  } catch (e) {
    box.textContent = e.message;
    if (e.message === "Sign in again") await refreshState();
  } finally {
    busy = false;
    if (queued) {
      render(queued);
      queued = null;
    }
  }
}
$("compose").onsubmit = (e) => {
  e.preventDefault();
  send($("prompt").value);
};
for (const city of [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Chennai",
  "Pune",
  "Hyderabad",
])
  fields.city.add(new Option(city, city));
for (const a of [
  "peanut",
  "tree_nut",
  "shellfish",
  "soy",
  "egg",
  "gluten",
  "dairy",
]) {
  const label = el($("allergies"), "label", ""),
    input = el(label, "input");
  input.type = "checkbox";
  input.name = "allergens";
  input.value = a;
  label.append(a.replace("_", " "));
}
function openSettings(next) {
  mode = next;
  const login = next === "login",
    edit = next === "edit";
  $("auth").hidden = edit;
  $("profile").hidden = login;
  fields.email.required = fields.password.required = !edit;
  for (const k of ["address", "city", "diet", "budget", "lat", "lng"])
    fields[k].value = state.profile[k] ?? "";
  for (const a of fields.allergens)
    a.checked = state.profile.allergens.includes(a.value);
  $("title").textContent = edit
    ? "Food preferences"
    : login
      ? "Sign in"
      : "Create account";
  $("save").textContent = edit ? "Save preferences" : $("title").textContent;
  $("switch").textContent = login ? "Create account" : "Sign in";
  $("switch").hidden = edit && !!localStorage.member;
  $("logout").hidden = !localStorage.member;
  $("error").textContent = "";
  $("modal").showModal();
}
$("edit").onclick = $("locationBtn").onclick = () => openSettings("edit");
$("account").onclick = () =>
  openSettings(localStorage.member ? "edit" : "login");
$("switch").onclick = () => openSettings(mode === "login" ? "signup" : "login");
$("close").onclick = () => $("modal").close();
$("logout").onclick = async () => {
  try {
    await api("logout", {});
  } catch (error) {
    if (error.message !== "Sign in again") throw error;
  }
  delete localStorage.token;
  delete localStorage.member;
  location.reload();
};
form.onsubmit = async (e) => {
  e.preventDefault();
  const data = new FormData(form),
    p = Object.fromEntries(data);
  p.allergens = data.getAll("allergens");
  for (const k of ["budget", "lat", "lng"])
    if (p[k]) p[k] = Number(p[k]);
    else delete p[k];
  try {
    if (mode === "edit") {
      delete p.email;
      delete p.password;
      render(await api("profile", p, "PUT"));
      $("modal").close();
      $("welcome").hidden = false;
      if ($("library").open) await openLibrary(joining);
    } else {
      localStorage.token = (await api(mode, p)).token;
      localStorage.member = "1";
      location.reload();
    }
  } catch (e) {
    $("error").textContent = e.message;
  }
};
for (const k of ["endpoint", "token"])
  $(k).onclick = async () => {
    await navigator.clipboard.writeText(
      k === "token" ? token : location.origin + "/mcp",
    );
    $(k).textContent = "Copied";
  };
const Voice = window.SpeechRecognition || window.webkitSpeechRecognition;
$("voice").hidden = !Voice;
$("sound").hidden = !("speechSynthesis" in window);
$("voice").onclick = () => {
  const v = new Voice();
  v.lang = "en-IN";
  v.onstart = () => {
    $("voice").title = "Listening…";
    $("voice").classList.add("listening");
  };
  v.onend = () => {
    $("voice").title = "Speak";
    $("voice").classList.remove("listening");
  };
  v.onresult = (e) => {
    $("prompt").value = e.results[0][0].transcript;
  };
  v.onerror = () => message("Voice unavailable. Type your request instead.");
  v.start();
};
$("sound").onclick = () => {
  speak = !speak;
  $("sound").textContent = "Read aloud · " + (speak ? "On" : "Off");
};
let queued = null,
  lastFrame = 0,
  liveController,
  polling = false;
function receive(s) {
  if (busy) {
    if (!queued || queued.snapshot < s.snapshot) queued = s;
  } else render(s);
}
async function refreshState() {
  if (polling) return;
  polling = true;
  try {
    receive(
      await api("state", undefined, "GET", false, AbortSignal.timeout(8000)),
    );
    $("syncNotice").hidden = true;
  } catch (e) {
    const notice = $("syncNotice");
    notice.hidden = false;
    // A free host can replace its local database. Never retry a purchase or
    // silently restore a signed-in identity after an invalid session.
    if (
      e.message === "Sign in again" &&
      !localStorage.member &&
      localStorage.token === token
    ) {
      try {
        const fresh = await api("eval/token", state.profile);
        token = localStorage.token = fresh.token;
        const current = await api("state");
        queued = null;
        state = null;
        render(current);
        notice.textContent =
          "Guest session renewed. Check your preferences and start a fresh cart.";
        message(notice.textContent);
        return;
      } catch {
        notice.textContent = "Reconnecting to your guest session…";
        return;
      }
    }
    notice.textContent =
      e.message === "Sign in again"
        ? "Session expired. Please sign in again."
        : "Reconnecting to delivery updates…";
  } finally {
    polling = false;
  }
}
async function start() {
  if (token)
    try {
      render(await api("state"));
    } catch (e) {
      if (e.message !== "Sign in again") throw e;
      token = null;
    }
  if (!token) {
    delete localStorage.member;
    token = localStorage.token = (
      await api("eval/token", { diet: "veg", city: "Bengaluru" })
    ).token;
    render(await api("state"));
  }
  if (inviteCode) await openLibrary(true);
  $("prompt").disabled = false;
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshState();
  });
  window.addEventListener("online", refreshState);
  // The stream is primary. Poll independently while an order is in flight so a
  // buffering proxy or broken stream cannot leave checkout frozen.
  setInterval(() => {
    const stale = Date.now() - lastFrame > 9000;
    if (stale) liveController?.abort();
    if (stale || state.orders.some(activeOrder)) refreshState();
  }, 4000);
  while (true) {
    liveController = new AbortController();
    lastFrame = Date.now();
    try {
      const response = await api(
        "events",
        undefined,
        "GET",
        true,
        liveController.signal,
      );
      await events(response, receive, () => {
        lastFrame = Date.now();
        $("syncNotice").hidden = true;
      });
    } catch (error) {
      if (error.name !== "AbortError")
        console.warn("Delivery stream interrupted", error.message);
    }
    refreshState();
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}
const inviteCode = location.hash.match(/^#join=([a-f0-9]{64})$/)?.[1];
let joining = false,
  entries = [],
  connection = 0;
function showChoices(box, list) {
  const grid = el(box, "div", "", "choices");
  list.forEach((d, i) => {
    const card = el(grid, "div", "", "dish");
    const gift = d.type === "gift";
    el(
      card,
      "small",
      (gift ? "GIFT · " : d.type === "alternative" ? "SUBSTITUTE · " : "") +
        d.city,
    );
    el(card, "b", d.quantity + " × " + d.name);
    el(card, "div", d.restaurant + " · ★ " + d.rating);
    el(
      card,
      "small",
      "₹" +
        d.total +
        " · " +
        d.eta_minutes +
        " min · " +
        (d.allergens.join(", ") || "No listed allergens"),
    );
    button(
      card,
      gift ? "Send to " + d.city : "Choose " + (i + 1),
      () => {
        if (!gift) return send("Choose " + (i + 1));
        $("giftTitle").textContent = "Send to " + d.city;
        $("giftNote").textContent =
          d.quantity +
          " × " +
          d.name +
          " for ₹" +
          d.total +
          ". This changes delivery for this order only.";
        $("recipient").value = "";
        $("sendGift").onsubmit = (e) => {
          e.preventDefault();
          $("gift").close();
          send(
            "send " +
              (i + 1) +
              " to " +
              d.city +
              " at " +
              $("recipient").value.trim(),
          );
        };
        $("gift").showModal();
      },
      "pick",
    );
  });
}
$("closeGift").onclick = () => $("gift").close();
function showGroup(s) {
  const area = $("party");
  area.replaceChildren();
  if (!s.cart.total) return;
  if (s.sharing) {
    el(
      area,
      "b",
      "Group open until " +
        new Date(s.sharing.expires).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
    );
    for (const x of s.sharing.contributions)
      el(
        area,
        "div",
        x.nickname +
          " added " +
          x.quantity +
          " × " +
          x.name +
          " · ₹" +
          x.amount,
      );
    button(area, "Close group", async () => {
      try {
        render(await api("group/end", {}));
      } catch (e) {
        message(e.message);
      }
    });
  }
  button(area, s.sharing ? "New invite" : "＋ Invite friends", () => {
    $("invite").hidden = true;
    $("invite").value = "";
    $("copyInvite").textContent = "Create invitation";
    $("share").showModal();
  });
}
$("closeShare").onclick = () => $("share").close();
$("copyInvite").onclick = async () => {
  const field = $("invite");
  try {
    if (!field.value) {
      const result = await api("group/start", {});
      field.value = location.origin + "/#join=" + result.code;
      field.hidden = false;
      render(await api("state"));
    }
    await navigator.clipboard.writeText(field.value);
    $("copyInvite").textContent = "Link copied · copy again";
  } catch (e) {
    if (field.value) {
      field.select();
      $("copyInvite").textContent = "Select and copy the link above";
    } else $("copyInvite").textContent = e.message;
  }
};
function showShared(data) {
  $("libTitle").textContent = data.restaurant.name;
  $("libNote").textContent =
    "Group order in " +
    data.restaurant.city +
    ". Both food profiles apply. Only the host can check out.";
  $("shared").textContent =
    data.items.map((d) => d.quantity + " × " + d.name).join(", ") +
    " · ₹" +
    data.total;
  entries = data.menu.map((d) => ({
    ...d,
    restaurant: data.restaurant.name,
    cuisine: data.restaurant.cuisine,
  }));
}
async function openLibrary(group = false) {
  joining = group;
  entries = [];
  const round = ++connection;
  $("libTitle").textContent = group
    ? "Group order"
    : "Explore " + state.cart.delivery_city;
  $("libNote").textContent = state.cart.total
    ? "Adding to your current restaurant" +
      (state.filters?.limit
        ? " · ₹" +
          (state.filters.limit - state.cart.total) +
          " left under your requested limit"
        : "")
    : "Menus filtered by your food profile.";
  $("inviteControls").hidden = !group;
  $("lookup").value = "";
  $("results").replaceChildren();
  $("libStatus").textContent = "Checking menus…";
  if (!$("library").open) $("library").showModal();
  try {
    if (group) showShared(await api("group/join", { code: inviteCode }));
    else {
      const { restaurants } = await api("tools/search_restaurants", {});
      const menus = await Promise.all(
        restaurants
          .filter(
            (r) =>
              !state.cart.total || state.cart.items[0].restaurant_id === r.id,
          )
          .map(async (r) => {
            const result = await api("tools/get_menu", {
              restaurant_id: r.id,
              ...state.filters?.constraints,
              ...(state.filters?.limit
                ? { max_price: state.filters.limit - state.cart.total }
                : {}),
            });
            return result.dishes.map((d) => ({
              ...d,
              restaurant: r.name,
              cuisine: r.cuisine,
            }));
          }),
      );
      if (round !== connection) return;
      entries = menus.flat();
    }
    drawMenu();
  } catch (e) {
    $("libStatus").textContent = e.message;
  }
}
function drawMenu() {
  const results = $("results");
  results.replaceChildren();
  const key = $("lookup").value.trim().toLowerCase(),
    sort = $("sort").value;
  const list = entries
    .filter((d) =>
      [d.name, d.restaurant, d.cuisine].join(" ").toLowerCase().includes(key),
    )
    .sort((a, b) =>
      sort === "price"
        ? a.price - b.price
        : sort === "time"
          ? a.eta_minutes - b.eta_minutes
          : b.rating - a.rating,
    );
  $("libStatus").textContent = list.length + " dishes";
  if (!list.length)
    $("libStatus").textContent =
      "No matches within the current restrictions. Try another search or start a new cart.";
  let index = 0;
  function more() {
    for (const d of list.slice(index, index + 16)) {
      const row = el(results, "div", "", "dish");
      el(
        row,
        "small",
        d.restaurant + " · ★ " + d.rating + " · " + d.eta_minutes + " min",
      );
      el(row, "b", d.name);
      el(
        row,
        "small",
        d.veg_type +
          " · Spice " +
          d.spice_level +
          "/5 · " +
          (d.allergens.join(", ") || "No listed allergens"),
      );
      const add = button(
        row,
        "Add · ₹" + d.price,
        async () => {
          add.disabled = true;
          try {
            if (joining) {
              const nickname = $("nickname").value.trim() || "Guest";
              showShared(
                await api("group/join", {
                  code: inviteCode,
                  nickname,
                  dish_id: d.id,
                }),
              );
              $("libStatus").textContent = d.name + " added to the shared cart";
            } else {
              await api("tools/add_to_cart", { dish_id: d.id });
              render(await api("state"));
              $("library").close();
              await send("preview");
            }
          } catch (e) {
            $("libStatus").textContent = e.message;
          } finally {
            add.disabled = false;
          }
        },
        "pick",
      );
    }
    index += 16;
    if (index < list.length) {
      const next = button(results, "Show more", () => {
        next.remove();
        more();
      });
    }
  }
  more();
}
$("lookup").oninput = drawMenu;
$("sort").onchange = drawMenu;
$("explore").onclick = () => openLibrary();
$("refresh").onclick = () => openLibrary(true);
$("guestPrefs").onclick = () => openSettings("edit");
$("exitLib").onclick = () => $("library").close();
if (inviteCode)
  button($("prefs").parentElement, "Return to group", () => openLibrary(true));
start().catch((e) => message(e.message));
