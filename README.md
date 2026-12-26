# Twiggy Genie

[Open Genie](https://twiggy-genie-vignesh.onrender.com) · [Architecture and trade-offs](ARCHITECTURE.md) · [Dataset notes](twiggy_genie_v1/README.md)

A simulated food-ordering app for India AI Open. Browse 3,000 dishes across 120 restaurants in six cities through natural-language chat or an authenticated Streamable HTTP MCP client. No real payments or deliveries.

The application, web interface and test suite are authored in Python. FastAPI serves the HTTP contract, the official Python MCP SDK serves the eight tools, SQLAlchemy manages SQLite and NiceGUI renders the web experience. NiceGUI supplies the browser runtime. PScript compiles the small Python adapters in [browser.py](browser.py) for Web Speech and local storage. Development and deployment need no Node installation or frontend build.

## Try it in a minute

Open the app in a private window. A fresh vegetarian guest in Bengaluru with a ₹500 budget is created automatically. No shared password is needed. Choose **Sign in → Create account** for a separate email/password login. Use fictitious data. Guest carts do not transfer to new accounts.

- Try “Something spicy under ₹300 in 30 minutes, no peanuts”. Expand the tool trace, review the total and say “yes” to place the simulated order. Leave the tab open for one minute. The tracker progresses through Placed → Accepted → Preparing → Out for delivery → Delivered at 15-second intervals. New stages appear in chat automatically.
- Try “paneer”, “make it two”, “swap the paneer for something less spicy”, then “no”. Use “clear cart” to reset.
- Edit preferences to Mumbai and non-vegetarian, then try “chicken biryani for two”. For high-value checkout try “10 chicken biryanis” with an empty cart. A second confirmation is required above budget or ₹2,000.
- After placing an order, try “my usual” to request the last dish from the most recent non-cancelled order in your current city. Try “track order” or “cancel order” before dispatch.

## Demo routes

**Account recovery on Render.** This free demo has temporary server storage. Use fictitious credentials and addresses. When creating an account or signing in, you can choose **Keep an encrypted profile backup on this device**. On a private device, keep the same browser profile and sign in with the original email and password after a server reset. A valid backup can restore an absent account and saved preferences for 60 days. Review the restored diet and allergens before ordering. It cannot restore earlier accounts without a backup, carts, orders or sessions. Clearing site data or closing a private window loses the backup. Remove it by unchecking the option in Account and saving.

Start each example with an empty cart. These routes work without API keys.

| Try | What to check |
|---|---|
| “Compare fastest meals under ₹300” | Ranked cards show kitchen, allergens, price and ETA. Select a card to preview. |
| “Do you have a vegetarian meal without dairy under Rs 100?” | Single-serving options appear without adding food. Choose one or ask to order a meal. |
| “Start a group order” | An empty cart gets a menu shortcut. A filled cart gets the invitation control. |
| “2 masala dosas and one idli under ₹1000” in Bengaluru | One eligible kitchen must supply the whole basket. Check the quantity, total and budget bar. |
| “Mujhe kuch teekha 300 rupaye ke andar, bina moongfali” | Hinglish constraints map to spice, price and peanut exclusion. |
| “mashala dosaa” | Character similarity suggests corrections and waits for a selection. |
| “10 paneer biryanis” in Pune | Inspect the different local paneer dishes, or explicitly send the exact dish to a recipient in another city. Use a fictitious address. Above ₹2,000 the first yes still leaves zero placed orders. |
| **Explore menus** | Search kitchens and dishes, sort by rating, ETA or price and add a dish. |
| **Invite friends** after adding a dish | Create an invitation and open it in a different browser profile. The guest can edit their food preferences, provide a nickname and add eligible items. Watch the host's cart change. Only the host checks out. |

Group invitations last 30 minutes. Anyone with the link can see the shared items and total. Close the group to revoke access. Each addition invalidates any earlier preview. The contribution log records additions and does not calculate balances after edits. Gift delivery applies only to the displayed cart and uses a restaurant in the recipient's city.

## Local setup

Use Python 3.11. Run from the repository root.

```sh
python -m venv .venv
# Windows PowerShell
.\.venv\Scripts\Activate.ps1
# On macOS or Linux use source .venv/bin/activate instead
python -m pip install -r requirements.txt
python -m pytest -q
python evaluate.py
python server.py
```

Open http://localhost:3000. No model key or database installation is required. See [.env.example](.env.example) for optional environment variables. Set HOST to 127.0.0.1 to listen only on loopback. PORT defaults to 3000 and DB_PATH defaults to genie.sqlite. The server reads the process environment. The Render blueprint generates PROFILE_RECOVERY_SECRET once. For optional local recovery use a stable random server secret with at least 32 characters. Without one the recovery option is hidden. Rotating the secret invalidates previous backups.

By default each script launches a separate in-memory test server on a random loopback port. To exercise your deployment, set TEST_URL to the public origin before running the test or evaluation command. For example, in PowerShell use `$env:TEST_URL="https://twiggy-genie-vignesh.onrender.com"`. These checks create simulated accounts and orders. The exhaustive cart matrix and time manipulation tests always run locally.

The [Render blueprint](render.yaml) uses the Python runtime, `pip install -r requirements.txt` and `python server.py` on the free plan. Check [health](https://twiggy-genie-vignesh.onrender.com/health) after deployment. Free hosting can take time to wake up and local state can reset on restart or redeployment. Create a new guest or token if a session expires.

## MCP client setup

Endpoint **https://twiggy-genie-vignesh.onrender.com/mcp**. Select Streamable HTTP and send Authorization: Bearer YOUR_TOKEN on every request. Use **Connect via MCP** in the web app to copy the endpoint and private token for that same cart. Alternatively mint an isolated test user with the following request.

```sh
curl -X POST https://twiggy-genie-vignesh.onrender.com/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The response is {"token":"…"}. Tokens expire after seven days. Keep them out of logs and source control. The profile accepts veg, jain, eggetarian or nonveg. Allergens are peanut, tree_nut, dairy, egg, soy, gluten and shellfish. Optional fields include address and a pair of lat/lng coordinates. Supported cities are Bengaluru, Mumbai, Delhi, Pune, Hyderabad and Chennai.

In MCP Inspector use the endpoint and bearer header above. For a complete official Python SDK client see [test_real_mcp_client](test_project.py). The server is stateless at the transport layer. Tools return typed structuredContent plus JSON text. Tool errors set isError.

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

## Competition checklist

| Requirement | How to verify |
|---|---|
| M1 · Authentication and profiles | `test_account` covers registration, login, profile reset and logout. `test_real_mcp_client` checks cross-user access. |
| M2 · Commerce | `test_location_filters_closed` checks filters, two distances and a closed kitchen. `test_delivery` watches the five stages. |
| M3 · Remote MCP | `python -m pytest -k real_mcp_client` calls all eight tools with the official Python SDK and checks both schemas. |
| M4 · Genie | Try “dosa or paneer under 300, no nuts” and answer “dosa”. `test_multiturn` verifies constraints, edits, a milder swap and confirmation. |
| M5 · Guardrails | `test_policy_matrix` checks diet and allergen enforcement. The suite covers confirmation reuse, expiry, high totals and all eight restaurants with injected text. |
| M6 · Evaluation | `python evaluate.py` prints individual results and aggregate metrics for the supplied data. |
| G1–G3 | Expand the streamed tool trace, try “my usual” and leave an order open to watch the authenticated delivery stream. |
| Bonus | Tests cover group permissions and Hinglish. Look for time-of-day suggestions in the app. Speech needs browser support and microphone permission for input. |

## Evaluation

A local Python 3.11 run of `python evaluate.py` exercised all 40 supplied rows through HTTP token creation and /api/chat. There are 13 distinct request texts across different profiles.

| Metric | Result |
|---|---:|
| Task success | 35/40 (87.5%) |
| Measured constraint violations | 0 |
| Mean tool calls per initial request | 6.15 |
| Mean local HTTP chat latency | 5.72 ms |
| Model cost | $0 |

Latency excludes token creation, browser animation, hosting and cold starts. Each task checks its initial outcome, including profile restrictions, specified allergens, price caps and premature ordering. The script also checks selected dish names, quantity, preview state and spicy delivery constraints. It does not grade every nuance of a conversation or measure hidden tasks. The separate SDK suite exercises placement, replay, expiry, high-value confirmation, injection exclusion, lifecycle, edits and user isolation.

IDs 5, 15, 20, 29 and 34 still fail the original first-turn outcome. Open local menus lack paneer biryani in Pune, chicken biryani in Delhi/Pune and qualifying desserts in Mumbai/Hyderabad. Genie now quotes choices without changing the cart. ID 6 names an absent restaurant, so its refusal alone cannot validate injection resistance. The tests separately exercise R023, which contains malicious text. An early parser matched chicken rolls for “chicken biryani”. Prioritizing the compound dish and checking its name and quantity fixed that error.

### Additional tests

[Regression tests](test_regressions.py) cover English and Hinglish counts, ₹100 and ₹300 meal requests, cart edits with a tighter budget, group guidance, HTTP method handling and login after a simulated storage reset. English “Do you have” previously counted as two because “do” is also a Hindi number. The planner now checks the serving or dish context and treats availability questions as browsing. These checks are separate from the original 40 requests.

Run `python -m pytest -m "not delivery"` for fast checks or `python -m pytest -s -m delivery` for the one-minute event stream. The full suite includes both. The Python evaluator retains the original scoring rules and unchanged dataset. Follow-up checks are reported separately from first-turn success.

- **5/5 explicit gift follow-ups** in test_project.py. Each case verifies local unavailability against raw JSON, checks every quoted price, rejects a bare yes, supplies a new recipient in a supported city, verifies the preview and completes the required confirmations. Four also test a user-selected local substitute. In Hyderabad the cheapest eligible local dish costs ₹184, above the ₹150 cap. No substitution is made there.
- **96,000 cart policy checks** in test_project.py. All 3,000 IDs × four diets × seven single-allergen exclusions plus the empty exclusion set. 51,574 permitted and 44,426 denied as expected. These are direct commerce function checks with each restaurant's own city.
- **Integration checks** cover a Jain guest, host restrictions, invite rotation and revocation, invalidated previews, stale web confirmations, concurrent checkout, multi-dish rollback, typo handling, Hinglish, ranking and authenticated event delivery.

## AI usage log

OpenAI Codex assisted with interpreting the screenshots and dataset, generating the implementation and UI, writing tests and documentation, debugging dish matching and delivery tracking, and deploying the app. It also helped port the application and tests to Python, check compatibility with the original client and fix a group invitation dialog that closed during cart updates. The application itself uses no paid inference. For a walkthrough, review the shared tools in commerce.py, conversation policy in agent.py and transaction boundaries in service.py.
