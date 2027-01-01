package com.trexolab.notiq.vault.autofill

import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.Dataset
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveRequest
import android.widget.RemoteViews
import androidx.annotation.RequiresApi
import com.trexolab.notiq.vault.R
import java.util.concurrent.atomic.AtomicInteger

/**
 * Offers "Unlock Notiq" on a login form. It reads no vault data: what is filled is decided in AutofillActivity, after
 * the person opens it. Nothing is saved (no SaveInfo).
 */
@RequiresApi(Build.VERSION_CODES.O)
class NotiqAutofillService : AutofillService() {
    private val requests = AtomicInteger()

    override fun onFillRequest(request: FillRequest, cancellationSignal: CancellationSignal, callback: FillCallback) {
        val structure = request.fillContexts.lastOrNull()?.structure
        val app = structure?.activityComponent?.packageName
        if (structure == null || app == null) return callback.onSuccess(null)
        if (app == packageName) {
            if (structure.activityComponent?.className != com.trexolab.notiq.vault.TestFillActivity::class.java.name)
                return callback.onSuccess(null)
            val demo = findLoginFields(structure) ?: return callback.onSuccess(null)
            val user = demo.username ?: return callback.onSuccess(null)
            val pass = demo.password ?: return callback.onSuccess(null)
            val label = RemoteViews("android", android.R.layout.simple_list_item_1)
            label.setTextViewText(android.R.id.text1, "Notiq demo")
            @Suppress("DEPRECATION")
            val sample = Dataset.Builder(label)
                .setValue(user, android.view.autofill.AutofillValue.forText("demo@example.invalid"))
                .setValue(pass, android.view.autofill.AutofillValue.forText("demo-only")).build()
            return callback.onSuccess(FillResponse.Builder().addDataset(sample).build())
        }
        // Another app made this tree. One that can't be read is left alone, not allowed to take Notiq's process down.
        val fields = runCatching { findLoginFields(structure) }.getOrNull() ?: return callback.onSuccess(null)

        // Below Android 9 a page's scheme isn't told, so nothing is matched there.
        val browser = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && isTrustedBrowser(app) { name, certificate ->
            packageManager.hasSigningCertificate(name, certificate, PackageManager.CERT_INPUT_SHA256)
        }
        val intent = Intent(this, AutofillActivity::class.java)
            .putExtra(AutofillActivity.APP, app)
            .putExtra(AutofillActivity.USERNAME, fields.username)
            .putExtra(AutofillActivity.PASSWORD, fields.password)
            .putExtra(AutofillActivity.UNKNOWN, fields.unknown)
            .putExtra(AutofillActivity.BROWSER, browser)
            .putExtra(AutofillActivity.DOMAIN, fields.domain.takeIf { browser })
            .putExtra(AutofillActivity.HTTPS, fields.scheme == "https")
        // Mutable: Android adds its own extras. The intent names our activity, so nothing else can receive it.
        var flags = PendingIntent.FLAG_CANCEL_CURRENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags = flags or PendingIntent.FLAG_MUTABLE
        val open = PendingIntent.getActivity(this, requests.incrementAndGet(), intent, flags)

        // The website only as a trusted browser names it; otherwise the app's own name.
        val site = fields.domain.takeIf { browser && fields.scheme == "https" } ?: runCatching {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(app, 0)).toString()
        }.getOrNull()
        val row = RemoteViews(packageName, R.layout.autofill_row)
        row.setTextViewText(R.id.autofill_row_sub, if (site == null) "Fill your login" else "Fill your login for $site")
        @Suppress("DEPRECATION")
        val dataset = Dataset.Builder(row).apply {
            fields.username?.let { setValue(it, null) }
            fields.password?.let { setValue(it, null) }
            fields.unknown?.let { setValue(it, null) }
            setAuthentication(open.intentSender)
        }.build()
        callback.onSuccess(FillResponse.Builder().addDataset(dataset).build())
    }

    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) = callback.onSuccess()
}
