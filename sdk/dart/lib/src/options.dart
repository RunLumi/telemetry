/// Platforms the service accepts.
enum TelemetryPlatform {
  /// iOS and iPadOS.
  ios,

  /// Android.
  android,

  /// macOS.
  macos,

  /// Windows.
  windows,

  /// Linux.
  linux,

  /// Web.
  web,

  /// Anything else.
  other,
}

/// Deployment environments the service accepts.
enum TelemetryEnvironment {
  /// Released builds.
  production,

  /// Local and debug builds.
  development,

  /// Pre-release test builds.
  staging,
}

/// Static configuration for a [Telemetry] client.
///
/// Every text field must be a bounded identifier (letters, digits, `_`, `.`,
/// `-`), never user content. [key] is the shared ingestion key, not the
/// operator token.
class TelemetryOptions {
  /// Creates options. [app] must be the lowercase application id.
  const TelemetryOptions({
    required this.endpoint,
    required this.key,
    required this.app,
    required this.platform,
    this.kid = 'v1',
    this.environment = TelemetryEnvironment.production,
    this.version,
    this.os,
    this.device,
    this.locale,
    this.build,
    this.sdkVersion = defaultSdkVersion,
    this.arch,
    this.screen,
    this.performanceTier,
    this.distribution,
  });

  /// Value reported as `sdk_version` unless overridden.
  static const String defaultSdkVersion = 'dart-1.0.0-preview';

  /// Base URL, for example `https://telemetry.runlumi.app`. Must be HTTPS.
  final String endpoint;

  /// Base64url encoded 32 byte ingestion key.
  final String key;

  /// Key id that selects the server side key.
  final String kid;

  /// Lowercase stable application id, such as the bundle id.
  final String app;

  /// Platform of this build.
  final TelemetryPlatform platform;

  /// Deployment environment.
  final TelemetryEnvironment environment;

  /// App version.
  final String? version;

  /// Operating system version.
  final String? os;

  /// Coarse device class, for example `phone` or `tablet`.
  final String? device;

  /// Locale such as `en-US`.
  final String? locale;

  /// Build number.
  final String? build;

  /// SDK version.
  final String sdkVersion;

  /// CPU architecture.
  final String? arch;

  /// Coarse screen class.
  final String? screen;

  /// Coarse performance tier.
  final String? performanceTier;

  /// One of `app_store`, `google_play`, `direct`, `microsoft_store`, `steam`,
  /// `testflight`, `other`, `unknown`.
  final String? distribution;

  /// Per-event metadata map. Null values are left out.
  Map<String, String> get metadata => <String, String>{
        if (version != null) 'version': version!,
        if (os != null) 'os': os!,
        if (device != null) 'device': device!,
        if (locale != null) 'locale': locale!,
        if (build != null) 'build': build!,
        'sdk_version': sdkVersion,
        if (arch != null) 'arch': arch!,
        if (screen != null) 'screen': screen!,
        if (performanceTier != null) 'performance_tier': performanceTier!,
        if (distribution != null) 'distribution': distribution!,
      };
}
