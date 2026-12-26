import express from "express";
import { rateLimit } from "express-rate-limit";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  specs,
  run,
  profile,
  cart,
  status,
  resetCart,
  allowed,
} from "./commerce.js";
import { respond } from "./agent.js";
const db = new DatabaseSync(process.env.DB_PATH || "genie.sqlite");
db.exec(
  "CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE,salt TEXT,password BLOB,data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,uid INTEGER,expires INTEGER)",
);
const sql = (s) => db.prepare(s);
db.exec(
  "CREATE INDEX IF NOT EXISTS invite ON users(json_extract(data,'$.group.hash'))",
);
const secret = () => randomBytes(32).toString("hex");
const digest = (s) => createHash("sha256").update(s).digest("hex");
function issue(res, id) {
  const token = secret();
  sql("INSERT INTO sessions VALUES(?,?,?)").run(
    digest(token),
    id,
    Date.now() + 7 * 86400000,
  );
  res.json({ token });
}
// Synchronous read/modify/write inside one SQLite transaction, including confirmation consumption.
function change(id, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const u = JSON.parse(sql("SELECT data FROM users WHERE id=?").get(id).data);
    const result = fn(u);
    sql("UPDATE users SET data=? WHERE id=?").run(JSON.stringify(u), id);
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
const read = (id) =>
  JSON.parse(sql("SELECT data FROM users WHERE id=?").get(id).data);
let lastSnapshot = 0;
function state(u) {
  // Distinguish older in-flight responses from the latest committed snapshot.
  lastSnapshot = Math.max(lastSnapshot + 1, Date.now());
  return {
    snapshot: lastSnapshot,
    profile: u.profile,
    cart: cart(u),
    orders: u.orders.slice(0, 10).map((o) => ({ ...o, status: status(o) })),
    pending: !!u.pending && u.pending.expires_at > Date.now(),
    previewVersion: u.pending ? digest(u.pending.confirmation_id) : null,
    filters: u.filters,
    sharing:
      u.group?.expires > Date.now()
        ? { expires: u.group.expires, contributions: u.group.contributions }
        : null,
  };
}
const app = express();
app.disable("x-powered-by");
if (process.env.RENDER) app.set("trust proxy", 1);
app.use(
  express.static("public", {
    setHeaders: (res) => res.setHeader("Cache-Control", "no-cache"),
  }),
  express.json({ limit: "24kb" }),
);
app.get("/health", (_, res) => res.json({ ok: true }));
app.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (
    req.headers.origin &&
    new URL(req.headers.origin).host !== req.headers.host
  )
    return res.sendStatus(403);
  next();
});
const credentials = z.object({
  email: z.string().trim().email().max(200).toLowerCase(),
  password: z.string().min(8).max(120),
});
app.post(
  ["/api/signup", "/api/login", "/api/eval/token"],
  rateLimit({ windowMs: 60000, limit: 100 }),
  async (req, res) => {
    let email = null,
      salt = null,
      key = null;
    if (req.path !== "/api/eval/token") {
      const creds = credentials.parse(req.body);
      email = creds.email;
      const existing = sql("SELECT * FROM users WHERE email=?").get(email);
      salt = existing?.salt ?? secret();
      key = await promisify(scrypt)(creds.password, salt, 64);
      if (req.path === "/api/login") {
        if (!existing || !timingSafeEqual(key, existing.password))
          return res.status(401).json({ error: "Invalid login" });
        return issue(res, existing.id);
      }
      if (existing)
        return res.status(409).json({ error: "Email already registered" });
    }
    const data = JSON.stringify({
      profile: profile.parse(req.body.profile ?? req.body),
      cart: {},
      orders: [],
      filters: {},
    });
    issue(
      res,
      sql("INSERT INTO users(email,salt,password,data) VALUES(?,?,?,?)").run(
        email,
        salt,
        key,
        data,
      ).lastInsertRowid,
    );
  },
);
app.use((req, res, next) => {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
  const session =
    token &&
    sql("SELECT uid FROM sessions WHERE hash=? AND expires>?").get(
      digest(token),
      Date.now(),
    );
  if (!session)
    return res
      .status(401)
      .set("WWW-Authenticate", "Bearer")
      .json({ error: "Sign in again" });
  req.uid = session.uid;
  req.hash = digest(token);
  next();
});
app.post("/api/logout", (req, res) => {
  sql("DELETE FROM sessions WHERE hash=?").run(req.hash);
  res.json({ ok: true });
});
app.get("/api/state", (req, res) => res.json(state(read(req.uid))));
app.put("/api/profile", (req, res) =>
  res.json(
    change(req.uid, (u) => {
      u.profile = profile.parse(req.body);
      resetCart(u);
      return state(u);
    }),
  ),
);
// The invite is an add-only capability. It never exposes the host's account or checkout.
app.post("/api/group/start", (req, res) => {
  const code = secret();
  const expires = Date.now() + 30 * 60000;
  change(req.uid, (u) => {
    const first = cart(u).items[0];
    if (!first) throw Error("Start with a dish in your cart.");
    u.group = {
      hash: digest(code),
      expires,
      restaurant_id: first.restaurant_id,
      contributions: [],
    };
  });
  res.json({ code, expires });
});
app.post("/api/group/end", (req, res) =>
  res.json(
    change(req.uid, (u) => {
      u.group = null;
      return state(u);
    }),
  ),
);
app.post(
  "/api/group/join",
  rateLimit({ limit: 100, windowMs: 60000 }),
  (req, res) => {
    const { code, dish_id, nickname, quantity } = z
      .object({
        code: z.string().regex(/^[a-f0-9]{64}$/),
        dish_id: z.string().optional(),
        nickname: z.string().trim().min(1).max(28).default("Guest"),
        quantity: z.number().int().min(1).max(5).default(1),
      })
      .strict()
      .parse(req.body);
    const visitor = read(req.uid);
    const host = sql(
      "SELECT id FROM users WHERE json_extract(data,'$.group.hash')=?",
    ).get(digest(code));
    if (!host) throw Error("This invite is closed.");
    res.json(
      change(host.id, (u) => {
        const group = u.group;
        if (
          !group ||
          group.hash !== digest(code) ||
          group.expires <= Date.now()
        )
          throw Error("Invite expired.");
        const { restaurant, dishes } = run(u, "get_menu", {
          restaurant_id: group.restaurant_id,
          ...u.filters?.constraints,
        });
        const room = (u.filters?.limit ?? Infinity) - cart(u).total;
        const menu = dishes.filter(
          (d) => allowed(d, visitor.profile) && d.price <= room,
        );
        if (dish_id) {
          const dish = menu.find((d) => d.id === dish_id);
          if (!dish || group.contributions.length >= 30)
            throw Error("Cannot add this item.");
          run(u, "add_to_cart", {
            dish_id,
            quantity,
            restaurant_id: restaurant.id,
          });
          group.contributions.push({
            nickname,
            name: dish.name,
            quantity,
            amount: dish.price * quantity,
          });
        }
        const { items, total } = cart(u);
        return {
          restaurant,
          menu,
          total,
          items: items.map(({ name, quantity, price }) => ({
            name,
            quantity,
            price,
          })),
        };
      }),
    );
  },
);
app.post("/api/tools/:name", (req, res) =>
  res.json(change(req.uid, (u) => run(u, req.params.name, req.body))),
);
app.post("/api/chat", async (req, res) => {
  const message = z.string().trim().min(1).max(500).parse(req.body.message);
  const result = change(req.uid, (u) => {
    if (
      Object.hasOwn(req.body, "previewVersion") &&
      req.body.previewVersion !==
        (u.pending ? digest(u.pending.confirmation_id) : null) &&
      /^(yes|haan|ha|han|confirm)\b/i.test(message)
    ) {
      return {
        kind: "clarify",
        message: "The preview changed. Please review the current cart again.",
        trace: [],
        state: state(u),
      };
    }
    return { ...respond(u, message), state: state(u) };
  });
  if (
    !req.accepts(["json", "text/event-stream"]) ||
    !req.headers.accept?.includes("text/event-stream")
  )
    return res.json(result);
  stream(res);
  for (const t of result.trace) send(res, { tool: t });
  const streamedMessage = result.choices
    ? result.message.split("\n")[0]
    : result.message;
  for (const chunk of streamedMessage.match(/\S+\s*/g)) {
    if (res.destroyed) return;
    send(res, { chunk });
    await new Promise((resolve) => setTimeout(resolve, 18));
  }
  send(res, {
    state: result.state,
    kind: result.kind,
    choices: result.choices,
  });
  res.end();
});
function stream(res) {
  res.set({
    "Content-Type": "text/event-stream",
    "X-Accel-Buffering": "no",
    "Cache-Control": "no-cache, no-transform",
  });
  res.flushHeaders();
}
function send(res, obj) {
  res.write("data: " + JSON.stringify(obj) + "\n\n");
}
app.get("/api/events", (req, res) => {
  stream(res);
  let previous = "";
  function push() {
    if (
      !sql("SELECT uid FROM sessions WHERE hash=? AND expires>?").get(
        req.hash,
        Date.now(),
      )
    )
      return res.end();
    const latest = state(read(req.uid)),
      serialized = JSON.stringify({ ...latest, snapshot: undefined });
    if (previous !== serialized) send(res, latest);
    else res.write(": keepalive\n\n");
    previous = serialized;
  }
  const timer = setInterval(push, 2000);
  res.on("close", () => clearInterval(timer));
  push();
});
app.post("/mcp", async (req, res) => {
  const server = new McpServer({ name: "twiggy-genie", version: "1.0.0" });
  for (const [name, [description, inputSchema, outputSchema]] of Object.entries(
    specs,
  )) {
    server.registerTool(
      name,
      { description, inputSchema, outputSchema },
      async (args) => {
        try {
          const result = change(req.uid, (u) =>
            z
              .object(outputSchema)
              .parse(run(u, name, Object.keys(inputSchema).length ? args : {})),
          );
          return {
            structuredContent: result,
            content: [{ type: "text", text: JSON.stringify(result) }],
          };
        } catch (e) {
          return {
            isError: true,
            content: [{ type: "text", text: e.message }],
          };
        }
      },
    );
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => server.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.all("/mcp", (_, res) => res.set("Allow", "POST").sendStatus(405));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  res.status(400).json({
    error:
      err.issues?.[0]?.message ?? (err.code ? "Request failed" : err.message),
  });
});
export const server = app.listen(
  Number(process.env.PORT ?? 3000),
  "0.0.0.0",
  () => console.log("Twiggy listening on", server.address().port),
);
