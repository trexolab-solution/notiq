package com.trexolab.notiq.vault

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.os.SystemClock
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class CopyArgs {
  lateinit var value: String
  var clearAfterS: Int = 30
}

/**
 * The clipboard for vault values: marked sensitive (Android 13 and later then hides it in the preview and keyboards
 * are asked not to keep it) and cleared after half a minute. Clearing is the best Android allows: a paused app's
 * timer can run late, so it is also done when the app comes back. Nothing here logs or keeps the value.
 */
@TauriPlugin
class SecureClipboardPlugin(private val activity: Activity) : Plugin(activity) {
  private val handler = Handler(Looper.getMainLooper())
  private val pending = PendingClip()
  private val wipe = Runnable { wipeOurs() }

  // Only a random clip identifier is kept so a clear missed because the app was closed is
  // done at the next start.
  private fun marker() = activity.getSharedPreferences("clipboard", Context.MODE_PRIVATE)

  override fun load(webView: WebView) {
    marker().getString(TOKEN, null)?.let {
      pending.record(it, 0L)
      // After the window has the focus, so the clipboard can be looked at.
      handler.postDelayed(wipe, 1500)
    }
  }

  private fun clipboard() = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager

  @Command
  fun copy(invoke: Invoke) {
    val args = invoke.parseArgs(CopyArgs::class.java)
    val after = args.clearAfterS.coerceIn(5, 120) * 1000L
    val id = java.util.UUID.randomUUID().toString()
    val clip = ClipData.newPlainText(LABEL, args.value)
    clip.description.extras = PersistableBundle().apply {
      putBoolean("android.content.extra.IS_SENSITIVE", true)
      putString(TOKEN, id)
    }
    clipboard().setPrimaryClip(clip)
    pending.record(id, SystemClock.elapsedRealtime() + after)
    activity.window.decorView.post {
      activity.window.decorView.performHapticFeedback(android.view.HapticFeedbackConstants.VIRTUAL_KEY)
    }
    marker().edit().putString(TOKEN, id).apply()
    handler.removeCallbacks(wipe)
    handler.postDelayed(wipe, after)
    invoke.resolve()
  }

  @Command
  fun clear(invoke: Invoke) {
    handler.removeCallbacks(wipe)
    pending.expire()
    wipeOurs()
    invoke.resolve()
  }

  override fun onResume(activity: AppCompatActivity) {
    if (pending.ready(SystemClock.elapsedRealtime())) handler.postDelayed(wipe, 350)
  }

  private fun wipeOurs() {
    if (!pending.ready(SystemClock.elapsedRealtime())) return
    val id = pending.id ?: return
    val manager = clipboard()
    // Android can hide the clipboard while the app lacks focus. Retry on resume.
    val description = manager.primaryClipDescription ?: return
    if (pending.owns(description.extras?.getString(TOKEN))) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) manager.clearPrimaryClip()
      else manager.setPrimaryClip(ClipData.newPlainText("", ""))
    }
    pending.finish()
    if (marker().getString(TOKEN, null) == id) marker().edit().remove(TOKEN).apply()
  }

  private companion object {
    const val LABEL = "Notiq"
    const val TOKEN = "com.trexolab.notiq.clipId"
  }
}
