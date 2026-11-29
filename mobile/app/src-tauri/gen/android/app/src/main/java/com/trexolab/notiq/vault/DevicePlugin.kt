package com.trexolab.notiq.vault

import android.app.Activity
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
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
class BarsArgs {
  var light: Boolean = true
}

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

  /** The space the status bar, the gesture bar, a notch or the keyboard cover, in the page's own pixels. */
  @Command
  fun insets(invoke: Invoke) {
    activity.runOnUiThread {
      val all = ViewCompat.getRootWindowInsets(activity.window.decorView)
      val bars = all?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val keyboard = all?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0
      val density = activity.resources.displayMetrics.density
      invoke.resolve(JSObject().apply {
        put("top", ((bars?.top ?: 0) / density).toDouble())
        put("bottom", (maxOf(bars?.bottom ?: 0, keyboard) / density).toDouble())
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
