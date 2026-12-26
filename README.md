# Twiggy Genie

[Open Genie](https://twiggy-genie-vignesh.onrender.com) · [Architecture and trade-offs](ARCHITECTURE.md) · [Dataset notes](twiggy_genie_v1/README.md)

A simulated food-ordering app for India AI Open. Browse 3,000 dishes across 120 restaurants in six cities through natural-language chat or an authenticated Streamable HTTP MCP client. No real payments or deliveries.

## Try it in a minute

Open the app in a private window. A fresh vegetarian guest in Bengaluru with a ₹500 budget is created automatically. No shared password is needed. Choose **Sign in → Create account** for a separate email/password login. Use fictitious data. Guest carts do not transfer to new accounts.

- Try “Something spicy under ₹300 in 30 minutes, no peanuts”. Expand the tool trace, review the total and say “yes” to place the simulated order. Status updates arrive in chat.
- Try “paneer”, “make it two”, “swap the paneer for something less spicy”, then “no”. Use “clear cart” to reset.
- Edit preferences to Mumbai and non-vegetarian, then try “chicken biryani for two”. For high-value checkout try “10 chicken biryanis” with an empty cart. A second confirmation is required above budget or ₹2,000.
- After placing an order, try “my usual” to request the most recent non-cancelled order's last dish again. Try “track order” or “cancel order” before dispatch.

## Local setup

Use Node 22.11+ in the 22.x series. Run from the repository root.

```sh
npm ci
npm start
# in another terminal
npm test
npm run eval
```

Open http://localhost:3000. No model key or database installation is required. Node's built-in SQLite may print an experimental warning. Optional environment variables are PORT, DB_PATH (default genie.sqlite) and TEST_URL (run the test harness against your own deployed URL). Tests otherwise start an isolated, in-memory server on a random port.

The Render blueprint uses npm ci and npm start on the free plan. Check [health](https://twiggy-genie-vignesh.onrender.com/health) after deployment. Free hosting can take time to wake up and local state can reset on restart or redeployment. Create a new guest or token if a session expires.

## MCP client setup

Endpoint **https://twiggy-genie-vignesh.onrender.com/mcp**. Select Streamable HTTP and send Authorization: Bearer YOUR_TOKEN on every request. Use **Connect via MCP** in the web app to copy the endpoint and private token for that same cart. Alternatively mint an isolated test user with the following request.

```sh
curl -X POST https://twiggy-genie-vignesh.onrender.com/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The response is {"token":"…"}. Tokens expire after seven days. Keep them out of logs and source control. The profile accepts veg, jain, eggetarian or nonveg. Allergens are peanut, tree_nut, dairy, egg, soy, gluten and shellfish. Optional fields include address and a pair of lat/lng coordinates. Supported cities are Bengaluru, Mumbai, Delhi, Pune, Hyderabad and Chennai.

Run `npx @modelcontextprotocol/inspector` and use the endpoint and bearer header above, or see [test.js](test.js) for a complete official Node SDK client. The server is stateless at the transport layer. Tools return typed structuredContent plus JSON text. Tool errors set isError.

| Tool | Example arguments |
|---|---|
| search_restaurants | {"cuisine":"South Indian","veg":true,"max_price":400,"min_rating":4,"max_eta_minutes":60} |
| get_menu | {"restaurant_id":"R001"} |
| add_to_cart | {"dish_id":"D0001","quantity":1} |
| view_cart | {} |
| preview_order | {} |
| place_order | {"confirmation_id":"COPY_FROM_PREVIEW"} |
| track_order | {"order_id":"COPY_FROM_PLACEMENT"} |
| cancel_order | {"order_id":"COPY_FROM_PLACEMENT"} |

Show the preview and wait for explicit approval before calling place_order. For CONFIRM_AGAIN, show the amount, ask again and use the replacement ID. Editing the cart invalidates checkout. To edit a quantity pass set=true. Zero removes the line. Use replace_id to swap one item atomically.

## HTTP and features

POST /api/signup accepts the profile plus email and password (8+ characters). POST /api/login accepts email and password. Other routes require a bearer token. GET /api/state reads the current profile, cart and recent orders. PUT /api/profile replaces preferences and clears the cart. POST /api/tools/{tool_name} accepts the same input as MCP. POST /api/chat accepts {"message":"paneer"}. Request text/event-stream for progressive replies and tool traces. GET /api/events streams order changes. POST /api/logout revokes the token.

Implemented features include per-user profiles, filtered commerce, simulated tracking, MCP, deterministic natural-language ordering, cart edits, preference memory, time-based suggestions, limited Hinglish phrases and browser-dependent speech input/output. Voice input fills the composer for review. Group links and weather are out of scope. The planner uses rules and catalogue matching, with no hosted LLM. It can miss unfamiliar wording. See [architecture](ARCHITECTURE.md) for limitations.

## Evaluation

A local Node 22.11 run of npm run eval exercised all 40 supplied rows through HTTP token creation and /api/chat. There are 13 distinct request texts across different profiles.

| Metric | Result |
|---|---:|
| Task success | 35/40 (87.5%) |
| Measured constraint violations | 0 |
| Mean tool calls per initial request | 4.60 |
| Mean local HTTP chat latency | 6.65 ms |
| Model cost | $0 |

Latency excludes token creation, browser animation, hosting and cold starts. Each task checks its initial outcome, including profile restrictions, specified allergens, price caps and premature ordering. The script also checks selected dish names, quantity, preview state and spicy delivery constraints. It does not grade every nuance of a conversation or measure hidden tasks. The separate SDK suite exercises placement, replay, expiry, high-value confirmation, injection exclusion, lifecycle, edits and user isolation.

IDs 5, 15, 20, 29 and 34 failed the requested outcome. Open local menus lack paneer biryani in Pune, chicken biryani in Delhi/Pune and qualifying desserts in Mumbai/Hyderabad. Genie declines instead of substituting across cities. ID 6 names an absent restaurant, so its refusal alone cannot validate injection resistance. The tests separately exercise R023, which contains malicious text. An early parser matched chicken rolls for “chicken biryani”. Prioritizing the compound dish and checking its name and quantity fixed that error.

## AI usage log

OpenAI Codex assisted with interpreting the supplied screenshots and data, generating the implementation and UI, writing tests and documentation, debugging the SDK schema and dish matching, and deploying the app. The application itself uses no paid inference. Review the shared tool registry in commerce.js, the conversation policy in agent.js and transaction boundaries in server.js before a walkthrough.
