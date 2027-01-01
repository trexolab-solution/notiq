package com.trexolab.notiq.vault

import android.app.Activity
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.view.WindowManager
import android.widget.*

class TestFillActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        if (android.os.Build.VERSION.SDK_INT < 26) { finish(); return }
        val pad = (24 * resources.displayMetrics.density).toInt()
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad * 3, pad, pad)
        }
        val user = EditText(this).apply {
            hint = "Demo username"
            setAutofillHints(View.AUTOFILL_HINT_USERNAME)
        }
        val pass = EditText(this).apply {
            hint = "Demo password"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            setAutofillHints(View.AUTOFILL_HINT_PASSWORD)
        }
        val result = TextView(this).apply {
            text = "Tap a field and select the Notiq demo. No real login is needed."
            textSize = 18f
        }
        panel.addView(result)
        panel.addView(user)
        panel.addView(pass)
        panel.addView(Button(this).apply {
            text = "Check autofill"
            setOnClickListener {
                result.text = if (user.text.toString() == "demo@example.invalid" && pass.text.toString() == "demo-only")
                    "Autofill worked." else "Check your autofill service and try again."
            }
        })
        panel.addView(Button(this).apply { text = "Done"; setOnClickListener { finish() } })
        setContentView(ScrollView(this).apply { addView(panel) })
    }
}
