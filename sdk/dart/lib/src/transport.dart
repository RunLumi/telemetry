import 'dart:async';

import 'package:http/http.dart' as http;

/// What the client needs from an HTTP response.
class TelemetryResponse {
  /// Creates a response. Header names must be lowercase.
  const TelemetryResponse(
    this.status, {
    this.headers = const <String, String>{},
    this.body = '',
  });

  /// HTTP status code.
  final int status;

  /// Response headers with lowercase names.
  final Map<String, String> headers;

  /// Response body as text.
  final String body;
}

/// Sends one encrypted batch. Injected so tests never touch the network.
abstract interface class TelemetryTransport {
  /// POSTs [body] as `application/json` to [url] with no cookies or
  /// credentials. Complete the future from [abort] to cancel, when supported.
  /// Throws on network failure or timeout.
  Future<TelemetryResponse> post(
    Uri url,
    String body, {
    required Future<void> abort,
  });
}

/// [TelemetryTransport] over `package:http`.
class HttpTelemetryTransport implements TelemetryTransport {
  /// Creates a transport. Pass [client] to share or fake an `http.Client`.
  HttpTelemetryTransport({
    http.Client? client,
    this.timeout = const Duration(seconds: 10),
  }) : _client = client ?? http.Client();

  final http.Client _client;

  /// Time allowed for one request.
  final Duration timeout;

  @override
  Future<TelemetryResponse> post(
    Uri url,
    String body, {
    required Future<void> abort,
  }) async {
    final trigger = Completer<void>();
    void fire() {
      if (!trigger.isCompleted) trigger.complete();
    }

    unawaited(abort.then((_) => fire(), onError: (Object _) {}));
    final timer = Timer(timeout, fire);
    try {
      final request = http.AbortableRequest(
        'POST',
        url,
        abortTrigger: trigger.future,
      )
        ..headers['content-type'] = 'application/json'
        ..body = body;
      final streamed = await _client.send(request);
      final response = await http.Response.fromStream(streamed);
      return TelemetryResponse(
        response.statusCode,
        headers: response.headers,
        body: response.body,
      );
    } finally {
      timer.cancel();
    }
  }
}
