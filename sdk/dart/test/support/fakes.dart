import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:runlumi_telemetry/runlumi_telemetry.dart';

/// Test-only key. The vector key from sdk/protocol/vector.json, not a real one.
const String testKey = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';

/// A decrypted request the fake transport received.
class SentBatch {
  SentBatch(this.url, this.body, this.payload);

  final Uri url;
  final Map<String, dynamic> body;
  final Map<String, dynamic> payload;

  List<Map<String, dynamic>> get events =>
      (payload['events'] as List<dynamic>).cast<Map<String, dynamic>>();
  List<String> get names => events.map((e) => e['name'] as String).toList();
}

/// Records and decrypts every POST, answering from a script.
class FakeTransport implements TelemetryTransport {
  FakeTransport({this.key = testKey, this.kid = 'v1'});

  final String key;
  final String kid;
  final List<SentBatch> sent = <SentBatch>[];
  final List<Future<TelemetryResponse> Function()> script =
      <Future<TelemetryResponse> Function()>[];
  Future<void>? lastAbort;
  Completer<TelemetryResponse>? hold;

  void reply(TelemetryResponse response) => script.add(() async => response);

  void fail() => script.add(() async => throw Exception('network down'));

  @override
  Future<TelemetryResponse> post(
    Uri url,
    String body, {
    required Future<void> abort,
  }) async {
    lastAbort = abort;
    final outer = jsonDecode(body) as Map<String, dynamic>;
    final clear = TelemetryWire.open(
      sealed: TelemetryWire.base64UrlDecode(outer['ciphertext'] as String),
      key: key,
      kid: outer['kid'] as String,
      nonce: TelemetryWire.base64UrlDecode(outer['nonce'] as String),
    );
    sent.add(
      SentBatch(
        url,
        outer,
        jsonDecode(utf8.decode(clear)) as Map<String, dynamic>,
      ),
    );
    final held = hold;
    if (held != null) return held.future;
    if (script.isEmpty) return const TelemetryResponse(202, body: '{}');
    return script.removeAt(0)();
  }
}

class FakeTimer implements Timer {
  FakeTimer(this.duration, this._callback);

  final Duration duration;
  final void Function() _callback;
  bool cancelled = false;
  bool fired = false;

  @override
  bool get isActive => !cancelled && !fired;

  @override
  int get tick => fired ? 1 : 0;

  @override
  void cancel() => cancelled = true;

  void fire() {
    if (!isActive) return;
    fired = true;
    _callback();
  }
}

/// Mutable UTC clock.
class FakeClock {
  FakeClock(this.now);

  DateTime now;

  DateTime call() => now;

  void advance(Duration d) => now = now.add(d);
}

/// Everything a client test needs.
class Harness {
  Harness({
    DateTime? start,
    TelemetryOptions? options,
    bool enabled = true,
    MemoryTelemetryStorage? storage,
    int seed = 1,
  })  : clock = FakeClock(start ?? DateTime.utc(2026, 12, 14, 12)),
        storage = storage ?? MemoryTelemetryStorage(),
        transport = FakeTransport(),
        timers = <FakeTimer>[],
        random = Random(seed),
        options = options ??
            const TelemetryOptions(
              endpoint: 'https://telemetry.example.test',
              key: testKey,
              app: 'com.example.app',
              platform: TelemetryPlatform.android,
              version: '1.2.3',
              os: '14',
              device: 'phone',
              locale: 'en-US',
              distribution: 'direct',
            ),
        initiallyEnabled = enabled {
    client = create();
  }

  final FakeClock clock;
  final MemoryTelemetryStorage storage;
  final FakeTransport transport;
  final List<FakeTimer> timers;
  final Random random;
  final TelemetryOptions options;
  final bool initiallyEnabled;
  late Telemetry client;

  Telemetry create({bool? enabled}) => Telemetry(
        options: options,
        storage: storage,
        transport: transport,
        clock: clock.call,
        random: random,
        timerFactory: (d, cb) {
          final t = FakeTimer(d, cb);
          timers.add(t);
          return t;
        },
        enabled: enabled ?? initiallyEnabled,
      );

  List<FakeTimer> get activeTimers => timers.where((t) => t.isActive).toList();

  /// Fires the earliest pending timer, as the real clock would, and waits for
  /// any request it starts.
  Future<void> fireTimer() async {
    activeTimers.first.fire();
    await client.flush();
  }

  /// Every event decrypted so far, in send order.
  List<Map<String, dynamic>> get sentEvents =>
      <Map<String, dynamic>>[for (final b in transport.sent) ...b.events];

  /// Flushes until the queue is empty.
  Future<void> drain() async {
    for (var i = 0; i < 20 && client.pendingEventCount > 0; i++) {
      await client.flush();
    }
  }
}

Uint8List bytesOf(int n) => Uint8List(n);
