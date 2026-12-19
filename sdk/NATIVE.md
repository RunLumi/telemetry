# Native integration status

The Swift, Android Kotlin and C# files in this directory implement the encryption envelope only, not complete native lifecycle SDKs. They are preview source and must be compiled on the real target. In particular Unity Mono/IL2CPP and WebGL cannot be assumed to support AesGcm. Do not ship until tested. Use the TypeScript client directly on web; for Expo/RN supply tested crypto/storage adapters. The deterministic test-only vector in protocol/vector.json was generated with Node/OpenSSL; fixed nonces must never be used in production.

## Factory integration contract

- Inject one endpoint, ingestion key and key ID through build configuration. Never commit a real key or use the operator token.
- Derive app identifier from Bundle.main.bundleIdentifier, Android Context.packageName, Unity Application.identifier, desktop manifest, or a web manifest ID. Lowercase; use an explicit override only for intentional grouping. No backend registration.
- Evaluate the app's consent policy before initializing. Two policies are supported. Opt-in: start disabled until the user turns it on. Default-on: start enabled in configured builds and show a Settings switch, on by default, that the user can turn off at any time. A build without endpoint and key never initializes. On the web, Global Privacy Control and Do Not Track always disable it. The app's privacy text and store labels must state which policy it uses. Generate a random install UUID, session UUID and per-event UUID; persist installation and bounded unsent queue within each app/environment. Do not read hardware or advertising IDs.
- Wire first_open, session_start, active_day across UTC rollover, session_end and explicit track calls. Keep payload names and properties allowlisted and free of user content. Native app logic must not wait for telemetry.
- Send encrypted batches in background, retry with jitter and Retry-After, preserve event IDs, prune after 7 days, bound 500 events/256 KiB. Opt-out clears the queue and install ID and stops future sends. Never send when the policy resolves to disabled.
- Pilot on a real device and verify automatic discovery, exact activity, dedupe, offline recovery, background lifecycle, opt-out and queue bounds before adding to all templates.
- Native apps must run functional tests on real Apple, Android, and Unity target runtimes. These transport helpers do not satisfy M3 alone.

Staging smoke: see scripts/factory-smoke.mjs. Set TELEMETRY_CONFIRM_STAGING=yes only for a dedicated test deployment. It sends one synthetic install, checks duplicate and unauthorized reads, then deletes the synthetic install.

## Dart / Flutter (sdk/dart)

`sdk/dart` is the package `runlumi_telemetry`. Unlike the Swift, Kotlin and C# files it is a full client with the same behavior as `sdk/typescript/index.ts`: consent gating, install, session and event UUIDs, a queue bounded at 500 events and 256 KiB, a seven day prune, retry with jitter and `Retry-After`, and opt-out that clears the queue. It is pure Dart and does not depend on Flutter.

- Crypto: `package:pointycastle` (`GCMBlockCipher` with `AESEngine`), pure Dart, synchronous, so every platform including web uses one code path. It is checked against `protocol/vector.json` in `test/wire_test.dart`. The `cryptography` package was not chosen because its API is async and it needs `cryptography_flutter` for native speed, which this payload size does not justify. Transport is `package:http`.
- Inject `TelemetryStorage` (synchronous reads, for example a preloaded `SharedPreferences`), `TelemetryTransport`, a clock, `Random` and a timer factory. There is no default storage, so pass one (`MemoryTelemetryStorage` is for tests).
- The client starts disabled. Pass `enabled: true` only after the user opts in, and call `setEnabled(false)` on opt-out. Call `foreground()`, `heartbeat()` (about once a minute while foregrounded) and `background()` from the app lifecycle.
- Differences from the TypeScript client: re-enabling consent emits `first_open` for the new install id, and the default `sdk_version` is `dart-1.0.0-preview`.
- Not covered: real device runs, HTTP-date `Retry-After`, and background execution after the app is suspended (events wait in the queue until the next foreground).

```dart
final client = Telemetry(
  options: const TelemetryOptions(
    endpoint: 'https://telemetry.example.com',
    key: String.fromEnvironment('TELEMETRY_KEY'),
    kid: String.fromEnvironment('TELEMETRY_KID', defaultValue: 'v1'),
    app: 'com.example.app',
    platform: TelemetryPlatform.android,
  ),
  storage: storage, // your TelemetryStorage
  enabled: userOptedIn,
);
client.foreground();
client.track('feature_used', {'feature': 'export'});
```

Run the tests with `cd sdk/dart && dart pub get && dart test`.
