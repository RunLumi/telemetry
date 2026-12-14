import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:runlumi_telemetry/runlumi_telemetry.dart';
import 'package:test/test.dart';

/// The shared cross-language vector in sdk/protocol/vector.json, generated
/// with Node/OpenSSL. The nonce is fixed for the test only.
Map<String, dynamic> loadVector() {
  final file = File('../protocol/vector.json');
  return jsonDecode(file.readAsStringSync()) as Map<String, dynamic>;
}

void main() {
  final v = loadVector();
  final key = v['key'] as String;
  final kid = v['kid'] as String;
  final nonce = TelemetryWire.base64UrlDecode(v['nonce'] as String);
  final plaintext = Uint8List.fromList(utf8.encode(v['plaintext'] as String));
  final expected = TelemetryWire.base64UrlDecode(v['ciphertext'] as String);

  group('shared test vector', () {
    test('AAD matches the vector', () {
      expect(utf8.decode(TelemetryWire.aad(kid)), v['aad']);
    });

    test('seal reproduces the OpenSSL ciphertext and tag byte for byte', () {
      final sealed = TelemetryWire.seal(
        plaintext: plaintext,
        key: key,
        kid: kid,
        nonce: nonce,
      );
      expect(sealed, expected);
      expect(TelemetryWire.base64UrlEncode(sealed), v['ciphertext']);
    });

    test('open decrypts the vector ciphertext', () {
      final clear = TelemetryWire.open(
        sealed: expected,
        key: key,
        kid: kid,
        nonce: nonce,
      );
      expect(utf8.decode(clear), v['plaintext']);
    });

    test('envelope has v, kid, nonce and ciphertext without padding', () {
      final body = jsonDecode(
        TelemetryWire.envelope(
          plaintext: plaintext,
          key: key,
          kid: kid,
          nonce: nonce,
        ),
      ) as Map<String, dynamic>;
      expect(body, <String, Object>{
        'v': 1,
        'kid': kid,
        'nonce': v['nonce'] as String,
        'ciphertext': v['ciphertext'] as String,
      });
      expect(body['nonce'], isNot(contains('=')));
      expect(body['ciphertext'], isNot(contains('=')));
    });
  });

  group('authentication', () {
    test('a different kid changes the AAD and fails to open', () {
      expect(
        () => TelemetryWire.open(
          sealed: expected,
          key: key,
          kid: 'other',
          nonce: nonce,
        ),
        throwsA(isA<TelemetryWireException>()),
      );
    });

    test('a flipped ciphertext bit fails to open', () {
      final tampered = Uint8List.fromList(expected)..[0] ^= 1;
      expect(
        () => TelemetryWire.open(
          sealed: tampered,
          key: key,
          kid: kid,
          nonce: nonce,
        ),
        throwsA(isA<TelemetryWireException>()),
      );
    });
  });

  group('input checks', () {
    test('rejects keys that are not 32 bytes', () {
      expect(
        () => TelemetryWire.seal(
          plaintext: plaintext,
          key: 'AAEC',
          kid: kid,
          nonce: nonce,
        ),
        throwsA(isA<TelemetryWireException>()),
      );
    });

    test('rejects keys that are not base64url', () {
      expect(
        () => TelemetryWire.seal(
          plaintext: plaintext,
          key: '!!!',
          kid: kid,
          nonce: nonce,
        ),
        throwsA(isA<TelemetryWireException>()),
      );
    });

    test('rejects bad key ids and nonces', () {
      expect(
        () => TelemetryWire.seal(
          plaintext: plaintext,
          key: key,
          kid: 'bad kid',
          nonce: nonce,
        ),
        throwsA(isA<TelemetryWireException>()),
      );
      expect(
        () => TelemetryWire.seal(
          plaintext: plaintext,
          key: key,
          kid: kid,
          nonce: Uint8List(8),
        ),
        throwsA(isA<TelemetryWireException>()),
      );
    });

    test('rejects cleartext over 16 KiB', () {
      expect(
        () => TelemetryWire.seal(
          plaintext: Uint8List(TelemetryWire.maxPlaintextBytes + 1),
          key: key,
          kid: kid,
          nonce: nonce,
        ),
        throwsA(isA<TelemetryWireException>()),
      );
    });

    test('exception text never contains key material', () {
      try {
        TelemetryWire.seal(
          plaintext: plaintext,
          key: 'AAEC',
          kid: kid,
          nonce: nonce,
        );
        fail('expected an exception');
      } on TelemetryWireException catch (e) {
        expect(e.toString(), isNot(contains('AAEC')));
      }
    });
  });

  test('base64url round trips every length without padding', () {
    for (var n = 0; n < 40; n++) {
      final bytes = Uint8List.fromList(List<int>.generate(n, (i) => i * 7));
      final text = TelemetryWire.base64UrlEncode(bytes);
      expect(text, isNot(contains('=')));
      expect(text, isNot(contains('+')));
      expect(text, isNot(contains('/')));
      expect(TelemetryWire.base64UrlDecode(text), bytes);
    }
  });
}
