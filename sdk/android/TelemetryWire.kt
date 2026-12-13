package com.runlumi.telemetry

import android.content.Context
import android.util.Base64
import org.json.JSONObject
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import java.util.Locale

/** Factory wire-format helper, Android API 21+. Run encryption/network on a background executor. */
object TelemetryWire {
    private const val FLAGS = Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
    private val rng = SecureRandom()
    fun envelope(plaintext: ByteArray, key: String, kid: String = "v1"): ByteArray {
        require(plaintext.size <= 16384)
        require(kid.matches(Regex("[A-Za-z0-9_-]{1,32}")))
        require(key.matches(Regex("[A-Za-z0-9_-]+")))
        val raw = Base64.decode(key, FLAGS)
        require(raw.size == 32)
        val nonce = ByteArray(12).also(rng::nextBytes)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(raw, "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD("telemetry:v1:$kid:POST:/v1/ingest".toByteArray(Charsets.UTF_8))
        val ciphertext = cipher.doFinal(plaintext)
        return JSONObject().put("v", 1).put("kid", kid)
            .put("nonce", Base64.encodeToString(nonce, FLAGS))
            .put("ciphertext", Base64.encodeToString(ciphertext, FLAGS))
            .toString().toByteArray(Charsets.UTF_8)
    }
    fun appIdentifier(context: Context): String = context.packageName.lowercase(Locale.ROOT)
}
