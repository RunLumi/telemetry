/// Synchronous key value storage injected by the host app.
///
/// Reads must be served from memory. Writes may persist in the background but
/// must be visible to later reads at once. Wrap `SharedPreferences` (after
/// `getInstance`) or any similar store.
abstract interface class TelemetryStorage {
  /// The stored value, or null.
  String? read(String key);

  /// Stores [value] under [key].
  void write(String key, String value);

  /// Removes [key].
  void remove(String key);
}

/// In-memory storage for tests and for hosts with no persistence.
class MemoryTelemetryStorage implements TelemetryStorage {
  final Map<String, String> _values = <String, String>{};

  /// A copy of everything stored. Handy in tests.
  Map<String, String> get snapshot => Map<String, String>.of(_values);

  @override
  String? read(String key) => _values[key];

  @override
  void write(String key, String value) => _values[key] = value;

  @override
  void remove(String key) => _values.remove(key);
}
