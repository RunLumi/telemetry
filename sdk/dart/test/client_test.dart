import 'dart:async';
import 'dart:convert';

import 'package:runlumi_telemetry/runlumi_telemetry.dart';
import 'package:test/test.dart';

import 'support/fakes.dart';

const _uuidPattern =
    r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';

void main() {
  group('consent gating', () {
    test('is off by default and does nothing at all', () async {
      final h = Harness(enabled: false);
      h.client
        ..foreground()
        ..track('feature_used', <String, Object?>{'feature': 'x'})
        ..heartbeat()
        ..background();
      await h.client.flush();
      expect(h.client.isEnabled, isFalse);
      expect(h.client.pendingEventCount, 0);
      expect(h.transport.sent, isEmpty);
      expect(h.timers, isEmpty);
      expect(h.storage.snapshot, isEmpty);
      expect(h.client.installationIdForPrivacy(), isNull);
    });

    test('a default-constructed client is disabled', () {
      final storage = MemoryTelemetryStorage();
      final client = Telemetry(
        options: Harness().options,
        storage: storage,
        transport: FakeTransport(),
      );
      expect(client.isEnabled, isFalse);
      expect(storage.snapshot, isEmpty);
    });

    test('startup while disabled wipes leftover queue and install id', () {
      final storage = MemoryTelemetryStorage()
        ..write('telemetry:v1:com.example.app:production:queue', '[]')
        ..write('telemetry:v1:com.example.app:production:install', 'x');
      Harness(enabled: false, storage: storage);
      expect(storage.snapshot.keys.where((k) => k.endsWith('queue')), isEmpty);
      expect(
        storage.snapshot.keys.where((k) => k.endsWith('install')),
        isEmpty,
      );
    });

    test('a persisted opt-out beats enabled: true', () {
      final storage = MemoryTelemetryStorage()
        ..write('telemetry:v1:com.example.app:production:disabled', '1');
      final h = Harness(storage: storage);
      expect(h.client.isEnabled, isFalse);
      h.client.track('feature_used');
      expect(h.client.pendingEventCount, 0);
    });

    test('opt-out clears the queue, install id and cancels the timer', () {
      final h = Harness()..client.foreground();
      expect(h.client.pendingEventCount, greaterThan(0));
      final install = h.client.installationIdForPrivacy();
      expect(install, isNotNull);

      h.client.setEnabled(false);

      expect(h.client.isEnabled, isFalse);
      expect(h.client.pendingEventCount, 0);
      expect(h.client.installationIdForPrivacy(), isNull);
      expect(h.activeTimers, isEmpty);
      final keys = h.storage.snapshot;
      expect(keys['telemetry:v1:com.example.app:production:disabled'], '1');
      expect(keys.containsKey('telemetry:v1:com.example.app:production:queue'),
          isFalse);
      expect(
          keys.containsKey('telemetry:v1:com.example.app:production:install'),
          isFalse);

      h.client
        ..track('feature_used')
        ..foreground();
      expect(h.client.pendingEventCount, 0);
    });

    test('re-enabling mints a new unlinked install id and first_open',
        () async {
      final h = Harness();
      final before = h.client.installationIdForPrivacy();
      h.client.setEnabled(false);
      h.client.setEnabled(true);
      final after = h.client.installationIdForPrivacy();
      expect(after, isNotNull);
      expect(after, isNot(before));
      expect(
          h.storage.snapshot.keys.any((k) => k.endsWith('disabled')), isFalse);
      h.client.foreground();
      await h.drain();
      expect(h.sentEvents.map((e) => e['name']),
          <String>['first_open', 'session_start']);
    });

    test('opt-out during a request discards the response and aborts it',
        () async {
      final h = Harness();
      h.transport.hold = Completer<TelemetryResponse>();
      h.client.foreground();
      final flushing = h.client.flush();
      await Future<void>.delayed(Duration.zero);
      expect(h.transport.sent, hasLength(1));
      var aborted = false;
      unawaited(h.transport.lastAbort!.then((_) => aborted = true));

      h.client.setEnabled(false);
      await Future<void>.delayed(Duration.zero);
      expect(aborted, isTrue);

      h.transport.hold!.complete(const TelemetryResponse(202, body: '{}'));
      await flushing;
      expect(h.client.pendingEventCount, 0);
      expect(h.activeTimers, isEmpty);
    });

    test('opt-out then opt-in does not reuse the cancelled abort signal',
        () async {
      final h = Harness()
        ..client.setEnabled(false)
        ..client.setEnabled(true)
        ..client.foreground();
      var aborted = false;
      h.transport.hold = Completer<TelemetryResponse>();
      final flushing = h.client.flush();
      await Future<void>.delayed(Duration.zero);
      unawaited(h.transport.lastAbort!.then((_) => aborted = true));
      await Future<void>.delayed(Duration.zero);
      expect(aborted, isFalse);
      h.transport.hold!.complete(const TelemetryResponse(202, body: '{}'));
      await flushing;
      expect(h.client.pendingEventCount, 0);
    });
  });

  group('identity and events', () {
    test('first launch records first_open with a v4 install id', () {
      final h = Harness();
      expect(h.client.installationIdForPrivacy(), matches(_uuidPattern));
      expect(h.client.pendingEventCount, 1);
    });

    test('install id persists across restarts, first_open fires once',
        () async {
      final h = Harness();
      final install = h.client.installationIdForPrivacy();
      final restarted = h.create();
      expect(restarted.installationIdForPrivacy(), install);
      expect(restarted.pendingEventCount, 1);
      restarted.foreground();
      await restarted.flush();
      await restarted.flush();
      expect(
        h.sentEvents.map((e) => e['name']),
        <String>['first_open', 'session_start'],
      );
    });

    test('ids are v4 UUIDs, sessions rotate, occurred_at is UTC millis',
        () async {
      final h = Harness();
      h.client.foreground();
      h.clock.advance(const Duration(minutes: 5));
      h.client
        ..background()
        ..foreground();
      await h.drain();
      final events = h.sentEvents;
      for (final e in events) {
        expect(e['id'], matches(_uuidPattern));
        expect(e['install_id'], matches(_uuidPattern));
      }
      final sessions = events
          .map((e) => e['session_id'] as String)
          .where((s) => s.isNotEmpty)
          .toSet();
      expect(sessions, hasLength(2));
      expect(events.first['session_id'], '');
      expect(
        events.first['occurred_at'],
        DateTime.utc(2026, 12, 14, 12).millisecondsSinceEpoch,
      );
      expect(
        events.last['occurred_at'],
        h.clock.now.millisecondsSinceEpoch,
      );
      expect(events.map((e) => e['id']).toSet(), hasLength(events.length));
    });

    test('session_end carries whole seconds of foreground time', () async {
      final h = Harness()..client.foreground();
      h.clock.advance(const Duration(seconds: 90, milliseconds: 400));
      h.client.background();
      await h.drain();
      final end = h.sentEvents.firstWhere((e) => e['name'] == 'session_end');
      expect(end['props'], <String, Object>{'duration_seconds': 90});
      expect(end['session_id'], isNotEmpty);
    });

    test(
        'foreground twice is one session, background without foreground is nothing',
        () {
      final h = Harness()..client.background();
      expect(h.client.pendingEventCount, 1);
      h.client
        ..foreground()
        ..foreground();
      expect(h.client.pendingEventCount, 2);
    });

    test('heartbeat emits active_day once per UTC rollover', () async {
      final h = Harness(start: DateTime.utc(2026, 12, 14, 23, 59))
        ..client.foreground();
      h.client.heartbeat();
      h.clock.advance(const Duration(minutes: 2));
      h.client
        ..heartbeat()
        ..heartbeat();
      await h.drain();
      final names = h.sentEvents.map((e) => e['name']);
      expect(names.where((n) => n == 'active_day'), hasLength(1));
    });

    test('heartbeat does nothing in the background', () {
      final h = Harness(start: DateTime.utc(2026, 12, 14, 23, 59));
      h.clock.advance(const Duration(minutes: 2));
      h.client.heartbeat();
      expect(h.client.pendingEventCount, 1);
    });

    test('track rejects free-text names and strips disallowed properties',
        () async {
      final h = Harness()
        ..client.track('has spaces')
        ..client.track('feature_used', <String, Object?>{
          'feature': 'export',
          'note': 'private words',
          'name': 'Grandma',
        });
      await h.client.flush();
      final events = h.transport.sent.single.events;
      expect(
          events.map((e) => e['name']), <String>['first_open', 'feature_used']);
      expect(events.last['props'],
          <String, Object>{'feature': 'export', 'refused_count': 2});
      expect(jsonEncode(h.transport.sent.single.payload),
          isNot(contains('Grandma')));
    });

    test('metadata and top level fields are carried', () async {
      final h = Harness();
      await h.client.flush();
      final batch = h.transport.sent.single;
      expect(batch.payload['app'], 'com.example.app');
      expect(batch.payload['environment'], 'production');
      expect(batch.payload['platform'], 'android');
      expect(batch.payload['version'], '1.2.3');
      expect(batch.payload['os'], '14');
      expect(batch.payload['device'], 'phone');
      expect(batch.payload['locale'], 'en-US');
      expect(batch.events.single['metadata'], <String, Object>{
        'version': '1.2.3',
        'os': '14',
        'device': 'phone',
        'locale': 'en-US',
        'sdk_version': 'dart-1.0.0-preview',
        'distribution': 'direct',
      });
    });

    test('app and environment namespace the storage keys', () {
      final storage = MemoryTelemetryStorage();
      final a = Harness(storage: storage);
      expect(storage.snapshot.keys,
          everyElement(startsWith('telemetry:v1:com.example.app:production:')));
      expect(a.client.isEnabled, isTrue);
    });
  });

  group('wire', () {
    test('posts an encrypted envelope to /v1/ingest', () async {
      final h = Harness();
      await h.client.flush();
      final batch = h.transport.sent.single;
      expect(batch.url.toString(), 'https://telemetry.example.test/v1/ingest');
      expect(
          batch.body.keys.toSet(), <String>{'v', 'kid', 'nonce', 'ciphertext'});
      expect(batch.body['v'], 1);
      expect(batch.body['kid'], 'v1');
      expect(
        TelemetryWire.base64UrlDecode(batch.body['nonce'] as String),
        hasLength(12),
      );
      expect(jsonEncode(batch.body), isNot(contains('com.example.app')));
    });

    test('a trailing slash on the endpoint does not double up', () async {
      final h = Harness(
        options: const TelemetryOptions(
          endpoint: 'https://telemetry.example.test/',
          key: testKey,
          app: 'com.example.app',
          platform: TelemetryPlatform.ios,
        ),
      );
      await h.client.flush();
      expect(h.transport.sent.single.url.path, '/v1/ingest');
    });

    test('every request uses a fresh nonce', () async {
      final h = Harness();
      h.transport
        ..reply(const TelemetryResponse(503))
        ..reply(const TelemetryResponse(202));
      await h.client.flush();
      h.clock.advance(const Duration(hours: 2));
      await h.client.flush();
      expect(h.transport.sent, hasLength(2));
      expect(
        h.transport.sent[0].body['nonce'],
        isNot(h.transport.sent[1].body['nonce']),
      );
    });

    test('plain http endpoints never send', () async {
      final h = Harness(
        options: const TelemetryOptions(
          endpoint: 'http://telemetry.example.test',
          key: testKey,
          app: 'com.example.app',
          platform: TelemetryPlatform.ios,
        ),
      );
      await h.client.flush();
      expect(h.transport.sent, isEmpty);
    });

    test('a malformed key never sends', () async {
      final h = Harness(
        options: const TelemetryOptions(
          endpoint: 'https://telemetry.example.test',
          key: 'short',
          app: 'com.example.app',
          platform: TelemetryPlatform.ios,
        ),
      );
      await h.client.flush();
      expect(h.transport.sent, isEmpty);
      expect(h.client.pendingEventCount, 1);
    });

    test('batches hold at most 25 events and the rest follow', () async {
      final h = Harness();
      for (var i = 0; i < 59; i++) {
        h.client.track('feature_used');
      }
      await h.client.flush();
      expect(h.transport.sent.single.events, hasLength(25));
      expect(h.client.pendingEventCount, 35);
      await h.client.flush();
      await h.client.flush();
      expect(h.transport.sent.map((b) => b.events.length), <int>[25, 25, 10]);
      expect(h.client.pendingEventCount, 0);
    });

    test('a batch is trimmed so the cleartext stays under 16 KiB', () async {
      final h = Harness(
        options: TelemetryOptions(
          endpoint: 'https://telemetry.example.test',
          key: testKey,
          app: 'com.example.app',
          platform: TelemetryPlatform.android,
          build: 'b' * 1000,
        ),
      );
      for (var i = 0; i < 30; i++) {
        h.client.track('feature_used');
      }
      await h.client.flush();
      final sent = h.transport.sent.single;
      expect(sent.events.length, lessThan(25));
      expect(
        utf8.encode(jsonEncode(sent.payload)).length,
        lessThanOrEqualTo(TelemetryWire.maxPlaintextBytes),
      );
    });

    test('a single event larger than 16 KiB is dropped and counted', () async {
      final h = Harness(
        options: TelemetryOptions(
          endpoint: 'https://telemetry.example.test',
          key: testKey,
          app: 'com.example.app',
          platform: TelemetryPlatform.android,
          build: 'b' * 17000,
        ),
      );
      await h.client.flush();
      expect(h.transport.sent, isEmpty);
      expect(h.client.pendingEventCount, 0);
    });
  });

  group('server responses', () {
    test('202 removes the batch and resets backoff', () async {
      final h = Harness();
      h.transport.reply(const TelemetryResponse(202, body: '{"accepted":1}'));
      await h.client.flush();
      expect(h.client.pendingEventCount, 0);
      expect(
        h.storage.snapshot['telemetry:v1:com.example.app:production:queue'],
        '[]',
      );
    });

    test('400, 413 and 415 drop the batch and report queue loss', () async {
      for (final status in <int>[400, 413, 415]) {
        final h = Harness();
        h.client.track('feature_used');
        h.transport.reply(TelemetryResponse(status));
        await h.client.flush();
        expect(h.client.pendingEventCount, 0, reason: 'status $status');

        h.client
          ..foreground()
          ..track('feature_used');
        await h.drain();
        final loss =
            h.sentEvents.firstWhere((e) => e['name'] == 'telemetry_queue_loss');
        expect(loss['props'], <String, Object>{'dropped_count': 2});
      }
    });

    test('rejected events in a 202 are counted as loss', () async {
      final h = Harness();
      h.transport.reply(const TelemetryResponse(202, body: '{"rejected":1}'));
      await h.client.flush();
      h.client.foreground();
      await h.drain();
      final loss =
          h.sentEvents.firstWhere((e) => e['name'] == 'telemetry_queue_loss');
      expect(loss['props'], <String, Object>{'dropped_count': 1});
    });

    test('an unreadable 202 body is not a loss', () async {
      final h = Harness();
      h.transport.reply(const TelemetryResponse(202, body: 'not json'));
      await h.client.flush();
      h.client.foreground();
      await h.drain();
      expect(
        h.sentEvents.where((e) => e['name'] == 'telemetry_queue_loss'),
        isEmpty,
      );
    });

    test('429 honours Retry-After and keeps the events', () async {
      final h = Harness();
      h.transport.reply(
        const TelemetryResponse(
          429,
          headers: <String, String>{'retry-after': '120'},
        ),
      );
      await h.fireTimer();
      expect(h.client.pendingEventCount, 1);
      expect(h.activeTimers.single.duration, const Duration(seconds: 120));

      h.clock.advance(const Duration(seconds: 119));
      await h.fireTimer();
      expect(h.transport.sent, hasLength(1));

      h.clock.advance(const Duration(seconds: 2));
      await h.fireTimer();
      expect(h.transport.sent, hasLength(2));
      expect(h.client.pendingEventCount, 0);
    });

    test('429 without a usable Retry-After waits 60 seconds', () async {
      final h = Harness();
      h.transport.reply(const TelemetryResponse(429));
      await h.fireTimer();
      expect(h.activeTimers.single.duration, const Duration(seconds: 60));
    });

    test('Retry-After is capped at 24 hours', () async {
      final h = Harness();
      h.transport.reply(
        const TelemetryResponse(
          429,
          headers: <String, String>{'retry-after': '999999'},
        ),
      );
      await h.fireTimer();
      expect(h.activeTimers.single.duration, const Duration(hours: 24));
    });

    test('503 and 401 back off with exponential delay plus jitter', () async {
      for (final status in <int>[503, 401]) {
        final h = Harness();
        h.transport
          ..reply(TelemetryResponse(status))
          ..reply(TelemetryResponse(status));
        await h.fireTimer();
        final first = h.activeTimers.single.duration;
        expect(first, greaterThanOrEqualTo(const Duration(seconds: 2)));
        expect(first, lessThan(const Duration(seconds: 3)));
        h.clock.advance(first);
        await h.fireTimer();
        final second = h.activeTimers.single.duration;
        expect(second, greaterThanOrEqualTo(const Duration(seconds: 4)));
        expect(second, lessThan(const Duration(seconds: 5)));
        expect(h.client.pendingEventCount, 1);
      }
    });

    test('network exceptions back off and keep the events', () async {
      final h = Harness();
      h.transport.fail();
      await h.fireTimer();
      expect(h.client.pendingEventCount, 1);
      expect(
        h.activeTimers.single.duration,
        greaterThanOrEqualTo(const Duration(seconds: 2)),
      );
    });

    test('backoff is capped at one hour', () async {
      final h = Harness();
      for (var i = 0; i < 20; i++) {
        h.transport.fail();
      }
      Duration? last;
      for (var i = 0; i < 20; i++) {
        await h.fireTimer();
        last = h.activeTimers.single.duration;
        h.clock.advance(last);
      }
      expect(last, lessThan(const Duration(hours: 1, seconds: 2)));
      expect(last, greaterThanOrEqualTo(const Duration(hours: 1)));
    });

    test('a retried event keeps its id', () async {
      final h = Harness();
      h.transport
        ..reply(const TelemetryResponse(503))
        ..reply(const TelemetryResponse(202));
      await h.fireTimer();
      h.clock.advance(const Duration(minutes: 5));
      await h.fireTimer();
      expect(h.transport.sent, hasLength(2));
      expect(
        h.transport.sent[0].events.single['id'],
        h.transport.sent[1].events.single['id'],
      );
      expect(
        h.transport.sent[0].events.single['occurred_at'],
        h.transport.sent[1].events.single['occurred_at'],
      );
    });

    test('flush does not overlap itself', () async {
      final h = Harness();
      h.transport.hold = Completer<TelemetryResponse>();
      final a = h.client.flush();
      final b = h.client.flush();
      await Future<void>.delayed(Duration.zero);
      expect(h.transport.sent, hasLength(1));
      h.transport.hold!.complete(const TelemetryResponse(202));
      await Future.wait(<Future<void>>[a, b]);
      expect(h.transport.sent, hasLength(1));
    });
  });

  group('queue bounds', () {
    test('keeps at most 500 events, newest first to survive', () async {
      final h = Harness(
        options: const TelemetryOptions(
          endpoint: 'https://telemetry.example.test',
          key: testKey,
          app: 'com.example.app',
          platform: TelemetryPlatform.linux,
        ),
      );
      h.transport.hold = Completer<TelemetryResponse>();
      for (var i = 0; i < 700; i++) {
        h.client.track('feature_used', <String, Object?>{'step': i});
      }
      expect(h.client.pendingEventCount, 500);
      final stored = jsonDecode(
        h.storage.snapshot['telemetry:v1:com.example.app:production:queue']!,
      ) as List<dynamic>;
      expect(stored, hasLength(500));
      expect(
        (stored.last as Map<String, dynamic>)['props'],
        <String, Object>{'step': 699},
      );
    });

    test('keeps the stored queue within 256 KiB', () {
      final h = Harness(
        options: TelemetryOptions(
          endpoint: 'https://telemetry.example.test',
          key: testKey,
          app: 'com.example.app',
          platform: TelemetryPlatform.linux,
          build: 'b' * 2000,
        ),
      );
      for (var i = 0; i < 400; i++) {
        h.client.track('feature_used');
      }
      final raw =
          h.storage.snapshot['telemetry:v1:com.example.app:production:queue']!;
      expect(
          utf8.encode(raw).length, lessThanOrEqualTo(Telemetry.maxQueueBytes));
      expect(h.client.pendingEventCount, lessThan(400));
      expect(h.client.pendingEventCount, greaterThan(100));
    });

    test('prunes events older than seven days before sending', () async {
      final h = Harness();
      h.client.track('feature_used');
      h.clock.advance(const Duration(days: 8));
      h.client.track('result_ok');
      await h.client.flush();
      expect(h.transport.sent.single.names, <String>['result_ok']);
    });

    test('an event exactly seven days old is kept', () async {
      final h = Harness();
      h.clock.advance(const Duration(days: 7));
      await h.client.flush();
      expect(h.transport.sent.single.names, <String>['first_open']);
    });

    test('loss is reported once, while a session is active', () async {
      final h = Harness();
      h.clock.advance(const Duration(days: 8));
      h.client.foreground();
      await h.drain();
      final names = h.sentEvents.map((e) => e['name']);
      expect(names.where((n) => n == 'telemetry_queue_loss'), hasLength(1));
      final loss =
          h.sentEvents.firstWhere((e) => e['name'] == 'telemetry_queue_loss');
      expect(loss['props'], <String, Object>{'dropped_count': 1});
    });

    test('corrupt stored queue is ignored, client stays enabled', () {
      final storage = MemoryTelemetryStorage()
        ..write('telemetry:v1:com.example.app:production:queue', '{not json')
        ..write(
          'telemetry:v1:com.example.app:production:install',
          '11111111-1111-4111-8111-111111111111',
        );
      final h = Harness(storage: storage);
      expect(h.client.isEnabled, isTrue);
      expect(h.client.pendingEventCount, 0);
    });

    test('malformed stored entries are skipped', () {
      final storage = MemoryTelemetryStorage()
        ..write(
          'telemetry:v1:com.example.app:production:queue',
          jsonEncode(<Object>[
            'junk',
            <String, Object>{'id': 1},
            <String, Object>{
              'id': '22222222-2222-4222-8222-222222222222',
              'install_id': '11111111-1111-4111-8111-111111111111',
              'session_id': '',
              'name': 'feature_used',
              'occurred_at':
                  DateTime.utc(2026, 12, 14, 11).millisecondsSinceEpoch,
            },
          ]),
        )
        ..write(
          'telemetry:v1:com.example.app:production:install',
          '11111111-1111-4111-8111-111111111111',
        );
      final h = Harness(storage: storage);
      expect(h.client.pendingEventCount, 1);
    });
  });

  group('scheduling', () {
    test('track schedules a single delayed flush', () {
      final h = Harness();
      h.client
        ..track('feature_used')
        ..track('feature_used');
      expect(h.activeTimers, hasLength(1));
      expect(h.activeTimers.single.duration, const Duration(seconds: 3));
    });

    test('the timer fires a flush', () async {
      final h = Harness();
      h.activeTimers.single.fire();
      await Future<void>.delayed(Duration.zero);
      expect(h.transport.sent, hasLength(1));
    });

    test('dispose cancels timers and aborts', () async {
      final h = Harness();
      h.client.dispose();
      expect(h.activeTimers, isEmpty);
    });
  });

  test('the client reports how many properties it dropped, never which', () {
    final h = Harness(enabled: true);
    h.client.foreground();
    h.client.track('level_failed', <String, Object?>{
      'level': 3,
      'levl': 3,
      'reason': 'free text here',
      'step': null,
    });
    final saved = h.storage.snapshot.entries
        .firstWhere((e) => e.key.endsWith('queue'))
        .value;
    final event = (jsonDecode(saved) as List<Object?>)
        .cast<Map<String, Object?>>()
        .lastWhere((e) => e['name'] == 'level_failed');
    expect(event['props'], <String, Object?>{'level': 3, 'refused_count': 2});
  });

  group('typed helpers', () {
    List<List<Object?>> sent(Harness h) {
      final saved = h.storage.snapshot.entries
          .firstWhere((e) => e.key.endsWith('queue'))
          .value;
      return (jsonDecode(saved) as List<Object?>)
          .cast<Map<String, Object?>>()
          .where((e) => e['name'] == 'app_error' || e['name'] == 'feature_used')
          .map((e) => <Object?>[e['name'], e['props']])
          .toList();
    }

    test('an error code is sent once per session and never as free text', () {
      final h = Harness(enabled: true);
      h.client.foreground();
      for (var i = 0; i < 50; i++) {
        h.client.trackError('save_failed');
      }
      h.client
        ..trackError('Could not open /Users/me/diary.txt')
        ..trackFeature('export')
        ..trackFeature('my secret note');
      expect(sent(h), <List<Object?>>[
        <Object?>[
          'app_error',
          <String, Object?>{'error_code': 'save_failed'}
        ],
        <Object?>[
          'feature_used',
          <String, Object?>{'feature': 'export'}
        ],
      ]);
      h.client
        ..background()
        ..foreground()
        ..trackError('save_failed');
      expect(sent(h).length, 3);
    });
  });
}
