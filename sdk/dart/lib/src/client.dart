import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'event.dart';
import 'options.dart';
import 'properties.dart';
import 'storage.dart';
import 'transport.dart';
import 'uuid.dart';
import 'wire.dart';

/// Creates a one-shot timer. Injected so tests control time.
typedef TimerFactory = Timer Function(
  Duration duration,
  void Function() callback,
);

/// Opt-in telemetry client. Port of `sdk/typescript/index.ts`.
///
/// Everything is best effort and never throws to the caller. Nothing is stored
/// or sent unless the client was created with `enabled: true` or
/// [setEnabled] was called with true. Never use the shared ingestion key for
/// admin authentication.
class Telemetry {
  /// Creates a client.
  ///
  /// [enabled] is the app's own consent decision and defaults to false. A
  /// persisted opt-out always wins over [enabled]. [storage], [transport],
  /// [clock], [random] and [timerFactory] exist so tests can run without a
  /// device, a network or real time.
  Telemetry({
    required this.options,
    required TelemetryStorage storage,
    TelemetryTransport? transport,
    DateTime Function()? clock,
    Random? random,
    TimerFactory? timerFactory,
    bool enabled = false,
  })  : _storage = storage,
        _injectedTransport = transport,
        _clock = clock ?? DateTime.now,
        _random = random ?? Random.secure(),
        _timerFactory = timerFactory ?? Timer.new,
        _prefix = 'telemetry:v1:${options.app}:${options.environment.name}:',
        _enabled = enabled {
    _restore();
  }

  /// Most events kept locally.
  static const int maxQueuedEvents = 500;

  /// Most bytes of JSON kept locally.
  static const int maxQueueBytes = 256 * 1024;

  /// Unsent events older than this are dropped.
  static const Duration maxEventAge = Duration(days: 7);

  /// Most events per request.
  static const int maxBatchEvents = 25;

  static const int _flushDelayMs = 3000;
  static const int _followUpDelayMs = 1000;
  static const int _maxBackoffMs = 3600000;
  static const int _defaultRetryAfterSeconds = 60;
  static const int _maxRetryAfterSeconds = 86400;

  /// Static configuration.
  final TelemetryOptions options;

  final TelemetryStorage _storage;
  final TelemetryTransport? _injectedTransport;
  final DateTime Function() _clock;
  final Random _random;
  final TimerFactory _timerFactory;
  final String _prefix;

  late final TelemetryTransport _transport =
      _injectedTransport ?? HttpTelemetryTransport();

  List<TelemetryEvent> _queue = const <TelemetryEvent>[];
  bool _enabled;
  String _install = '';
  String _session = '';
  String _activeDay = '';
  bool _active = false;
  int _startedAt = 0;
  int _losses = 0;
  Set<String> _reported = const <String>{};
  int _failures = 0;
  int _retryAt = 0;
  int _generation = 0;
  Future<void>? _inFlight;
  Timer? _timer;
  Completer<void> _abort = Completer<void>();

  String get _queueKey => '${_prefix}queue';
  String get _installKey => '${_prefix}install';
  String get _disabledKey => '${_prefix}disabled';

  /// True while consent is on.
  bool get isEnabled => _enabled;

  /// Number of events waiting to be sent.
  int get pendingEventCount => _queue.length;

  /// Expose only through an explicit user privacy action. Never log it or send
  /// it to support automatically.
  String? installationIdForPrivacy() => _install.isEmpty ? null : _install;

  int get _nowMs => _clock().toUtc().millisecondsSinceEpoch;

  String get _today => _clock().toUtc().toIso8601String().substring(0, 10);

  String _uuid() => uuidV4(_random);

  void _restore() {
    try {
      if (_storage.read(_disabledKey) == '1') _enabled = false;
      if (!_enabled) {
        _storage
          ..remove(_queueKey)
          ..remove(_installKey);
        return;
      }
      _queue = _readQueue();
      _install = _storage.read(_installKey) ?? '';
      if (_install.isEmpty) _mintInstall();
      _persist();
    } on Object {
      _enabled = false;
    }
  }

  List<TelemetryEvent> _readQueue() {
    final saved = _storage.read(_queueKey);
    if (saved == null || saved.isEmpty) return const <TelemetryEvent>[];
    try {
      final decoded = jsonDecode(saved);
      if (decoded is! List<Object?>) return const <TelemetryEvent>[];
      final events = decoded
          .map(TelemetryEvent.tryFromJson)
          .whereType<TelemetryEvent>()
          .toList();
      return events.length > maxQueuedEvents
          ? events.sublist(events.length - maxQueuedEvents)
          : events;
    } on FormatException {
      return const <TelemetryEvent>[];
    }
  }

  void _mintInstall() {
    _install = _uuid();
    _storage.write(_installKey, _install);
    track('first_open');
  }

  void _persist() {
    final cutoff = _nowMs - maxEventAge.inMilliseconds;
    final before = _queue.length;
    var kept = _queue.where((e) => e.occurredAt >= cutoff).toList();
    if (kept.length > maxQueuedEvents) {
      kept = kept.sublist(kept.length - maxQueuedEvents);
    }
    final sizes =
        kept.map((e) => utf8.encode(jsonEncode(e.toJson())).length).toList();
    var total =
        2 + sizes.fold<int>(0, (a, b) => a + b) + max(0, sizes.length - 1);
    var drop = 0;
    while (drop < kept.length && total > maxQueueBytes) {
      total -= sizes[drop] + 1;
      drop++;
    }
    if (drop > 0) kept = kept.sublist(drop);
    _losses += before - kept.length;
    _queue = kept;
    _storage.write(
      _queueKey,
      jsonEncode(kept.map((e) => e.toJson()).toList()),
    );
  }

  /// Call when the app comes to the foreground, including on resume.
  void foreground() {
    if (!_enabled || _active) return;
    try {
      _active = true;
      _startedAt = _nowMs;
      _reported = const <String>{};
      _session = _uuid();
      _activeDay = _today;
      track('session_start');
      unawaited(flush());
    } on Object {
      // Best effort.
    }
  }

  /// Call periodically while in the foreground so a session that crosses UTC
  /// midnight records `active_day` for the new day.
  void heartbeat() {
    if (!_enabled || !_active) return;
    final today = _today;
    if (today != _activeDay) {
      _activeDay = today;
      track('active_day');
    }
  }

  /// Call when the app leaves the foreground.
  void background() {
    if (!_enabled || !_active) return;
    _active = false;
    final seconds = max(0, ((_nowMs - _startedAt) / 1000).round());
    track('session_end', <String, Object?>{'duration_seconds': seconds});
    _session = '';
    unawaited(flush());
  }

  /// A person used a feature. Pass a short fixed name from your code, never
  /// text the person typed.
  void trackFeature(String feature) {
    if (!isValidEventName(feature)) return;
    track('feature_used', <String, Object?>{'feature': feature});
  }

  /// Something failed. Pass a short fixed code, never a message or path. Each
  /// code is sent once per session, so an error loop stays cheap.
  void trackError(String errorCode) {
    if (!_enabled ||
        !isValidEventName(errorCode) ||
        _reported.contains(errorCode)) {
      return;
    }
    _reported = <String>{..._reported, errorCode};
    track('app_error', <String, Object?>{'error_code': errorCode});
  }

  /// Queues an event. [name] must be a bounded identifier. [properties] are
  /// filtered to the allowlist; never pass user content.
  void track(String name, [Map<String, Object?>? properties]) {
    if (!_enabled || _install.isEmpty || !isValidEventName(name)) return;
    try {
      final safe = sanitizeProperties(name, properties);
      // Report only how many were dropped, so a tracking mistake shows up in
      // the dashboard.
      final refused = (properties ?? const <String, Object?>{})
          .entries
          .where(
            (e) =>
                e.value != null &&
                e.key != 'transaction_id' &&
                !safe.containsKey(e.key),
          )
          .length;
      final event = TelemetryEvent(
        id: _uuid(),
        installId: _install,
        sessionId: _session,
        name: name,
        occurredAt: _nowMs,
        props: Map<String, Object>.unmodifiable(<String, Object>{
          ...safe,
          if (refused > 0) 'refused_count': refused,
        }),
        metadata: Map<String, String>.unmodifiable(options.metadata),
      );
      _queue = <TelemetryEvent>[..._queue, event];
      _persist();
      _schedule(_flushDelayMs);
    } on Object {
      // Best effort.
    }
  }

  void _schedule(int ms) {
    if (!_enabled || _timer != null) return;
    final wait = max(ms, _retryAt - _nowMs);
    _timer = _timerFactory(Duration(milliseconds: wait), () {
      _timer = null;
      unawaited(flush());
    });
  }

  /// An explicit user choice. Disabling drops unsent events, forgets the
  /// install id, cancels any request in flight and persists the opt-out.
  /// Enabling again starts a new, unlinked install identity.
  void setEnabled(bool value) {
    if (!value) {
      _generation++;
      if (!_abort.isCompleted) _abort.complete();
      _retryAt = 0;
      _failures = 0;
    }
    _enabled = value;
    try {
      if (!value) {
        _timer?.cancel();
        _timer = null;
        _queue = const <TelemetryEvent>[];
        _install = '';
        _session = '';
        _active = false;
        _losses = 0;
        _storage
          ..write(_disabledKey, '1')
          ..remove(_queueKey)
          ..remove(_installKey);
      } else {
        _storage.remove(_disabledKey);
        if (_abort.isCompleted) _abort = Completer<void>();
        if (_install.isEmpty) _mintInstall();
      }
    } on Object {
      _enabled = false;
    }
  }

  /// Sends queued events now. Never throws.
  Future<void> flush() {
    if (!_enabled || _queue.isEmpty) return Future<void>.value();
    final running = _inFlight;
    if (running != null) return running;
    final wait = _retryAt - _nowMs;
    if (wait > 0) {
      _schedule(wait);
      return Future<void>.value();
    }
    final generation = _generation;
    final run = _flushOnce(generation).catchError((Object _) {
      if (!_enabled || generation != _generation) return;
      _failures++;
      final backoff = min(_maxBackoffMs, 1000 * (1 << min(_failures, 12)));
      _retryAt = _nowMs + backoff + (_random.nextDouble() * 1000).toInt();
    }).whenComplete(() {
      _inFlight = null;
      if (_enabled && _queue.isNotEmpty) _schedule(_followUpDelayMs);
    });
    _inFlight = run;
    return run;
  }

  /// Cancels timers and any request in flight. Queued events stay on disk.
  void dispose() {
    _timer?.cancel();
    _timer = null;
    if (!_abort.isCompleted) _abort.complete();
  }

  Uint8List _clearText(List<TelemetryEvent> batch) {
    final o = options;
    return Uint8List.fromList(
      utf8.encode(
        jsonEncode(<String, Object>{
          'app': o.app,
          'environment': o.environment.name,
          'platform': o.platform.name,
          if (o.version != null) 'version': o.version!,
          if (o.os != null) 'os': o.os!,
          if (o.device != null) 'device': o.device!,
          if (o.locale != null) 'locale': o.locale!,
          'events': batch.map((e) => e.toJson()).toList(),
        }),
      ),
    );
  }

  Future<void> _flushOnce(int generation) async {
    final o = options;
    if (!o.endpoint.startsWith('https://')) {
      throw StateError('HTTPS required');
    }
    _persist();
    if (_losses > 0 && _active) {
      final count = _losses;
      _losses = 0;
      track('telemetry_queue_loss', <String, Object?>{'dropped_count': count});
    }
    var batch = _queue.take(maxBatchEvents).toList();
    if (batch.isEmpty) return;
    while (batch.length > 1 &&
        _clearText(batch).length > TelemetryWire.maxPlaintextBytes) {
      batch = batch.sublist(0, batch.length - 1);
    }
    final clear = _clearText(batch);
    if (clear.length > TelemetryWire.maxPlaintextBytes) {
      _queue = _queue.sublist(1);
      _losses++;
      _persist();
      return;
    }
    final nonce = Uint8List.fromList(
      List<int>.generate(
          TelemetryWire.nonceLength, (_) => _random.nextInt(256)),
    );
    final body = TelemetryWire.envelope(
      plaintext: clear,
      key: o.key,
      kid: o.kid,
      nonce: nonce,
    );
    if (!_enabled || generation != _generation) return;
    final abort = _abort;
    final url =
        Uri.parse('${o.endpoint.replaceFirst(RegExp(r'/$'), '')}/v1/ingest');
    final response = await _transport.post(url, body, abort: abort.future);
    if (!_enabled || generation != _generation) return;
    final status = response.status;
    if (status == 202 || status == 400 || status == 413 || status == 415) {
      if (status != 202) {
        _losses += batch.length;
      } else {
        _losses += _rejectedCount(response.body, batch.length);
      }
      final sent = batch.map((e) => e.id).toSet();
      _queue = _queue.where((e) => !sent.contains(e.id)).toList();
      _failures = 0;
      _retryAt = 0;
      _persist();
      return;
    }
    if (status == 429) {
      final seconds = double.tryParse(response.headers['retry-after'] ?? '');
      final wait = seconds != null && seconds > 0
          ? min(seconds, _maxRetryAfterSeconds.toDouble())
          : _defaultRetryAfterSeconds.toDouble();
      _retryAt = _nowMs + (wait * 1000).round();
      return;
    }
    throw StateError('temporary ingest failure');
  }

  int _rejectedCount(String body, int batchSize) {
    try {
      final ack = jsonDecode(body);
      if (ack is Map<String, dynamic>) {
        final rejected = ack['rejected'];
        if (rejected is num && rejected > 0) {
          return min(batchSize, rejected.toInt());
        }
      }
    } on FormatException {
      // An unreadable acknowledgement is not a loss.
    }
    return 0;
  }
}
