# Native integration status

The Swift, Android Kotlin and C# files in this directory implement the encryption envelope only, not complete native lifecycle SDKs. They are preview source and must be compiled on the real target. In particular Unity Mono/IL2CPP and WebGL cannot be assumed to support AesGcm. Do not ship until tested. Use the TypeScript client directly on web; for Expo/RN supply tested crypto/storage adapters. The deterministic test-only vector in protocol/vector.json was generated with Node/OpenSSL; fixed nonces must never be used in production.

## Factory integration contract

- Inject one endpoint, ingestion key and key ID through build configuration. Never commit a real key or use the operator token.
- Derive app identifier from Bundle.main.bundleIdentifier, Android Context.packageName, Unity Application.identifier, desktop manifest, or a web manifest ID. Lowercase; use an explicit override only for intentional grouping. No backend registration.
- Evaluate consent policy before initializing; start disabled unless explicitly enabled. Generate a random install UUID, session UUID and per-event UUID; persist installation and bounded unsent queue within each app/environment. Do not read hardware or advertising IDs.
- Wire first_open, session_start, active_day across UTC rollover, session_end and explicit track calls. Keep payload names and properties allowlisted and free of user content. Native app logic must not wait for telemetry.
- Send encrypted batches in background, retry with jitter and Retry-After, preserve event IDs, prune after 7 days, bound 500 events/256 KiB. Opt-out clears the queue and stops future sends. Never send if consent is missing.
- Pilot on a real device and verify automatic discovery, exact activity, dedupe, offline recovery, background lifecycle, opt-out and queue bounds before adding to all templates.
- Native apps must run functional tests on real Apple, Android, and Unity target runtimes. These transport helpers do not satisfy M3 alone.

Staging smoke: see scripts/factory-smoke.mjs. Set TELEMETRY_CONFIRM_STAGING=yes only for a dedicated test deployment. It sends one synthetic install, checks duplicate and unauthorized reads, then deletes the synthetic install.
