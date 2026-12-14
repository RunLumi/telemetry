import 'dart:math';

import 'package:runlumi_telemetry/runlumi_telemetry.dart';
import 'package:test/test.dart';

void main() {
  group('isValidEventName', () {
    test('accepts bounded identifiers', () {
      expect(isValidEventName('session_start'), isTrue);
      expect(isValidEventName('a'), isTrue);
      expect(isValidEventName('feature.used-2'), isTrue);
    });

    test('rejects free text and oversized names', () {
      expect(isValidEventName(''), isFalse);
      expect(isValidEventName('two words'), isFalse);
      expect(isValidEventName('_leading'), isFalse);
      expect(isValidEventName('a' * 65), isFalse);
      expect(isValidEventName('name@example.com'), isFalse);
    });
  });

  group('sanitizeProperties', () {
    test('drops keys that are not on the allowlist', () {
      final out = sanitizeProperties('x', <String, Object?>{
        'feature': 'export',
        'note': 'hello',
        'email': 'a@b.c',
        'name': 'Mum',
      });
      expect(out, <String, Object>{'feature': 'export'});
    });

    test('drops strings that are not identifiers', () {
      final out = sanitizeProperties('x', <String, Object?>{
        'feature': 'free text with spaces',
        'source': 'ok_value',
      });
      expect(out, <String, Object>{'source': 'ok_value'});
    });

    test('keeps booleans and bounded finite numbers only', () {
      final out = sanitizeProperties('x', <String, Object?>{
        'result': true,
        'duration_ms': 12,
        'level': double.nan,
        'step': double.infinity,
        'amount_minor': 1e13,
      });
      expect(out, <String, Object>{'result': true, 'duration_ms': 12});
    });

    test('ignores non-scalar values', () {
      final out = sanitizeProperties('x', <String, Object?>{
        'feature': <String>['a'],
        'source': null,
      });
      expect(out, isEmpty);
    });

    test('keeps at most eight properties', () {
      final out = sanitizeProperties('x', <String, Object?>{
        'feature': 'a',
        'level': 1,
        'duration_seconds': 2,
        'duration_ms': 3,
        'error_code': 'e',
        'currency': 'usd',
        'amount_minor': 4,
        'amount_micros': 5,
        'precision': 6,
        'source': 'z',
      });
      expect(out.length, maxPropertiesPerEvent);
    });

    test('transaction_id only survives on billable events', () {
      const props = <String, Object?>{'transaction_id': 'tx:1'};
      expect(sanitizeProperties('purchase_completed', props), props);
      expect(sanitizeProperties('ad_impression', props), props);
      expect(sanitizeProperties('feature_used', props), isEmpty);
    });

    test('handles null input', () {
      expect(sanitizeProperties('x', null), isEmpty);
    });
  });

  test('uuidV4 produces lowercase RFC 4122 version 4 ids', () {
    final pattern = RegExp(
      r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
    );
    final seen = <String>{};
    for (var i = 0; i < 200; i++) {
      final id = uuidV4(Random(i));
      expect(id, matches(pattern));
      seen.add(id);
    }
    expect(seen.length, 200);
  });
}
