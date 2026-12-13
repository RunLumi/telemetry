using System;
using System.Security.Cryptography;
using System.Text;

namespace RunLumi.Telemetry
{
    // Wire helper for .NET runtimes with working AesGcm support.
    // Unity IL2CPP/Mono platform support varies; validate on each target or use native plugin.
    public static class TelemetryWire
    {
        private static string Encode(byte[] value) => Convert.ToBase64String(value).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        private static byte[] Decode(string value)
        {
            string s = value.Replace('-', '+').Replace('_', '/');
            return Convert.FromBase64String(s.PadRight((s.Length + 3) / 4 * 4, '='));
        }

        public static byte[] Envelope(byte[] plaintext, string key, string kid = "v1")
        {
            if (plaintext == null || plaintext.Length > 16384) throw new ArgumentException("payload");
            if (!System.Text.RegularExpressions.Regex.IsMatch(kid, "\\A[A-Za-z0-9_-]{1,32}\\z")) throw new ArgumentException("kid");
            if (!System.Text.RegularExpressions.Regex.IsMatch(key, "\\A[A-Za-z0-9_-]+\\z")) throw new ArgumentException("key");
            var raw = Decode(key);
            if (raw.Length != 32) throw new ArgumentException("key length");
            var nonce = new byte[12];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(nonce);
            var ciphertext = new byte[plaintext.Length];
            var tag = new byte[16];
            using (var aes = new AesGcm(raw))
                aes.Encrypt(nonce, plaintext, ciphertext, tag, Encoding.UTF8.GetBytes("telemetry:v1:" + kid + ":POST:/v1/ingest"));
            var combined = new byte[ciphertext.Length + tag.Length];
            Buffer.BlockCopy(ciphertext, 0, combined, 0, ciphertext.Length);
            Buffer.BlockCopy(tag, 0, combined, ciphertext.Length, tag.Length);
            return Encoding.UTF8.GetBytes("{\"v\":1,\"kid\":\"" + kid + "\",\"nonce\":\"" + Encode(nonce) + "\",\"ciphertext\":\"" + Encode(combined) + "\"}");
        }
    }
}
