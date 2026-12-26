# How Twiggy Genie works

```mermaid
flowchart TD
  Browser[Guest or signed-in browser] -->|Bearer + POST /api/chat| Planner[Genie intent parser]
  Browser -->|Profile and cart controls| API[Express API]
  Client[Remote MCP client] -->|Bearer + POST /mcp| SDK[MCP SDK Streamable HTTP]
  SDK --> Registry[Zod tool registry and commerce.run]
  API --> Registry
  Planner --> Registry
  Registry --> Catalog[Restaurant and dish indexes]
  Registry --> Store[(SQLite user document)]
  Store -->|Authenticated SSE| Browser
```

## State and authorization

A single Node process loads 120 restaurants and 3,000 dishes from the supplied JSON. Restaurant IDs join dishes to the catalogue. The application discards restaurant descriptions when building its index. Even a valid restaurant with malicious prose cannot supply instructions to Genie.

SQLite stores users(id, email, salt, password, data) and sessions(hash, uid, expires). Guest users have no credentials. Registered accounts use random salts and scrypt. Random bearer tokens expire in seven days and only their SHA-256 digests are stored. Every lookup derives uid from the bearer token. The browser uses local storage for this demo, so protecting the origin from script injection matters. UI messages use textContent.

Each user document contains a profile, cart keyed by dish ID, active chat constraints, pending confirmation and order snapshots. One synchronous BEGIN IMMEDIATE transaction covers each tool mutation or chat turn. No network calls happen inside it. Order IDs are resolved inside the authenticated user's document. Client requests never supply prices or totals.

## Decisions in the ordering path

1. Recognize a confirmation, cancellation, tracking request or cart edit before looking for new dishes. A vague request, a quantity without a dish or an edit with multiple possible targets triggers one question. The user document holds the question for up to five minutes, including any parsed choice restrictions or pending count. The next answer resolves the request. Cart and profile changes invalidate the question. A question cannot authorize checkout.
2. Extract dish names, quantity, time, spice and cost constraints. Intersect them with the profile. Search open kitchens in the delivery city, inspect up to five matching menus and rank dishes by rating, price and ETA. The agent uses the same typed tool functions in-process as external MCP callers.
3. Compute straight-line travel with a local latitude/longitude approximation at 20 km/h rounded up. Add prep time. The slowest dish determines cart ETA. The is_open dataset flag controls availability.
4. Recheck the diet and allergens at every cart read and write. Vegetarian excludes eggs. Jain also requires jain_friendly. Eggetarian excludes nonveg. One cart uses one restaurant. Swap validates the replacement before committing.
5. Preview creates a random, five-minute, single-use ID. A new preview replaces it. A cart edit or profile change invalidates it. Genie requires an affirmative turn. A total above ₹2,000 or the default budget rotates the ID and returns CONFIRM_AGAIN on the first acceptance. Only the second acceptance commits. A remote assistant must actually ask the user. The API can enforce token sequence but cannot prove what a third-party client showed.
6. Order state is derived from elapsed time in 15-second steps. Cancellation is terminal and allowed before dispatch. A bodyless authenticated GET opens the event stream. The server sends an initial snapshot immediately, checks every two seconds and sends changes or heartbeats. While tracking, an independent four-second state request covers buffering proxies. The browser reconnects stalled streams, queues snapshots during chat, ignores stale responses and fills in intermediate stages after a sleeping tab resumes. Simulated delivery takes one minute regardless of the catalogue ETA.

## Choices, gifts and group orders

The local planner in planner.js prioritizes exact catalogue phrases. For misspellings it compares sets of three-character sequences using the Dice coefficient and asks the user to pick a correction. Recent non-cancelled orders give familiar dishes and restaurants a small ranking boost. For a multi-dish request it checks a single kitchen can supply all lines, ranks feasible plans by cost, ETA and rating, and applies the winning plan to a draft cart before committing.

choices.js stores quotes for five minutes. A quote cannot authorize checkout. Separate local alternatives and gift destinations retain quantity, diet, allergens and requested budget. A gift requires a matching option number, city and recipient address. The saved profile stays unchanged. ETA for a gift starts from the recipient city centre. Closing the cart resets this temporary destination.

The host calls POST /api/group/start with an existing cart. A 256-bit invite code travels in the URL fragment and is sent in the body of POST /api/group/join. SQLite indexes only its digest. Within a transaction the server checks the invite, restaurant, participant profile, host constraints and quantity. It returns eligible menu data, item names, counts, prices and total. It never returns the host's bearer token, checkout ID, order history or delivery address. A guest's restrictions apply to that guest's additions, so participants should only eat dishes they reviewed. The host gets updates over SSE. POST /api/group/end, replacing the invitation, switching kitchens, emptying the cart or checkout closes the invitation. The web UI also echoes a digest of the displayed preview on confirmation so an out-of-date tab cannot approve a newer preview.

## Trade-offs and next steps

The planner runs without model credentials. It handles the supplied vocabulary and common edits but can miss paraphrases, complex orders and unusual negations. Comparisons rank a shortlist of eligible kitchens. A tool-calling model could propose a validated plan while leaving authorization and checkout in commerce.js. Diet and allergy checks rely on dataset labels and cannot assess kitchen cross-contact.

A single SQLite file keeps setup simple. The free instance has ephemeral storage, can sleep and can lose sessions and orders on restart. For durable multi-instance operation move user state, confirmations and order rows to managed Postgres with transactional locking, implement session cleanup and replace per-stream polling with pub/sub. Use only fictitious addresses and credentials in this demo.
