package com.trexolab.notiq.vault

import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // No screenshots, screen recordings or readable picture in the recent-apps list. Set before anything is drawn.
    // The debug build, which is only ever used with a test vault, allows them so that testing can be shown. Every
    // release build keeps the block.
    if (!BuildConfig.DEBUG) {
      window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
    }
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    noAutofill(window.decorView)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    noAutofill(webView)
  }

  // A password manager must not offer to keep what is typed here: the master password is stored nowhere.
  private fun noAutofill(view: View) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
    }
  }
}
