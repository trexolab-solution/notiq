package com.trexolab.notiq.vault

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.view.autofill.AutofillManager
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class WatchArgs {
  lateinit var onBackground: Channel
}

@InvokeArg
class LaunchArgs { var url: String = "" }

@InvokeArg
class BarsArgs {
  var light: Boolean = true
}

private const val CHROME = "com.android.chrome"
private const val CHROME_STATE = "autofill_third_party_state"

/** What only Android knows: the app leaving the screen, the room the system's bars take, and the bars' icon colour. */
@TauriPlugin
class DevicePlugin(private val activity: Activity) : Plugin(activity) {
  private var background: Channel? = null

  @Command
  fun watch(invoke: Invoke) {
    background = invoke.parseArgs(WatchArgs::class.java).onBackground
    invoke.resolve()
  }

  // Not visible any more: another app, the home screen, or the screen switched off. (A dialog over the app, such as
  // the fingerprint prompt, does not come here.)
  override fun onStop(activity: AppCompatActivity) {
    background?.send(JSObject())
  }

  /** Whether the app is on the screen now (asked after one of its own system screens has covered it). */
  @Command
  fun visible(invoke: Invoke) {
    activity.runOnUiThread {
      val now = (activity as? AppCompatActivity)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) == true
      invoke.resolve(JSObject().apply { put("visible", now) })
    }
  }

  /** Whether this phone has autofill, whether Notiq is the one chosen, and whether Chrome is set to ignore it. */
  @Command
  fun autofill(invoke: Invoke) {
    val manager = autofillManager()
    invoke.resolve(JSObject().apply {
      put("available", manager != null)
      put("on", chosen())
      put("chromeOff", manager != null && chromeOff())
      put("needsBackground", manager != null && mayBeFrozen())
    })
  }

  /**
   * The next step of setting autofill up: Android's own dialog for choosing the service, then Chrome's own setting.
   * Only the person can turn either on. Answers when they come back.
   */
  @Command
  fun autofillSettings(invoke: Invoke) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || autofillManager() == null) {
      invoke.resolve()
      return
    }
    val intent = if (chosen() && chromeOff()) {
      Intent(Intent.ACTION_APPLICATION_PREFERENCES)
        .addCategory(Intent.CATEGORY_DEFAULT)
        .addCategory(Intent.CATEGORY_APP_BROWSER)
        .addCategory(Intent.CATEGORY_PREFERENCE)
        .setPackage(CHROME)
    } else {
      Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE, Uri.parse("package:${activity.packageName}"))
    }
    try {
      startActivityForResult(invoke, intent, "autofillDone")
    } catch (e: ActivityNotFoundException) {
      invoke.reject("failed")
    }
  }

  /** Open the saved HTTPS address or the isolated demo form. */
  @Command
  fun launch(invoke: Invoke) {
    val url = invoke.parseArgs(LaunchArgs::class.java).url
    val intent = if (url.isEmpty()) Intent(activity, TestFillActivity::class.java)
    else Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)
    try {
      activity.startActivity(intent)
      invoke.resolve()
    } catch (e: RuntimeException) { invoke.reject("failed") }
  }

  @Command
  fun backgroundSettings(invoke: Invoke) {
    try {
      startActivityForResult(invoke, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}")), "autofillDone")
    } catch (e: ActivityNotFoundException) {
      invoke.reject("failed")
    }
  }

  /**
   * Xiaomi's phones (Redmi and POCO too) freeze an app in the background and don't wake it in time for autofill,
   * unless the person lets it run.
   */
  private fun mayBeFrozen() = Build.MANUFACTURER.equals("Xiaomi", ignoreCase = true) &&
    activity.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(activity.packageName) == false

  @ActivityCallback
  private fun autofillDone(invoke: Invoke, result: ActivityResult) {
    invoke.resolve()
  }

  private fun chosen() =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && autofillManager()?.hasEnabledAutofillServices() == true

  /** Chrome says itself whether it uses other autofill services. A Chrome that doesn't say is left alone. */
  private fun chromeOff(): Boolean = try {
    val uri = Uri.parse("content://$CHROME.AutofillThirdPartyModeContentProvider/autofill_third_party_mode")
    activity.contentResolver.query(uri, arrayOf(CHROME_STATE), null, null, null)?.use {
      it.moveToFirst() && it.getInt(it.getColumnIndexOrThrow(CHROME_STATE)) == 0
    } ?: false
  } catch (e: Exception) {
    false
  }

  private fun autofillManager(): AutofillManager? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
    return activity.getSystemService(AutofillManager::class.java)?.takeIf { it.isAutofillSupported }
  }

  /**
   * The space the status bar, the gesture bar or a notch cover, in the page's own pixels. With the keyboard up there is
   * nothing at the bottom: the page already ends above it (MainActivity).
   */
  @Command
  fun insets(invoke: Invoke) {
    activity.runOnUiThread {
      val all = ViewCompat.getRootWindowInsets(activity.window.decorView)
      val bars = all?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val keyboard = all?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0
      val density = activity.resources.displayMetrics.density
      invoke.resolve(JSObject().apply {
        put("top", ((bars?.top ?: 0) / density).toDouble())
        put("bottom", ((if (keyboard > 0) 0 else bars?.bottom ?: 0) / density).toDouble())
        put("left", ((bars?.left ?: 0) / density).toDouble())
        put("right", ((bars?.right ?: 0) / density).toDouble())
      })
    }
  }

  /** Dark icons on a light page and the other way round, also when the app's theme differs from the phone's. */
  @Command
  fun bars(invoke: Invoke) {
    val light = invoke.parseArgs(BarsArgs::class.java).light
    activity.runOnUiThread {
      val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
      controller.isAppearanceLightStatusBars = light
      controller.isAppearanceLightNavigationBars = light
      invoke.resolve()
    }
  }
}
