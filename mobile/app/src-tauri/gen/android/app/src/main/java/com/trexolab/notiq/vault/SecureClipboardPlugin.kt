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
  private var ours = false
  private var due = 0L
  private val wipe = Runnable { wipeOurs() }

  // That a copy of ours is out (only that, never what it was): kept so a clear missed because the app was closed is
  // done at the next start.
  private fun marker() = activity.getSharedPreferences("clipboard", Context.MODE_PRIVATE)

  override fun load(webView: WebView) {
    if (marker().getBoolean(OUT, false)) {
      ours = true
      // After the window has the focus, so the clipboard can be looked at.
      handler.postDelayed(wipe, 1500)
    }
  }

  private fun clipboard() = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager

  @Command
  fun copy(invoke: Invoke) {
    val args = invoke.parseArgs(CopyArgs::class.java)
    val after = args.clearAfterS.coerceIn(5, 120) * 1000L
    val clip = ClipData.newPlainText(LABEL, args.value)
    clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
    clipboard().setPrimaryClip(clip)
    ours = true
    marker().edit().putBoolean(OUT, true).apply()
    due = SystemClock.elapsedRealtime() + after
    handler.removeCallbacks(wipe)
    handler.postDelayed(wipe, after)
    invoke.resolve()
  }

  @Command
  fun clear(invoke: Invoke) {
    handler.removeCallbacks(wipe)
    wipeOurs()
    invoke.resolve()
  }

  override fun onResume(activity: AppCompatActivity) {
    if (ours && SystemClock.elapsedRealtime() >= due) wipeOurs()
  }

  private fun wipeOurs() {
    if (!ours) return
    val manager = clipboard()
    // From the background Android doesn't say what is there (null): it is cleared then, to be on the safe side.
    // Something the user copied elsewhere is left alone whenever it can be told apart.
    val label = manager.primaryClipDescription?.label
    if (label == null || label == LABEL || label == OLD_LABEL) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) manager.clearPrimaryClip()
      else manager.setPrimaryClip(ClipData.newPlainText("", ""))
    }
    ours = false
    marker().edit().putBoolean(OUT, false).apply()
  }

  private companion object {
    const val LABEL = "Notiq"
    const val OLD_LABEL = "Notiq Vault" // a copy still out from before the app was renamed
    const val OUT = "copyOut"
  }
}
