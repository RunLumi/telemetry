# RunLumi Telemetry — roadmap and feature plan

Status: implementation in progress; see progress below. Preserve upstream MIT attribution and the single-Worker deployment. This roadmap intentionally supersedes conflicting upstream design invariants only as the relevant milestone lands; update AGENTS.md, README, generated docs and tests in the same implementation PR.

## Mission

Make first-party product analytics a default capability of every RunLumi app and game, with no account, no per-app backend setup, no Firebase dependency and no impact on offline functionality. One deployment supports hundreds of products. Optimize for decisions about retention, feature adoption, reliability and revenue, not surveillance.

## Developer experience (P0)

One deployment-wide configuration: endpoint + shared ingestion key. Each SDK derives the product slug automatically from the native bundle/package/application identifier (Unity Application.identifier, Apple bundle identifier, Android applicationId, desktop manifest identifier); explicit override only for cross-platform grouping. Use a stable canonical namespace, validate length/charset and reject collisions; separate dev/staging from production. Web/CLI may require a stable manifest identifier. No dashboard registration, per-project keys or manual creation calls. An app appears automatically after its first accepted event; never return project admin credentials to clients.

Proposed APIs (not shipped):
```swift
Telemetry.start(endpoint: endpoint, key: sharedKey)
Telemetry.track("export_completed")
```
```csharp
Telemetry.Start(endpoint, sharedKey);
Telemetry.Track("level_completed", new { level = 5 });
```
```typescript
Telemetry.start({ endpoint, key: sharedKey });
Telemetry.track("feature_used", { feature: "export" });
```
SDK defaults handle install identity, app metadata, foreground sessions, consent/opt-out, bounded persistence, batching, retries and encryption. Initialization must be nonblocking and idempotent. Factory templates carry the same configuration via build settings; never commit actual keys to public repos.

## Protocol and security

Introduce POST /v1/ingest, versioned batch envelope. HTTPS mandatory. Support the requested shared-key encrypted payload mode using standard AES-256-GCM, a fresh CSPRNG 96-bit nonce for every encryption, authenticated version/key-id/path as AAD, base64url encoding, independent key derivation via HKDF-SHA256 if needed, and published cross-language test vectors. Envelope fields: v, kid, nonce, ciphertext (including authentication tag). Plaintext: app identifier, platform, environment, SDK version, batch UUID, sent_at, bounded events with event UUID, occurred_at, random installation UUID, session UUID, allowed metadata/properties. Retries preserve event UUIDs; never reuse a nonce to encrypt modified plaintext. Authenticate before parsing/decompressing inner payload; enforce strict outer/inner size limits. No custom cryptography.

Critical limitation: any shared symmetric key embedded in distributed apps is extractable, so encryption is defense in depth, not trustworthy client authentication or protection against a malicious app with the key. One leaked key affects the entire portfolio. TLS already protects transport. Treat key as public-ish ingestion capability, never an admin credential. Offer a simpler TLS-only mode if application-layer encryption adds no threat-model benefit; optional public-key envelope encryption later if confidentiality from other clients matters (does not authenticate clients). Keep server-only secrets for hashing and administration separate. Support key IDs, overlap during rotation, revocation and emergency disable; no expectation that rotation instantly reaches offline clients.

Use durable/global rate and quota enforcement (Cloudflare rate limiting or Durable Objects where justified), per-app and global budgets, bounded new-app creation, quarantine anomalous slugs and traffic, timestamp bounds, idempotent replay handling, schema allowlists, no unbounded cardinality, no raw payload logging. Public client claims and revenue events are untrusted; mark suspect data. Optional attestation or per-app credentials only if abuse warrants it, never mandatory in baseline. Dashboard and read/admin API private by default via Cloudflare Access or separate server-side credentials; legacy public routes and token-returning ingestion must be disabled in factory mode, including OTLP, docs/stats/import endpoints as applicable. Preserve upstream mode explicitly, not as a bypass. Operator owns all automatically discovered projects.

## Events and privacy

Automatic: first_open, session_start, active_day heartbeat on foreground across UTC midnight, best-effort session_end. Capture platform, app version/build, OS major/version, device category, optional coarse device model, locale and coarse country from Cloudflare (never persist IP/UA). Session duration is approximate; distinguish foreground time from background; do not count telemetry retries as activity.

Common: onboarding_started/completed, feature_used (stable feature name), paywall_viewed, purchase_completed, subscription_started, review_prompt_shown, app_error (allowlisted error code only). Games: game_started/completed/abandoned, level_started/completed/failed, tutorial_completed, achievement_unlocked, ad_impression, rewarded_ad_completed. Revenue: currency, integer minor units or explicit micro-unit convention, source and transaction dedupe; label client-reported gross estimates, reconcile with stores/ad networks later. No free text, audio, documents, email, advertising identifiers, fingerprinting or cross-app identity. Random per-install ID persisted locally; HMAC with server-only key and app namespace; no raw ID retention, no IP/UA fallback. IDs are pseudonymous; reinstall/reset may create new installation. Respect consent/region policy, platform disclosures and DO_NOT_TRACK where applicable; opt-out clears queue and prevents sends. Provide deletion/reset workflow and retention documentation. Offline functionality unaffected; cap queue (e.g. 500 events/256 KiB, 7 days), evict oldest, exponential backoff + jitter, honor Retry-After, no retry on permanent invalid payloads. Flush on foreground/background best effort, no continuous polling. Never block main thread.

## Data and metrics

Keep Analytics Engine for sampled event/dimension exploration, not exact uniques. D1 exact mode: unique (app, environment, UTC day, hashed install) activity rows, upsert once per active install/day with idempotent batch writes; first-seen cohort state with documented retention; exact distinct rolling 7/30-day counts across daily records (never sum DAU), cohort D1/D7/D30/D90 return on exact offset, denominator only mature cohorts. DAU = accepted active installations on UTC day; MAU = distinct in trailing 30 UTC days; WAU = trailing 7. New installs = first observed accepted installation, not store downloads. Portfolio totals sum app installations, not unique humans. Distinguish active installs from sessions, events and store downloads. Track late arrivals by occurrence time within bounded window, recompute impacted rollups, expose freshness and incomplete days. Legacy historical AE aggregates may be sampled; label separately, never imply exact backfill. Exact mode must revise upstream no-D1-hot-path invariant deliberately; measure D1 write amplification, indexes, reads/storage and CPU. Retain daily identity data 90 days or configurable documented period sufficient for cohort calculation (D90 requires first-seen and day-90 observation); retain nonidentifying aggregates longer; bounded purge jobs. Event dedupe TTL covers accepted retry window; avoid claiming exactly-once AE event totals where no transactional guarantee exists. Report dropped/duplicate/late events, queue health and sampled versus exact metrics.

Dashboard: private portfolio overview, per-app drilldown, date filter, platform/version/device/country, DAU/WAU/MAU, new installs, stickiness, retention cohorts, sessions, event counts, feature funnels and revenue estimates; rank apps by growth/retention, flag release regressions only with minimum sample sizes. Accessible mobile-friendly server-rendered Hono JSX, preserve tiny upstream UI; no framework rewrite. Read-only scoped JSON API and optional MCP later; no public installation-level export.

## Milestones (all pending)

- [ ] M0 Audit upstream routes/schema/crypto/CI and license; baseline tests; threat model and protocol ADR; preserve existing deployment CLI (cf, not Wrangler unless ADR changes it).
- [ ] M1 Zero-registration encrypted batch ingestion, auto-derived identity contract, deployment-wide key rotation, private operator dashboard/API, global abuse budgets, legacy route isolation. Test bad tags, nonce handling, wrong keys, replay, races, slug collisions, unauthorized reads and legacy bypasses.
- [ ] M2 Exact D1 active-install metrics, retention, late-event repair, dedupe, retention cleanup and migration from AE-only legacy rollups. Golden fixtures across UTC boundaries, overlapping windows, reinstalls, duplicates and immature cohorts.
- [ ] M3 Reference HTTP protocol + SDKs: Swift (iOS/macOS), Kotlin (Android), TypeScript (React Native/Expo/web), C# (Unity/Windows); add Flutter/Godot/Tauri adapters based on actual factory stacks. Native lifecycle, durable queue, opt-out, crypto interoperability and no blocking calls. Publish install snippets and versioned packages.
- [ ] M4 Portfolio dashboard, events, device breakdowns, funnels and revenue estimates; release/version comparisons and data quality indicators.
- [ ] M5 Integrate starter templates in app-foundry, game-foundry, mac-foundry and Windows factory as applicable; agent playbook, automated integration checks. Pilot one real app and one game before mass rollout.
- [ ] M6 Load/cost/security/privacy validation, one-command deployment and migration/rollback documentation, operational alerts; tagged stable release. Optional read-only MCP and store reconciliation after pilot success.

## Release gates and stop conditions

Target integration under 60 seconds with existing template; no per-app backend steps, no admin token in client; SDK adds no mandatory heavy dependency (measure binary size, startup, battery and network rather than promise a universal size). Offline/opt-out/retry tests pass across supported platforms. Golden DAU/MAU and retention fixtures reconcile exactly for accepted activity; duplicate retries do not inflate exact metrics. Test private read/admin routes and adversarial ingestion; quota exhaustion fails safely without affecting app UX. Load-test 1k/10k/100k DAU scenarios with realistic batching, distinct counting and retention; target <= USD 5/month at 10k DAU only if measured billable usage supports it, publish assumptions and limits. Validate current Cloudflare quotas before release. Stop adding scope until two real pilots report reliable metrics over at least seven days. No session replay, ad attribution, push messaging, remote config, cross-app tracking or complex marketing automation in baseline.

## Agent execution

Read AGENTS.md and this roadmap before changes. Implement smallest vertical slice, add regression tests, run bun test and bun run typecheck, smoke-test staging, record evidence and remaining blockers in this file. Never deploy or modify factory repositories without appropriate authorization. Keep migrations reversible or document recovery; preserve upstream attribution and contribute portable fixes upstream where practical. A checked milestone requires passing tests and linked evidence, not merely generated code.

## Implementation progress — core preview

- Source implemented: factory-mode routing, AES-GCM envelope, automatic discovery, separate admin authentication, exact D1 rolling unique counts, mature cohort returns, event dedupe, transactional event/app quotas, raw and identity cleanup, basic private dashboard and JSON API, client-reported revenue summaries, operator install deletion, TypeScript reference client and browser adapter.
- Design change: D1-only preview simplifies atomicity; AE offload, long-term aggregate storage and scalable rollup queries are pending. Existing legacy AE remains opt-in. Factory mode uses HTTP Basic/Bearer with a separate operator secret; Cloudflare Access is optional. Hono routes remain intact for legacy; factory HTML is minimal server-rendered markup.
- Added regression tests; full Bun/Cloudflare CI and staging deployment not yet verified. M0–M6 remain unchecked until their respective acceptance gates pass. Native Swift/Kotlin/Unity/Expo integration, edge volumetric controls, cost benchmarks and real pilot data are outstanding.

- Added test-only interoperable AES-GCM fixture generated independently with Node/OpenSSL, native wire helpers (not complete SDKs), native integration contract, and a staging smoke script. Require explicit consent in the TypeScript SDK and Bearer authentication for operator mutations. Native compilation, full lifecycle SDKs and staging smoke remain unverified.

- Hardened opt-out against in-flight encryption/re-enable races; added a regression test. Increased bounded daily pruning capacity to cover the configured accepted-event ceiling in principle (actual D1 runtime/write limits still require staging validation); added installation deletion index.

- Added insight queries (release health, error codes, funnels, session length, ranked opportunities across apps) and a read-only MCP server with its own token; see docs/MCP.md. Added `trackFeature` and `trackError` to the TypeScript and Dart clients and a count of refused properties at ingestion. Existing apps do not send `app_error` until they adopt it. Not yet verified: the live deployment and real D1 row-read cost.
