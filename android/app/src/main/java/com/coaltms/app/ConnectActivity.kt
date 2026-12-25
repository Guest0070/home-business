package com.coaltms.app

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** Asks which server is ours. A link can fill the address in, but the person always presses Connect. */
class ConnectActivity : Activity() {
    private lateinit var address: EditText
    private lateinit var problem: TextView
    private lateinit var button: Button

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val current = Store(this).server
        fillScreen(greenPage {
            words(getString(R.string.connect_title), 28f, bold = true)
            words(getString(R.string.connect_help))
            if (current != null) words(getString(R.string.change_warning, current.substringAfter("://")))
            val label = words(getString(R.string.address), bold = true)
            address = EditText(context).apply {
                id = View.generateViewId()
                label.labelFor = id
                setHint(R.string.address_example)
                setTextColor(Color.BLACK)
                setHintTextColor(0xFF5A6661.toInt())
                setBackgroundColor(Color.WHITE)
                setPadding(dp(14), dp(14), dp(14), dp(14))
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
                imeOptions = EditorInfo.IME_ACTION_GO
                setOnEditorActionListener { _, _, _ -> connect(); true }
            }
            addView(address, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            problem = words("", bold = true).apply { setPadding(0, dp(12), 0, 0); accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
            button = action(R.string.connect, strong = true) { connect() }
        })
        if (state == null) fill(intent) else address.setText(state.getString(TYPED))
    }

    override fun onSaveInstanceState(state: Bundle) { super.onSaveInstanceState(state); state.putString(TYPED, address.text.toString()) }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); fill(intent) }

    private fun fill(intent: Intent) {
        val given = intent.data?.takeIf { it.isHierarchical }?.getQueryParameter("server") ?: Store(this).server ?: return
        address.setText(given.take(200))
    }

    private companion object { const val TYPED = "typed" }

    private fun connect() {
        val url = when (val read = Address.read(address.text.toString())) {
            is Address.Good -> read.url
            Address.NeedsHttps -> return problem.setText(R.string.needs_https)
            Address.NotAnAddress -> return problem.setText(R.string.bad_address)
        }
        problem.text = ""
        button.isEnabled = false
        button.setText(R.string.connecting)
        thread {
            val trouble = try { if (isCoalTms(url)) null else getString(R.string.not_ours) } catch (_: Exception) { getString(R.string.no_answer, url.substringAfter("://")) }
            runOnUiThread { if (!isDestroyed) finished(url, trouble) }
        }
    }

    private fun isCoalTms(url: String): Boolean {
        val connection = URL("$url/health").openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 10000
            connection.readTimeout = 10000
            connection.instanceFollowRedirects = false
            val body = (if (connection.responseCode < 400) connection.inputStream else connection.errorStream)?.bufferedReader()?.use { it.readText().take(2000) } ?: return false
            return try { JSONObject(body).optString("app") == "coal-tms" } catch (_: Exception) { false }
        } finally { connection.disconnect() }
    }

    private fun finished(url: String, trouble: String?) {
        button.isEnabled = true
        button.setText(R.string.connect)
        if (trouble != null) { problem.text = trouble; return }
        val store = Store(this)
        if (store.server != url) {
            NoticeJob.schedule(this, false)
            WebStorage.getInstance().deleteAllData()
            CookieManager.getInstance().removeAllCookies(null)
            store.server = url
        }
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
        finish()
    }
}
