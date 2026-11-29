package com.trexolab.notiq.vault

import android.app.Activity
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class SealArgs {
  lateinit var secret: String
}

@InvokeArg
class OpenArgs {
  lateinit var iv: String
  lateinit var data: String
}

/**
 * Fingerprint unlock. A key is made inside the phone's secure hardware; it can be used only right after a strong
 * biometric check, and it stops existing when a fingerprint is added. It seals the vault key once, and opens it again
 * at each unlock. Nothing here logs or keeps what passes through; errors are fixed words.
 */
@TauriPlugin
class FingerprintPlugin(private val activity: Activity) : Plugin(activity) {
  private fun store() = KeyStore.getInstance(STORE).apply { load(null) }

  @Command
  fun available(invoke: Invoke) {
    val can = BiometricManager.from(activity).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
    invoke.resolve(JSObject().apply { put("available", can == BiometricManager.BIOMETRIC_SUCCESS) })
  }

  @Command
  fun seal(invoke: Invoke) {
    val secret = invoke.parseArgs(SealArgs::class.java).secret
    val cipher = try {
      Cipher.getInstance(MODE).apply { init(Cipher.ENCRYPT_MODE, newKey()) }
    } catch (e: Exception) {
      invoke.reject("failed")
      return
    }
    prompt(invoke, "Turn on fingerprint unlock", cipher) { ready ->
      val plain = Base64.decode(secret, Base64.NO_WRAP)
      try {
        val sealed = ready.doFinal(plain)
        JSObject().apply {
          put("iv", Base64.encodeToString(ready.iv, Base64.NO_WRAP))
          put("data", Base64.encodeToString(sealed, Base64.NO_WRAP))
        }
      } finally {
        plain.fill(0)
      }
    }
  }

  @Command
  fun open(invoke: Invoke) {
    val args = invoke.parseArgs(OpenArgs::class.java)
    val cipher = try {
      val key = store().getKey(ALIAS, null) as SecretKey?
      if (key == null) {
        invoke.reject("invalidated")
        return
      }
      Cipher.getInstance(MODE).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, Base64.decode(args.iv, Base64.NO_WRAP))) }
    } catch (e: KeyPermanentlyInvalidatedException) {
      invoke.reject("invalidated")
      return
    } catch (e: Exception) {
      invoke.reject("failed")
      return
    }
    prompt(invoke, "Unlock Notiq", cipher) { ready ->
      val plain = ready.doFinal(Base64.decode(args.data, Base64.NO_WRAP))
      try {
        JSObject().apply { put("secret", Base64.encodeToString(plain, Base64.NO_WRAP)) }
      } finally {
        plain.fill(0)
      }
    }
  }

  @Command
  fun forget(invoke: Invoke) {
    try {
      store().deleteEntry(ALIAS)
    } catch (e: Exception) {
      // Nothing to delete.
    }
    invoke.resolve()
  }

  private fun newKey(): SecretKey {
    store().deleteEntry(ALIAS)
    val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      // Every use needs a fresh biometric check, and a newly enrolled finger destroys the key.
      .setUserAuthenticationRequired(true)
      .setInvalidatedByBiometricEnrollment(true)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
    }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).apply { init(spec.build()) }.generateKey()
  }

  /** Shows Android's fingerprint prompt bound to `cipher`; `use` runs only with the cipher the check released. */
  private fun prompt(invoke: Invoke, title: String, cipher: Cipher, use: (Cipher) -> JSObject) {
    activity.runOnUiThread {
      try {
        val host = activity as FragmentActivity
        // An app that has just been left can't show the prompt, and the library then never answers.
        if (host.supportFragmentManager.isStateSaved || !host.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
          invoke.reject("cancelled")
          return@runOnUiThread
        }
        val info = BiometricPrompt.PromptInfo.Builder()
          .setTitle(title)
          .setNegativeButtonText("Use master password")
          .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
          .setConfirmationRequired(false)
          .build()
        val callback = object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            try {
              invoke.resolve(use(result.cryptoObject!!.cipher!!))
            } catch (e: Exception) {
              invoke.reject("failed")
            }
          }

          override fun onAuthenticationError(code: Int, message: CharSequence) {
            invoke.reject(
              when (code) {
                BiometricPrompt.ERROR_LOCKOUT, BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> "lockout"
                else -> "cancelled"
              }
            )
          }
        }
        BiometricPrompt(host, ContextCompat.getMainExecutor(activity), callback)
          .authenticate(info, BiometricPrompt.CryptoObject(cipher))
      } catch (e: Exception) {
        invoke.reject("failed")
      }
    }
  }

  private companion object {
    const val STORE = "AndroidKeyStore"
    const val ALIAS = "notiq-vault-fingerprint"
    const val MODE = "AES/GCM/NoPadding"
  }
}
