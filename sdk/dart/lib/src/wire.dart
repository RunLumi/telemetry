import 'dart:convert';
import 'dart:typed_data';

import 'package:pointycastle/export.dart';

/// Raised for malformed keys, key ids, nonces or oversized payloads.
class TelemetryWireException implements Exception {
  /// Creates the exception with a short, non-sensitive [message].
  const TelemetryWireException(this.message);

  /// What went wrong. Never contains key material.
  final String message;

  @override
  String toString() => 'TelemetryWireException: $message';
}

/// The factory wire format (docs/FACTORY.md, "Wire format").
///
/// AES-256-GCM, 12 byte nonce, 128 bit tag appended to the ciphertext, AAD
/// `telemetry:v1:<kid>:POST:/v1/ingest`, base64url without padding.
abstract final class TelemetryWire {
  /// Largest cleartext the service accepts.
  static const int maxPlaintextBytes = 16384;

  /// Nonce length in bytes.
  static const int nonceLength = 12;

  /// Authentication tag length in bytes.
  static const int tagLength = 16;

  static const int _keyLength = 32;
  static final RegExp _kidPattern = RegExp(r'^[A-Za-z0-9_-]{1,32}$');
  static final RegExp _base64UrlPattern = RegExp(r'^[A-Za-z0-9_-]*$');

  /// base64url without padding.
  static String base64UrlEncode(List<int> bytes) =>
      base64Url.encode(bytes).replaceAll('=', '');

  /// Decodes base64url, with or without padding.
  static Uint8List base64UrlDecode(String value) {
    if (!_base64UrlPattern.hasMatch(value) || value.length % 4 == 1) {
      throw const TelemetryWireException('invalid base64url');
    }
    final padded = value.padRight((value.length + 3) ~/ 4 * 4, '=');
    return Uint8List.fromList(base64Url.decode(padded));
  }

  /// The additional authenticated data for [kid].
  static Uint8List aad(String kid) =>
      Uint8List.fromList(utf8.encode('telemetry:v1:$kid:POST:/v1/ingest'));

  /// Encrypts [plaintext]. Returns ciphertext followed by the 16 byte tag.
  ///
  /// [key] is the base64url encoded 32 byte ingestion key. [nonce] must be 12
  /// random bytes and must never be reused with a different payload.
  static Uint8List seal({
    required Uint8List plaintext,
    required String key,
    required String kid,
    required Uint8List nonce,
  }) =>
      _run(true, plaintext, key, kid, nonce);

  /// Decrypts and authenticates [sealed]. Used by tests and tooling only.
  static Uint8List open({
    required Uint8List sealed,
    required String key,
    required String kid,
    required Uint8List nonce,
  }) =>
      _run(false, sealed, key, kid, nonce);

  /// Builds the outer JSON body for `POST /v1/ingest`.
  static String envelope({
    required Uint8List plaintext,
    required String key,
    required String kid,
    required Uint8List nonce,
  }) {
    final sealed = seal(plaintext: plaintext, key: key, kid: kid, nonce: nonce);
    return jsonEncode(<String, Object>{
      'v': 1,
      'kid': kid,
      'nonce': base64UrlEncode(nonce),
      'ciphertext': base64UrlEncode(sealed),
    });
  }

  static Uint8List _run(
    bool encrypt,
    Uint8List input,
    String key,
    String kid,
    Uint8List nonce,
  ) {
    if (!_kidPattern.hasMatch(kid)) {
      throw const TelemetryWireException('invalid key id');
    }
    if (nonce.length != nonceLength) {
      throw const TelemetryWireException('invalid nonce');
    }
    if (encrypt && input.length > maxPlaintextBytes) {
      throw const TelemetryWireException('payload too large');
    }
    final Uint8List raw;
    try {
      raw = base64UrlDecode(key);
    } on TelemetryWireException {
      throw const TelemetryWireException('invalid key');
    }
    if (raw.length != _keyLength) {
      throw const TelemetryWireException('invalid key');
    }
    final cipher = GCMBlockCipher(AESEngine())
      ..init(
        encrypt,
        AEADParameters(KeyParameter(raw), tagLength * 8, nonce, aad(kid)),
      );
    try {
      return cipher.process(input);
    } on InvalidCipherTextException {
      throw const TelemetryWireException('authentication failed');
    }
  }
}
