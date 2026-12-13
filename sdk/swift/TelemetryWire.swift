import Foundation
import CryptoKit

/// Factory wire-format helper for iOS 13+/macOS 10.15+.
/// Never expose the operator token in an app. Call from a background task.
public enum TelemetryWire {
    public enum WireError: Error { case invalidKey, invalidKeyID, invalidPayload }
    private static func base64url(_ bytes: Data) -> String {
        bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
    private static func decode(_ value: String) -> Data? {
        guard value.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else { return nil }
        let padded = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        return Data(base64Encoded: padded + String(repeating: "=", count: (4 - padded.count % 4) % 4))
    }
    public static func envelope(plaintext: Data, key: String, kid: String = "v1") throws -> Data {
        guard plaintext.count <= 16384 else { throw WireError.invalidPayload }
        guard kid.range(of: "^[A-Za-z0-9_-]{1,32}$", options: .regularExpression) != nil else { throw WireError.invalidKeyID }
        guard let bytes = decode(key), bytes.count == 32 else { throw WireError.invalidKey }
        let nonce = AES.GCM.Nonce()
        let aad = Data("telemetry:v1:\(kid):POST:/v1/ingest".utf8)
        let sealed = try AES.GCM.seal(plaintext, using: SymmetricKey(data: bytes), nonce: nonce, authenticating: aad)
        let payload: [String: Any] = ["v": 1, "kid": kid, "nonce": base64url(Data(nonce)), "ciphertext": base64url(sealed.ciphertext + sealed.tag)]
        return try JSONSerialization.data(withJSONObject: payload)
    }
    public static var appIdentifier: String? { Bundle.main.bundleIdentifier?.lowercased() }
    public static var appVersion: String? { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String }
}
