/// Opt-in, consent-gated client for the RunLumi factory telemetry service.
library;

export 'src/client.dart' show Telemetry, TimerFactory;
export 'src/event.dart' show TelemetryEvent;
export 'src/options.dart'
    show TelemetryEnvironment, TelemetryOptions, TelemetryPlatform;
export 'src/properties.dart'
    show
        allowedPropertyKeys,
        isValidEventName,
        maxPropertiesPerEvent,
        sanitizeProperties;
export 'src/storage.dart' show MemoryTelemetryStorage, TelemetryStorage;
export 'src/transport.dart'
    show HttpTelemetryTransport, TelemetryResponse, TelemetryTransport;
export 'src/uuid.dart' show uuidV4;
export 'src/wire.dart' show TelemetryWire, TelemetryWireException;
