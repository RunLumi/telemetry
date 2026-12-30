# Adopting telemetry in an app or game

How to wire usage statistics into a product the right way. Every app, game, site and template we ship does this before its first release. The wire protocol is in [FACTORY.md](FACTORY.md) and the native contract is in [../sdk/NATIVE.md](../sdk/NATIVE.md). This page is the checklist an agent follows. Each product repo keeps a short copy in its own `AGENTS.md` and links here.

## Policy

- **On by default, with a Settings switch.** The owner decided this on 2026-12-19. A configured build starts without a prompt. The switch is called "Share anonymous usage statistics" (translated), lives in the app's own Settings, and is easy to find.
- **No config, no telemetry.** A build without endpoint and key never initializes, stores nothing and hides the switch.
- **Opt-out is real.** Turning the switch off wipes the queue and the install id, cancels sends in flight, and stays off across launches. Turning it on again makes a new install id.
- **Web honors signals.** Global Privacy Control and Do Not Track always disable it.
- **Anonymous means anonymous.** Never send content, text the person typed, names, file names, search terms, URLs, hardware identifiers, advertising identifiers or anything about a child's data. Never link events to an account.

## Events

Send only the allowlist: `first_open`, `session_start`, `session_end` (with `duration_seconds`), `active_day`, `telemetry_queue_loss` (with `dropped_count`). A product may add a few coarse events: `feature_used` with a short fixed `feature` name, through `trackFeature("export")`, and `app_error` with a short fixed `error_code`, through `trackError("export_write_failed")`. Never put a message, path or anything a person typed in either one. Each error code is sent once per session. `app_error` is diagnostic data, so a product that adds it must also declare that in its store labels and privacy text. Expose no general `track(anything)` to app code, and ask the owner before adding an event. A new event also needs its disclosure text, store labels and tests updated.

### Events that make the data useful

[The MCP server](MCP.md) can only find problems that an app reports. With the owner's approval, these answer the most:

| Question | Events |
|---|---|
| Which features matter? | `feature_used` with `feature` |
| Did a release break something? | `app_error` with `error_code` |
| Where do new people stop? | `onboarding_started`, `onboarding_completed` |
| Which level is too hard? | `level_started`, `level_completed`, `level_failed`, each with `level` |

Use the same names in every product, or the products cannot be compared.

## Configuration

Three build variables carry the config. They are the same for every product.

| Variable | Value |
|---|---|
| `TELEMETRY_ENDPOINT` | Base URL, `https://telemetry.runlumi.app`. No path and no query. |
| `TELEMETRY_KEY` | The shared client ingestion key, base64url, 43 characters. |
| `TELEMETRY_KID` | Key id, 1 to 32 of `A-Za-z0-9_-`. Currently `v1`. |

- The key is shared and is extractable from a shipped build. It only limits abuse. It is not the operator token and must never be confused with it.
- The owner's machine exports the three variables, so local release builds pick them up. CI release workflows read repository secrets with the same names. Expo web and mobile builds read the `EXPO_PUBLIC_` copies, and Astro or Vite sites read `PUBLIC_` copies, mapped from the same secrets.
- **Never** print, log, commit, paste or hardcode a value. **Never** read the owner's key backup folder. Tests use the public test vector key in `sdk/protocol/vector.json`. If a real value is missing, stop and ask the owner.
- A release build that lacks the config must fail loudly, unless the product has an explicit, documented opt-out such as `ALLOW_DARK_BUILD=1`. Do not let a store build ship silent by accident.
- Preview, emulator, smoke and test runs must not get the real key, or they create real events.

## App identity

The app id is the platform's own identifier: iOS bundle id, Android package name, Unity application identifier, a desktop manifest id or a web manifest id, lowercased. Use one id per product, not per platform, unless the platform field is enough. The server discovers an app on its first valid event, and limits discovery to 100 new app and environment pairs per day and 1000 in total. Releasing many new products on one day can hit that cap, so stagger large batches. Environments are `production` for store builds and `development` for debug builds that have config.

## Steps for a new product

1. Pick the client: TypeScript (`sdk/typescript`), Dart (`sdk/dart`, package `runlumi_telemetry`), or the native Swift, Kotlin and C# files that `sdk/NATIVE.md` describes. Prefer a copy already used in a sibling product of the same stack.
2. Wire the lifecycle: `first_open`, `session_start`, `active_day` across the UTC day rollover, `session_end`. Queue events in a bounded store (500 events, 256 KiB, 7 days), retry with jitter and `Retry-After`, preserve event ids.
3. Add the Settings switch with the standard text and translate it into every language the product ships. Place it where people look for privacy options.
4. Grant the network permission: Android `INTERNET`, macOS `network.client`, Windows `internetClient`, web CSP `connect-src`.
5. Declare the data: iOS privacy manifest (Product Interaction and Device ID, not linked, not tracking), App Store "Data Not Linked to You", Google Play Data safety ("App activity: App interactions" and "Device or other IDs", collected, not shared, encrypted in transit), Windows Partner Center usage data. The owner enters the store forms by hand, so write down the exact labels in the product's release docs.
6. Rewrite every claim that said "no data", "no analytics" or "no network": store text in all locales, the privacy policy, the site, `llms.txt`, README and legal docs. Keep claims that stay true, such as "no account", "no ads" and "your photos stay on this device".
7. Make the release build read the three variables, validate them without printing them, and fail when they are missing.
8. Test offline with the vector key: first launch sends `first_open` and `session_start` with no prompt, opt-out wipes and stays off, an unconfigured build sends nothing, no content reaches the payload. Add a guard test that fails when a product lacks the wiring.
9. Record the decision and the open items (legal review, native review of machine translations, store forms) in the product's decision log.

## Pitfalls we already hit

- **Test and CI differ from your machine.** A test that imports a dependency installed only in a subfolder passes locally and fails in CI. Run the root test command with the subfolder's `node_modules` moved away. Read file modes with GNU `stat -c` first, because BSD `stat -f` behaves differently on Linux.
- **Bundled font subsets.** A product that ships a Chinese or other script subset font must rebuild it after you add strings, or the new characters draw as boxes. macOS has system fonts, so the failure only shows on Linux CI.
- **Generated string tables.** When another change regenerates translation files, it can drop the telemetry strings. Re-run the product's sync tool and its drift check after merging `main`.
- **Translation gates.** Many repos require changed strings in every registered language. If the product ships fewer languages than the registry, record a reasoned exemption in the repo instead of faking files.
- **Package age guard.** The owner's machine blocks packages published less than 7 days ago. Never bypass it yourself. Ask the owner.
- **Do not start in a merged conflict.** Merge `main` into the branch before opening the PR, and rebuild generated output afterwards.

## What you cannot verify

State plainly in the PR what was not checked: real devices, signed builds, a real send to the live service, store form entry and native review of translations. Do not call telemetry "done" without saying so.
