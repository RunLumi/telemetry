# Factory mode — setup and protocol (preview)

Adding telemetry to a product: see [ADOPTING.md](ADOPTING.md) for the checklist.

This branch introduces a private, D1-only factory mode. Legacy upstream routes are isolated behind explicit TELEMETRY_MODE=legacy. Default factory mode fails closed without configuration. The reference TypeScript client and backend are not production-certified.

## Deployment

1. Install and deploy using the existing cf CLI (Node >=22.18, Bun): bun install; bun test; bun run typecheck; bun run deploy. After setup, a push to main deploys by itself. The script tags the version with the git commit, which the dashboard footer shows. If a deploy stops because the live Worker was changed in the dashboard, read the listed differences: put the ones to keep in cloudflare.config.ts, then run bun run deploy in a terminal and confirm. Adding a secret alone does not stop it.
2. In your Cloudflare Worker's Settings > Variables and Secrets, configure secrets FACTORY_KEYS, FACTORY_HASH_KEY, FACTORY_ADMIN_TOKEN. Use a dedicated staging Worker/database first. Confirm these bindings survive subsequent deployments. Set TELEMETRY_MODE=legacy only for a deliberate legacy public deployment; never share its DB with a private instance.
3. Generate independent random 32-byte base64url values. For example, run Node locally: node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))". Run separately for each key.
4. FACTORY_KEYS is a JSON object mapping key ID to base64url AES-256 key, e.g. {"v1":"<random-32-byte-key>"}. FACTORY_HASH_KEY is a separate 32-byte base64url HMAC key, FACTORY_ADMIN_TOKEN is a separate random token at least 32 characters. Never commit actual keys. The client gets only the ingestion key and key ID. Back up hash key securely; changing it breaks identity continuity.
5. GET /health reports configuration presence, not functional readiness. Test a real encrypted staging request; the app must appear automatically. Open / in a browser and log in with username telemetry and password FACTORY_ADMIN_TOKEN, or read JSON via Authorization: Bearer <admin-token> (Basic also works for scripts). The login sets a signed HttpOnly cookie for 7 days. Log out clears the cookie in that browser only; rotating FACTORY_ADMIN_TOKEN ends every session. Login attempts are limited to 10 per IP per minute, per isolate. Protect with HTTPS and optionally Cloudflare Access. Use an independent staging endpoint/config and environment.

## Wire format

POST /v1/ingest Content-Type: application/json. Outer JSON: v=1, kid (1–32 safe identifier characters), nonce (12 random bytes, base64url without padding), ciphertext (AES-GCM ciphertext followed by 16-byte authentication tag, base64url). AAD is UTF-8 exactly telemetry:v1:<kid>:POST:/v1/ingest. Key is 32 raw bytes. Never reuse a nonce with a different payload. HTTPS mandatory for production.

Inner UTF-8 JSON:
```json
{"app":"com.runlumi.example","environment":"production","platform":"ios","version":"1.0","os":"18.1","device":"phone","locale":"en-US","events":[{"id":"11111111-1111-4111-8111-111111111111","install_id":"22222222-2222-4222-8222-222222222222","session_id":"33333333-3333-4333-8333-333333333333","name":"session_start","occurred_at":1797163200000,"props":{}}]}
```
Use real current UTC epoch milliseconds, random v4 lowercase UUIDs, 1–25 events, up to 16 KiB cleartext and 32 KiB outer JSON. Event names and metadata use bounded identifiers, never free text. App ID lowercase stable manifest ID; overrides can group platforms deliberately. Client keeps stable install ID per app/environment and stable event IDs on retry. Events older than seven days, future beyond five minutes, or in a future UTC day are rejected. A batch crossing an expired event may be rejected as a whole; prune locally before encrypting. Do not send user content or PII in any field.

202 returns accepted and duplicates (transactionally deduped within retained history). 400/413/415 permanent batch error, 401 invalid envelope/key, 429 retry-after, 503 retry with bounded backoff. CORS permits POST only on ingest. Never send the admin token in an app.

## Reference TypeScript client

Copy sdk/typescript/index.ts into your app or consume a pinned source revision. Browser adapter in sdk/typescript/web.ts:
```typescript
const {client,dispose}=startWeb({endpoint:ENDPOINT,key:INGEST_KEY,app:"com.runlumi.example",enabled:consent});
client.track("feature_used",{feature:"export"});
// On opt-out:
client.setEnabled(false);
```

For a native JS runtime, supply synchronous secure-enough local storage, Web Crypto-compatible crypto, fetch, actual platform/package ID and lifecycle callbacks foreground(), heartbeat() on UTC rollover while active, and background(). Expo/React Native must supply compatible native crypto/storage adapters; do not assume browser globals are present. No account, registration or project token.

## Read API and definitions

GET /v1/apps lists app/environment DAU, WAU, MAU. GET /v1/stats?app=com.runlumi.example&environment=production returns trailing 30-day metrics, daily series, D1/D7/D30/D90 exact-day retention over mature cohorts, top dimensions (events, platform, region, country, language, locale, version, OS, device) and client-reported revenue by currency/event type. Region is the continent of the country; language is the part of the locale before the first hyphen. Both are derived when read, so nothing extra is stored. GET /v1/apps returns the same breakdowns for all apps in the filter (platform, region, country, language, device), counting each installation once per app and environment. Today is partial. No sum of DAU for MAU. First seen reflects retained installation history, not store downloads. All accepted events count as activity. Raw events retained ~90 days by receive date; active days and inactive installation state ~120 days. Pruning is bounded and may lag. Long-term nonidentifying rollups and Analytics Engine offload remain planned.

POST /v1/delete-install (admin Bearer token and JSON content type only) with app, environment, install_id clears matching pseudonymous event/activity/cohort data. Disable and clear the client's queue first; a later event can recreate data. Do not transmit install IDs via support logs. No raw IDs, IP or UA stored in factory tables; country reflects request location, not necessarily event occurrence. Shared client key is extractable, therefore cannot prove event authenticity. Key rotation: add a new kid, ship it, retain old key for a bounded rollout then revoke. Abuse controls are transactional event/day and app-creation ceilings; per-IP request rate limits are isolate-local, not a global edge shield. Protect against volumetric attacks with Cloudflare edge rules and budget monitoring.

GET /v1/stats also returns `quality.refused_properties`: how many event properties the SDK or the server refused because the key is not on the allowlist or the value is not a short identifier. Only the count is stored. The SDKs send it as `refused_count`. AI clients read the same aggregates through the [MCP server](MCP.md), with the separate read-only secret FACTORY_MCP_TOKEN.

### Likely bots

Production requests with platform `web` are checked for bots when they arrive. A request counts as a likely bot when its user agent names a crawler or a headless browser, when Cloudflare lists it as a verified bot (`declared`), or when it comes from a cloud hosting network (`network`). The rules are in `src/factory-bots.ts`. The user agent and the network are read for this check only. Just the reason is stored.

Likely bots are stored under a separate environment, `production:bot`, so no other number includes them. They do not use the app's daily event cap, but they do count toward the global one. An app with likely bots also takes a second place in the app limits (1000 in total, 100 new per day). GET /v1/stats returns them as `likely_bots`, and the app page shows the count. Deleting an installation and pausing an app cover these rows too.

This is a guess in both directions. A person who browses through a company proxy or VPN in a listed cloud is counted as a bot. A scraper on a home network with a normal browser name is counted as a person. Other environments are never checked.

Native apps are checked for one thing only: automated test devices. A production `android` event counts as `test_device` when its `os` is one of the exact builds in `TEST_BUILDS` (`src/factory-bots.ts`) and it comes from the US. On 2026-12-31 two builds made up 339 of 519 installations across 86 unrelated apps, nearly all in the US. That pattern fits store review or pre-launch testing, but it is not confirmed. They are stored and counted like other likely bots. A real person in the US on one of these exact builds is left out too.

The list needs upkeep, because test devices get new builds. If one exact `os` value shows up in many unrelated apps (`app_breakdown` with dimension `os`), add it to `TEST_BUILDS`. A plain OS version such as `27.3` is not enough, because real phones share it. Rows stored before a build was listed are not moved. They leave the 30-day numbers after 30 days, but retention looks back 120 days. `scripts/separate-past-test-devices.sql` moves them out in every app, and `scripts/undo-separate-past-test-devices.sql` reverses it. When you add a build to `TEST_BUILDS`, add it to that script too, in both places.

`scripts/separate-past-bots.sql` is a one-off cleanup for one website's visits from before this check existed. `scripts/undo-separate-past-bots.sql` reverses it.

## Known limitations

D1-only raw storage, conservative hard caps (100k accepted events/day global, 20k/app/environment/day, 100 newly discovered app/env per day, 1000 total) are not a guarantee against billable write amplification. Native platform SDKs, real device testing, edge rate rules, scaled rollups, validated costs, transaction-level revenue dedupe and actual pilots are outstanding. Browser page-close flush is best effort; app remains functional offline. No proof of anonymization or store-policy compliance; configure consent and disclosures before launch.

See [native integration notes](../sdk/NATIVE.md) and the [cross-language test vector](../sdk/protocol/vector.json). The reference TypeScript client sends only when `enabled` is true: pass the result of the app's consent policy (opt-in or default-on, see the native notes). The staging-only Node smoke script is `scripts/factory-smoke.mjs`.
