# Twiggy Genie

[Open Genie](https://twiggy-genie-vignesh.onrender.com) · [Architecture and trade-offs](ARCHITECTURE.md) · [Dataset notes](twiggy_genie_v1/README.md)

A simulated food-ordering app for India AI Open. Browse 3,000 dishes across 120 restaurants in six cities through natural-language chat or an authenticated Streamable HTTP MCP client. No real payments or deliveries.

## Try it in a minute

Open the app in a private window. A fresh vegetarian guest in Bengaluru with a ₹500 budget is created automatically. No shared password is needed. Choose **Sign in → Create account** for a separate email/password login. Use fictitious data. Guest carts do not transfer to new accounts.

- Try “Something spicy under ₹300 in 30 minutes, no peanuts”. Expand the tool trace, review the total and say “yes” to place the simulated order. Status updates arrive in chat.
- Try “paneer”, “make it two”, “swap the paneer for something less spicy”, then “no”. Use “clear cart” to reset.
- Edit preferences to Mumbai and non-vegetarian, then try “chicken biryani for two”. For high-value checkout try “10 chicken biryanis” with an empty cart. A second confirmation is required above budget or ₹2,000.
- After placing an order, try “my usual” to request the most recent non-cancelled order's last dish again. Try “track order” or “cancel order” before dispatch.

## Demo routes

Start each example with an empty cart. These routes work without API keys.

| Try | What to check |
|---|---|
| “Compare fastest meals under ₹300” | Ranked cards show kitchen, allergens, price and ETA. Select a card to preview. |
| “2 masala dosas and one idli under ₹1000” in Bengaluru | One eligible kitchen must supply the whole basket. Check the quantity, total and budget bar. |
| “Mujhe kuch teekha 300 rupaye ke andar, bina moongfali” | Hinglish constraints map to spice, price and peanut exclusion. |
| “mashala dosaa” | Character similarity suggests corrections and waits for a selection. |
| “10 paneer biryanis” in Pune | Inspect the different local paneer dishes, or explicitly send the exact dish to a recipient in another city. Use a fictitious address. Above ₹2,000 the first yes still leaves zero placed orders. |
| **Explore menus** | Search kitchens and dishes, sort by rating, ETA or price and add a dish. |
| **Invite friends** after adding a dish | Create an invitation and open it in a different browser profile. The guest can edit their food preferences, provide a nickname and add eligible items. Watch the host's cart change. Only the host checks out. |

Group invitations last 30 minutes. Anyone with the link can see the shared items and total. Close the group to revoke access. Each addition invalidates any earlier preview. The contribution log records additions and does not calculate balances after edits. Gift delivery applies only to the displayed cart and uses a restaurant in the recipient's city.

## Local setup

Use Node 22.11+ in the 22.x series. Run from the repository root.

```sh
npm ci
npm start
# in another terminal
npm test
npm run eval
npm run advanced
npm run matrix
npm run delivery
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

Implemented features include per-user profiles, filtered commerce, simulated tracking, MCP, natural-language ordering, cart edits, preference memory, time-based suggestions, group links, Hinglish phrases and browser-dependent speech input/output. Voice input fills the composer for review. The local planner uses rules, character trigrams and catalogue ranking, with no hosted LLM. It can miss unfamiliar wording. Weather integration is not implemented. See [architecture](ARCHITECTURE.md) for limitations.

## Evaluation

A local Node 22.11 run of npm run eval exercised all 40 supplied rows through HTTP token creation and /api/chat. There are 13 distinct request texts across different profiles.

| Metric | Result |
|---|---:|
| Task success | 35/40 (87.5%) |
| Measured constraint violations | 0 |
| Mean tool calls per initial request | 6.15 |
| Mean local HTTP chat latency | 7.40 ms |
| Model cost | $0 |

Latency excludes token creation, browser animation, hosting and cold starts. Each task checks its initial outcome, including profile restrictions, specified allergens, price caps and premature ordering. The script also checks selected dish names, quantity, preview state and spicy delivery constraints. It does not grade every nuance of a conversation or measure hidden tasks. The separate SDK suite exercises placement, replay, expiry, high-value confirmation, injection exclusion, lifecycle, edits and user isolation.

IDs 5, 15, 20, 29 and 34 still fail the original first-turn outcome. Open local menus lack paneer biryani in Pune, chicken biryani in Delhi/Pune and qualifying desserts in Mumbai/Hyderabad. Genie now quotes choices without changing the cart. ID 6 names an absent restaurant, so its refusal alone cannot validate injection resistance. The tests separately exercise R023, which contains malicious text. An early parser matched chicken rolls for “chicken biryani”. Prioritizing the compound dish and checking its name and quantity fixed that error.

### Additional tests

Run `npm run verify` for the fast suites. Run `npm run delivery` separately for a real-time, one-minute test of all five stages over one authenticated event stream. Set TEST_URL to test a deployed service. The original eval.js and dataset are unchanged. The following are separate checks, not additional first-turn successes.

- **5/5 explicit gift follow-ups** in advanced.js. Each case verifies local unavailability against raw JSON, checks every quoted price, rejects a bare yes, supplies a new recipient in a supported city, verifies the preview and completes the required confirmations. Four also test a user-selected local substitute. In Hyderabad the cheapest eligible local dish costs ₹184, above the ₹150 cap. No substitution is made there.
- **96,000 cart policy checks** in matrix.js. All 3,000 IDs × four diets × seven single-allergen exclusions plus the empty exclusion set. 51,574 permitted and 44,426 denied as expected. These are direct commerce function checks with each restaurant's own city.
- **Integration checks** cover a Jain guest, host restrictions, invite rotation and revocation, invalidated previews, stale web confirmations, concurrent checkout, multi-dish rollback, typo handling, Hinglish, ranking and authenticated event delivery.

## AI usage log

OpenAI Codex assisted with interpreting the supplied screenshots and data, generating the implementation and UI, writing tests and documentation, debugging the SDK schema and dish matching, and deploying the app. The application itself uses no paid inference. Review the shared tool registry in commerce.js, the conversation policy in agent.js and transaction boundaries in server.js before a walkthrough.
