/// One queued event, as stored locally and sent in a batch.
class TelemetryEvent {
  /// Creates an event.
  const TelemetryEvent({
    required this.id,
    required this.installId,
    required this.sessionId,
    required this.name,
    required this.occurredAt,
    required this.props,
    required this.metadata,
  });

  /// Reads a stored event. Returns null for anything malformed.
  static TelemetryEvent? tryFromJson(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final id = json['id'];
    final installId = json['install_id'];
    final sessionId = json['session_id'];
    final name = json['name'];
    final occurredAt = json['occurred_at'];
    if (id is! String ||
        installId is! String ||
        sessionId is! String ||
        name is! String ||
        occurredAt is! int) {
      return null;
    }
    final props = json['props'];
    final metadata = json['metadata'];
    return TelemetryEvent(
      id: id,
      installId: installId,
      sessionId: sessionId,
      name: name,
      occurredAt: occurredAt,
      props: props is Map<String, dynamic>
          ? Map<String, Object>.unmodifiable(<String, Object>{
              for (final e in props.entries)
                if (e.value is String || e.value is num || e.value is bool)
                  e.key: e.value as Object,
            })
          : const <String, Object>{},
      metadata: metadata is Map<String, dynamic>
          ? Map<String, String>.unmodifiable(<String, String>{
              for (final e in metadata.entries)
                if (e.value is String) e.key: e.value as String,
            })
          : const <String, String>{},
    );
  }

  /// Random v4 UUID, stable across retries.
  final String id;

  /// Random per-install UUID.
  final String installId;

  /// Random per-session UUID, empty outside a session.
  final String sessionId;

  /// Bounded identifier.
  final String name;

  /// UTC epoch milliseconds.
  final int occurredAt;

  /// Allowlisted properties.
  final Map<String, Object> props;

  /// Per-event metadata.
  final Map<String, String> metadata;

  /// The wire and storage representation.
  Map<String, Object> toJson() => <String, Object>{
        'id': id,
        'install_id': installId,
        'session_id': sessionId,
        'name': name,
        'occurred_at': occurredAt,
        'props': props,
        'metadata': metadata,
      };
}
