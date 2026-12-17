package br.com.zypay.app

import android.app.Activity
import android.app.KeyguardManager
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class NotAuthenticated : Exception()
class KeyInvalidated : Exception()

// Bloqueio do aplicativo pela autenticação do Android e chave AES no Keystore, presa ao aparelho.
class DeviceGuard(private val activity: Activity, private val requestCode: Int) {
    private val keyguard = activity.getSystemService(KeyguardManager::class.java)
    private val waiting = mutableListOf<(Boolean) -> Unit>()
    private var cancel: CancellationSignal? = null
    var prompting = false
        private set

    val secure: Boolean get() = keyguard?.isDeviceSecure == true

    // Chama done(true) após biometria forte ou credencial do aparelho. Pedidos simultâneos compartilham um prompt.
    fun authenticate(reason: String, done: (Boolean) -> Unit) {
        if (!secure) return done(false)
        waiting += done
        if (prompting) return
        prompting = true
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                val signal = CancellationSignal()
                cancel = signal
                BiometricPrompt.Builder(activity)
                    .setTitle("Zypay")
                    .setSubtitle(reason)
                    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or
                        BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                    .setConfirmationRequired(false)
                    .build()
                    .authenticate(signal, activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = finish(true)
                        override fun onAuthenticationError(code: Int, message: CharSequence) = finish(false)
                    })
            } else {
                @Suppress("DEPRECATION")
                val intent = keyguard!!.createConfirmDeviceCredentialIntent("Zypay", reason) ?: return finish(false)
                @Suppress("DEPRECATION")
                activity.startActivityForResult(intent, requestCode)
            }
        } catch (_: Exception) {
            finish(false)
        }
    }

    fun onActivityResult(code: Int, result: Int): Boolean {
        if (code != requestCode) return false
        finish(result == Activity.RESULT_OK)
        return true
    }

    fun cancel() {
        cancel?.cancel()
    }

    private fun finish(ok: Boolean) {
        prompting = false
        cancel = null
        val list = waiting.toList()
        waiting.clear()
        list.forEach { runCatching { it(ok) } }
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        fun generate(strongBox: Boolean): SecretKey {
            val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .setUserAuthenticationRequired(true)
                .apply {
                    if (Build.VERSION.SDK_INT >= 30) setUserAuthenticationParameters(AUTH_SECONDS,
                        KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
                    else @Suppress("DEPRECATION") setUserAuthenticationValidityDurationSeconds(AUTH_SECONDS)
                    if (Build.VERSION.SDK_INT >= 28) {
                        setIsStrongBoxBacked(strongBox)
                        setUnlockedDeviceRequired(true)
                    }
                }.build()
            return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
                init(spec)
                generateKey()
            }
        }
        return if (Build.VERSION.SDK_INT >= 28) runCatching { generate(true) }.getOrElse { generate(false) }
        else generate(false)
    }

    private fun <T> guarded(block: () -> T): T = try {
        block()
    } catch (_: UserNotAuthenticatedException) {
        throw NotAuthenticated()
    } catch (e: KeyPermanentlyInvalidatedException) {
        runCatching { KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(ALIAS) }
        throw KeyInvalidated()
    }

    // Cifra com AES-256-GCM no Keystore. O AAD prende o envelope ao contexto (por exemplo, a conta).
    fun seal(plain: ByteArray, aad: ByteArray): ByteArray = guarded {
        require(plain.size in 1..Policy.MAX_SEALED_INPUT && aad.size <= Policy.MAX_AAD)
        check(secure)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(aad)
        Policy.packSealed(cipher.iv, cipher.doFinal(plain))
    }

    fun open(blob: ByteArray, aad: ByteArray): ByteArray = guarded {
        require(aad.size <= Policy.MAX_AAD)
        val (iv, data) = requireNotNull(Policy.unpackSealed(blob))
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val key = store.getKey(ALIAS, null) as? SecretKey ?: throw KeyInvalidated()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        cipher.updateAAD(aad)
        cipher.doFinal(data)
    }

    companion object {
        private const val ALIAS = "zypay-wallet-v1"
        private const val AUTH_SECONDS = 60
    }
}
