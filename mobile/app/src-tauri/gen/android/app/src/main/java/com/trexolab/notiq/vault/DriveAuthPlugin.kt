package com.trexolab.notiq.vault

import android.app.Activity
import androidx.activity.result.ActivityResult
import androidx.activity.result.IntentSenderRequest
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.Scope

/**
 * Asks Android for a short-lived token for the app's hidden Drive folder, and for nothing else.
 *
 * Only the app's Rust code calls this (the web view has no permission for the plugin). The token is handed back and
 * not kept: nothing here stores it, logs it or sends a request with it.
 */
@TauriPlugin
class DriveAuthPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun authorize(invoke: Invoke) {
    val request = AuthorizationRequest.builder()
      .setRequestedScopes(listOf(Scope(DRIVE_APP_DATA)))
      .build()
    Identity.getAuthorizationClient(activity).authorize(request)
      .addOnSuccessListener { result ->
        val consent = result.pendingIntent
        if (result.hasResolution() && consent != null) {
          startIntentSenderForResult(invoke, IntentSenderRequest.Builder(consent.intentSender).build(), "consented")
        } else {
          answer(invoke, result)
        }
      }
      .addOnFailureListener { e -> invoke.reject("authorization failed ${(e as? ApiException)?.statusCode ?: ""}") }
  }

  @ActivityCallback
  fun consented(invoke: Invoke, result: ActivityResult) {
    try {
      answer(invoke, Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(result.data))
    } catch (e: ApiException) {
      invoke.reject("authorization was not given ${e.statusCode}")
    }
  }

  private fun answer(invoke: Invoke, result: AuthorizationResult) {
    val token = result.accessToken
    if (token == null) {
      invoke.reject("no access token")
    } else {
      invoke.resolve(JSObject().apply { put("token", token) })
    }
  }

  private companion object {
    const val DRIVE_APP_DATA = "https://www.googleapis.com/auth/drive.appdata"
  }
}
