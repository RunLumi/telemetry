/// Property keys the service keeps. Anything else is dropped client side.
///
/// Never add a key that could carry user content, names or free text.
const Set<String> allowedPropertyKeys = <String>{
  'feature',
  'level',
  'duration_seconds',
  'duration_ms',
  'error_code',
  'currency',
  'amount_minor',
  'amount_micros',
  'precision',
  'source',
  'placement',
  'achievement',
  'result',
  'reason',
  'step',
  'transaction_id',
  'dropped_count',
};

/// At most this many properties are sent per event.
const int maxPropertiesPerEvent = 8;

final RegExp _identifier = RegExp(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$');
final RegExp _transactionId = RegExp(r'^[A-Za-z0-9._:-]{1,200}$');

/// True when [name] is a bounded identifier, never free text.
bool isValidEventName(String name) => _identifier.hasMatch(name);

/// Keeps only allowlisted, bounded values. Strings must look like identifiers,
/// numbers must be finite and at most 1e12 in magnitude. `transaction_id` is
/// only kept on `purchase_completed` and `ad_impression`.
Map<String, Object> sanitizeProperties(
  String eventName,
  Map<String, Object?>? properties,
) {
  final safe = <String, Object>{};
  if (properties == null) return safe;
  for (final entry in properties.entries) {
    if (safe.length >= maxPropertiesPerEvent) break;
    final key = entry.key;
    final value = entry.value;
    if (!allowedPropertyKeys.contains(key)) continue;
    if (key == 'transaction_id') {
      final billable =
          eventName == 'purchase_completed' || eventName == 'ad_impression';
      if (billable && value is String && _transactionId.hasMatch(value)) {
        safe[key] = value;
      }
      continue;
    }
    if (value is bool) {
      safe[key] = value;
    } else if (value is num) {
      if (value.isFinite && value.abs() <= 1e12) safe[key] = value;
    } else if (value is String && _identifier.hasMatch(value)) {
      safe[key] = value;
    }
  }
  return safe;
}
