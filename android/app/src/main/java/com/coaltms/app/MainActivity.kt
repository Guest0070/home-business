package com.coaltms.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.SystemClock
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.util.Base64
import android.view.View
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import androidx.core.view.isVisible
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.File
import kotlin.concurrent.thread

/** Shows the server's own screens, so the app never has to be updated when a screen changes. */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var trouble: View
    private lateinit var troubleText: TextView
    private lateinit var server: String
    private var failed = false
    private var usingSaved = false
    private var chosen: ValueCallback<Array<Uri>>? = null
    private var photo: Uri? = null
    private var photoLost = false
    private var gone = false
    private val live get() = ::web.isInitialized && !gone

    @SuppressLint("SetJavaScriptEnabled") // only our own server's pages are ever loaded
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        server = Store(this).server ?: run {
            startActivity(Intent(this, ConnectActivity::class.java))
            finish()
            return
        }
        if (webViewVersion() in 1 until OLDEST_WEBVIEW) {
            fillScreen(greenPage {
                words(getString(R.string.old_title), 28f, bold = true)
                words(getString(R.string.old_help))
                action(R.string.old_button, strong = true) { openOutside("https://play.google.com/store/apps/details?id=${WebViewCompat.getCurrentWebViewPackage(context)?.packageName ?: "com.google.android.webview"}".toUri()) }
                action(R.string.try_again, strong = false) { recreate() }
            })
            return
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG || BuildConfig.TRIAL)
        web = WebView(this)
        web.setBackgroundColor(getColor(R.color.page)) // no black flash while the first page loads
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = "$userAgentString CoalTMS/${BuildConfig.VERSION_NAME} share" // the last word tells the screens that this app knows the share message
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
            WebViewCompat.addWebMessageListener(web, "CoalApp", setOf(server)) { _, message, _, mainFrame, _ -> if (mainFrame) message.data?.let(::hear) }
        web.webViewClient = Pages()
        web.webChromeClient = Chooser()
        // Files made by the screens come through hear(). A plain link to a file goes to the phone's browser.
        web.setDownloadListener { url, _, _, _, _ -> if (url.startsWith("http")) openOutside(url.toUri()) }
        trouble = greenPage {
            words(getString(R.string.offline_title), 28f, bold = true)
            troubleText = words("")
            action(R.string.try_again, strong = true) { load(web.url?.takeIf { Address.origin(it) == server } ?: "$server/") }
            action(R.string.change_server, strong = false) { startActivity(Intent(this@MainActivity, ConnectActivity::class.java)) }
        }.apply { visibility = View.GONE }
        fillScreen(FrameLayout(this).apply { addView(web); addView(trouble) })
        photoLost = state?.getBoolean(PHOTO) == true
        if (stuck) {
            stuck = false
            troubleText.setText(R.string.stopped_help)
            trouble.isVisible = true
        } else if (state == null || web.restoreState(state) == null) load(target(intent))
        // A force stop, which some phones do by themselves to save battery, also removes the background check.
        if (Store(this).token != null) NoticeJob.schedule(this, true)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (live && intent.hasExtra(LINK)) load(target(intent))
    }
    override fun onSaveInstanceState(state: Bundle) { super.onSaveInstanceState(state); if (live) web.saveState(state); state.putBoolean(PHOTO, chosen != null || photoLost) }
    override fun onStart() { super.onStart(); visible = true }
    override fun onStop() { visible = false; super.onStop() }
    override fun onPause() { super.onPause(); if (live) web.onPause() }
    override fun onResume() { super.onResume(); if (live) web.onResume() }
    override fun onDestroy() { if (::web.isInitialized) web.destroy(); super.onDestroy() }

    private fun target(intent: Intent): String = "$server/#" + (intent.getStringExtra(LINK)?.takeIf { it.startsWith("/") } ?: "/")
    private fun load(url: String) { failed = false; trouble.isVisible = false; web.loadUrl(url) }

    @Deprecated("The replacement needs Android 13; this works on every version we support.")
    @SuppressLint("GestureBackNavigation")
    override fun onBackPressed() {
        if (!live || trouble.isVisible) { moveTaskToBack(true); return }
        web.evaluateJavascript("window.coalBack ? window.coalBack() : false") { closed ->
            if (closed != "true") if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
        }
    }

    /** Android's built-in page viewer updates through the Play Store. A phone that never did cannot show these screens. */
    private fun webViewVersion() = WebViewCompat.getCurrentWebViewPackage(this)?.versionName?.substringBefore('.')?.toIntOrNull() ?: 0

    // ------------------------------------------------------------ pages
    private inner class Pages : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (Address.origin(request.url.toString()) == server) return false
            if (request.isForMainFrame) openOutside(request.url)
            return true
        }
        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) { if (request.isForMainFrame) unreachable(R.string.offline_help) }
        // A tunnel answers 502 or 530 when the office computer is off.
        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) { if (request.isForMainFrame && response.statusCode >= 500) unreachable(R.string.offline_help) }
        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) { handler.cancel(); usingSaved = true; unreachable(R.string.unsafe_help) }
        // Android ends the page's own process when memory runs out. Without this the whole app would close with it.
        @RequiresApi(26)
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            gone = true
            val now = SystemClock.elapsedRealtime()
            stuck = now - lastGone < 60000 // the same page ending twice in a minute would go on for ever
            lastGone = now
            recreate()
            return true
        }
        override fun onPageFinished(view: WebView, url: String) {
            if (failed) return
            usingSaved = false
            web.settings.cacheMode = WebSettings.LOAD_DEFAULT
        }
    }

    /** First tries the copy of the screens kept from last time, so a driver can work with no signal. */
    private fun unreachable(reason: Int) {
        failed = true
        if (!usingSaved) {
            usingSaved = true
            web.settings.cacheMode = WebSettings.LOAD_CACHE_ELSE_NETWORK
            web.post { load("$server/") }
            return
        }
        usingSaved = false
        web.settings.cacheMode = WebSettings.LOAD_DEFAULT
        troubleText.text = getString(reason, server.substringAfter("://"))
        trouble.isVisible = true
    }

    private fun openOutside(uri: Uri) {
        val intent = when (uri.scheme) {
            "tel" -> Intent(Intent.ACTION_DIAL, uri)
            "http", "https", "mailto", "whatsapp" -> Intent(Intent.ACTION_VIEW, uri)
            else -> return
        }
        try { startActivity(intent) } catch (_: ActivityNotFoundException) { say(getString(R.string.no_app)) }
    }

    // ------------------------------------------------------------ messages from the screens (frontend/src/lib/phone.js)
    private fun hear(text: String) {
        val message = try { JSONObject(text) } catch (_: Exception) { return }
        val store = Store(this)
        when (message.optString("type")) {
            "session" -> {
                val token = message.optString("token")
                store.token = token
                NoticeJob.schedule(this, token.isNotEmpty())
                if (token.isEmpty()) return
                askToNotify()
                thread { try { NoticeJob.check(applicationContext, quiet = true) } catch (_: Exception) { /* the next check will do */ } }
            }
            "pending" -> {
                val count = message.optInt("count")
                if (count > store.pending) store.reminded = false
                store.pending = count
                if (count == 0) NoticeJob.clearWaiting(this)
            }
            "file" -> thread { save(message.optString("name"), message.optString("mime"), message.optString("data")) }
            "share" -> thread { share(message.optString("name"), message.optString("mime"), message.optString("data"), message.optString("text")) }
            "print" -> print(message.optString("name").ifBlank { getString(R.string.app_name) })
        }
    }

    private fun askToNotify() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
    }

    private fun print(name: String) {
        val a4 = PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build()
        getSystemService(PrintManager::class.java).print(name, web.createPrintDocumentAdapter(name), a4)
    }

    private fun safeName(wanted: String) = wanted.replace(Regex("[^\\w.\\- ()]"), "_").trimStart('.').takeLast(120).ifBlank { "file" }

    /** Opens the phone's own share list, WhatsApp among it. The copy is only for the app that is chosen and goes away after a day. */
    private fun share(wanted: String, mime: String, data: String, text: String) {
        val uri = try {
            val folder = File(cacheDir, "shared").apply { mkdirs(); listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86400000 }?.forEach { it.delete() } }
            val file = File(folder, safeName(wanted))
            file.writeBytes(Base64.decode(data, Base64.DEFAULT))
            FileProvider.getUriForFile(this, "$packageName.files", file)
        } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }
        runOnUiThread {
            if (uri == null) { say(getString(R.string.save_failed)); return@runOnUiThread }
            val send = Intent(Intent.ACTION_SEND).setType(mime.ifBlank { "application/octet-stream" }).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (text.isNotBlank()) send.putExtra(Intent.EXTRA_TEXT, text)
            send.clipData = ClipData.newRawUri(null, uri) // the list itself may read the file too, to show a preview
            try { startActivity(Intent.createChooser(send, null)) } catch (_: ActivityNotFoundException) { say(getString(R.string.no_app)) }
        }
    }

    private fun save(wanted: String, mime: String, data: String) {
        val name = safeName(wanted)
        val uri = try {
            val bytes = Base64.decode(data, Base64.DEFAULT)
            if (Build.VERSION.SDK_INT >= 29) {
                val row = ContentValues().apply { put(MediaStore.Downloads.DISPLAY_NAME, name); put(MediaStore.Downloads.MIME_TYPE, mime) }
                val made = checkNotNull(contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, row))
                try { checkNotNull(contentResolver.openOutputStream(made)).use { it.write(bytes) } } catch (error: Exception) { contentResolver.delete(made, null, null); throw error } // no half files
                made
            } else {
                val file = File(checkNotNull(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)), name)
                file.writeBytes(bytes)
                FileProvider.getUriForFile(this, "$packageName.files", file)
            }
        } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }
        runOnUiThread {
            if (uri == null) { say(getString(R.string.save_failed)); return@runOnUiThread }
            try {
                startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                say(getString(if (Build.VERSION.SDK_INT >= 29) R.string.saved else R.string.saved_inside, name))
            } catch (_: ActivityNotFoundException) { say(getString(R.string.saved_app, name)) }
        }
    }

    private fun say(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    // ------------------------------------------------------------ camera and files
    private inner class Chooser : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            chosen?.onReceiveValue(null)
            chosen = callback
            val camera = if (params.acceptTypes.any { it.startsWith("image/") }) cameraIntent() else null
            val intent = if (params.isCaptureEnabled && camera != null) camera else {
                val types = params.acceptTypes.filter { '/' in it }.toTypedArray()
                val pick = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(if (types.size == 1) types[0] else "*/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                if (types.size > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, types)
                Intent.createChooser(pick, null).apply { if (camera != null) putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camera)) }
            }
            try { startActivityForResult(intent, PICK) } catch (_: ActivityNotFoundException) {
                chosen = null
                callback.onReceiveValue(null)
                say(getString(R.string.no_camera))
            }
            return true
        }
    }

    private fun cameraIntent(): Intent? = try {
        val folder = File(cacheDir, "photos").apply { mkdirs(); listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86400000 }?.forEach { it.delete() } }
        val uri = FileProvider.getUriForFile(this, "$packageName.files", File.createTempFile("slip-", ".jpg", folder))
        photo = uri
        Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    } catch (_: Exception) { null }

    @Deprecated("Fine for one request on a plain Activity.")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        if (request != PICK) return super.onActivityResult(request, result, data)
        val callback = chosen
        if (callback == null) { // the phone closed the app while the camera was open, so the page no longer waits for this picture
            if (photoLost && result == RESULT_OK) say(getString(R.string.photo_lost))
            photoLost = false
            return
        }
        chosen = null
        val clip = data?.clipData
        val picked = when {
            result != RESULT_OK -> null
            clip != null && clip.itemCount > 0 -> Array(clip.itemCount) { clip.getItemAt(it).uri }
            data?.data != null -> arrayOf(data.data!!)
            else -> photo?.let { arrayOf(it) } // the camera app answers without data and fills our file
        }
        photo = null
        callback.onReceiveValue(picked)
    }

    companion object {
        const val LINK = "link"
        @Volatile var visible = false
            private set
        private var lastGone = -60000L
        private var stuck = false
        private const val PICK = 7
        private const val PHOTO = "photo"
        private const val OLDEST_WEBVIEW = 107
    }
}
