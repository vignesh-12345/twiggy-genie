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
async function api(path, body, method = body ? "POST" : "GET", stream = false) {
  const r = await fetch("/api/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: stream ? "text/event-stream" : "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!r.ok)
    throw Error(
      (await r.json().catch(() => ({}))).error ||
        "Request failed. Please retry.",
    );
  return stream ? r : r.json();
}
async function events(r, handle) {
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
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
function render(s) {
  const p = s.profile,
    c = s.cart,
    b = $("basket");
  if (state)
    for (const o of s.orders) {
      const old = state.orders.find((a) => a.order_id === o.order_id);
      if (old && old.status !== o.status)
        message(o.restaurant + " · " + o.status.replaceAll("_", " "));
    }
  state = s;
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
    button(
      b,
      s.pending ? "Yes, confirm" : "Review order",
      () => send(s.pending ? "yes" : "preview"),
      "primary",
    );
    button(b, "Clear cart", () => send("clear cart"));
  }
  const h = $("history");
  h.replaceChildren();
  for (const o of s.orders.slice(0, 3)) {
    el(h, "h3", o.restaurant + " · ₹" + o.total, "rule");
    el(h, "small", o.status.replaceAll("_", " "));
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
}
async function send(q) {
  if (busy || !q.trim()) return;
  busy = true;
  document.querySelectorAll("#feed .primary").forEach(b => b.disabled = true);
  $("prompt").value = "";
  message(q, "user");
  const box = message(""),
    trace = el(box, "details", "", "trace"),
    summary = el(trace, "summary", "Thinking…"),
    answer = el(box, "div", "");
  let count = 0;
  try {
    await events(await api("chat", { message: q }, "POST", true), (e) => {
      if (e.tool) {
        summary.textContent = ++count + " tool calls";
        el(
          trace,
          "div",
          e.tool.name +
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
        if (e.state.pending)
          button(
            box,
            e.kind === "again" ? "Yes, confirm amount" : "Yes, place order",
            () => {
              if (
                state.pending &&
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
    });
  } catch (e) {
    box.textContent = e.message;
  } finally {
    busy = false;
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
  await api("logout", {});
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
$("voice").onclick = () => {
  const v = new Voice();
  v.lang = "en-IN";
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
  while (true) {
    try {
      await events(await api("events", null, "GET", true), (s) => {
        if (!busy) render(s);
      });
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 4000));
  }
}
start().catch((e) => message(e.message));
