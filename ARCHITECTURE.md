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

1. Recognize a confirmation, cancellation, tracking request or cart edit before looking for new dishes. A vague request or a quantity without an item triggers one question.
2. Extract dish names, quantity, time, spice and cost constraints. Intersect them with the profile. Search open kitchens in the delivery city, inspect up to five matching menus and rank dishes by rating, price and ETA. The agent uses the same typed tool functions in-process as external MCP callers.
3. Compute straight-line travel with a local latitude/longitude approximation at 20 km/h rounded up. Add prep time. The slowest dish determines cart ETA. The is_open dataset flag controls availability.
4. Recheck the diet and allergens at every cart read and write. Vegetarian excludes eggs. Jain also requires jain_friendly. Eggetarian excludes nonveg. One cart uses one restaurant. Swap validates the replacement before committing.
5. Preview creates a random, five-minute, single-use ID. A new preview replaces it. A cart edit or profile change invalidates it. Genie requires an affirmative turn. A total above ₹2,000 or the default budget rotates the ID and returns CONFIRM_AGAIN on the first acceptance. Only the second acceptance commits. A remote assistant must actually ask the user. The API can enforce token sequence but cannot prove what a third-party client showed.
6. Order state is derived from elapsed time in 15-second steps. Cancellation is terminal and allowed before dispatch. Authenticated fetch streams push changes to the browser every 2.5 seconds when state differs. Simulated delivery takes one minute regardless of displayed ETA.

## Trade-offs and next steps

The rule-based planner runs without model credentials. It handles the supplied vocabulary and common edits but can miss paraphrases, compound orders and unusual negations. A tool-calling model could propose a validated plan while leaving authorization and checkout in commerce.js. Diet and allergy checks rely on dataset labels and cannot assess kitchen cross-contact.

A single SQLite file keeps setup simple. The free instance has ephemeral storage, can sleep and can lose sessions and orders on restart. For durable multi-instance operation move user state, confirmations and order rows to managed Postgres with transactional locking, implement session cleanup and replace per-stream polling with pub/sub. Use only fictitious addresses and credentials in this demo.
