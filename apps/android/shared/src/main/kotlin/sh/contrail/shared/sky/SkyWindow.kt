package sh.contrail.shared.sky

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.AssetManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.core.net.toUri
import java.io.ByteArrayInputStream
import java.io.IOException
import org.json.JSONObject
import sh.contrail.engine.Log

/** Something that draws the living sky, says how it does, and can be closed at any time. */
internal interface Window {
    val view: View
    fun tell(what: JSONObject)
    fun close()
}

/**
 * A window onto the engine in `sky/`: a WebView with one page out of the assets of the app, which draws the living sky.
 *
 * The page has no way to a network, to files or to other pages: whatever it asks for is answered from the one folder of
 * the assets, or not at all. What it says to the app, and the app to it, goes over one message port, as text.
 * It does not react to fingers and keys, and nobody who reads the display aloud hears of it.
 */
@SuppressLint("SetJavaScriptEnabled")
internal class SkyWindow(context: Context, private val hear: (JSONObject) -> Unit, private val gone: (why: String, detail: String) -> Unit) : Window {
    private val main = Handler(Looper.getMainLooper())
    private var port: WebMessagePort? = null
    private val waiting = ArrayList<String>()
    private var over = false

    private val web = object : WebView(context) {
        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(event: MotionEvent) = false

        override fun onGenericMotionEvent(event: MotionEvent) = false

        override fun onCheckIsTextEditor() = false

        override fun overScrollBy(dx: Int, dy: Int, x: Int, y: Int, rx: Int, ry: Int, mx: Int, my: Int, touch: Boolean) = false
    }

    /** What is put on the screen. The WebView can leave it at any time, whatever the screen is doing just then. */
    override val view = FrameLayout(context).apply {
        isFocusable = false
        descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        addView(web, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }

    init {
        web.apply {
            isFocusable = false
            isFocusableInTouchMode = false
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            setBackgroundColor(NIGHT)
            // Its process is worth nothing to anybody while the page is not on the screen.
            setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_BOUND, true)
            settings.apply {
                javaScriptEnabled = true
                // The engine remembers which step this graphics card can keep up with.
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                blockNetworkLoads = true
                cacheMode = WebSettings.LOAD_NO_CACHE
                safeBrowsingEnabled = false
                textZoom = 100
                setGeolocationEnabled(false)
                setSupportZoom(false)
            }
            webViewClient = Client(context.applicationContext.assets)
            webChromeClient = object : WebChromeClient() {
                override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                    if (message.messageLevel() >= ConsoleMessage.MessageLevel.WARNING) Log.info("the page of the sky: ${message.message().take(300)}")
                    return true
                }
            }
            loadUrl("$ORIGIN/index.html")
        }
    }

    override fun tell(what: JSONObject) {
        if (over) return
        val text = what.toString()
        port?.postMessage(WebMessage(text)) ?: waiting.add(text)
    }

    /** Ends the page and gives back what it had, the memory of the graphics card and its process included. */
    override fun close() {
        if (over) return
        over = true
        port?.close()
        port = null
        view.removeAllViews()
        web.stopLoading()
        web.destroy()
    }

    private fun begin() {
        if (over || port != null) return
        val (ours, theirs) = web.createWebMessageChannel()
        ours.setWebMessageCallback(
            object : WebMessagePort.WebMessageCallback() {
                override fun onMessage(port: WebMessagePort, message: WebMessage) {
                    if (!over) hear(JSONObject(message.data ?: return))
                }
            },
            main,
        )
        port = ours
        web.postWebMessage(WebMessage("", arrayOf(theirs)), ORIGIN.toUri())
        waiting.forEach { ours.postMessage(WebMessage(it)) }
        waiting.clear()
    }

    private inner class Client(private val assets: AssetManager) : WebViewClient() {
        override fun onPageFinished(view: WebView, url: String) = begin()

        /** Called on a thread of the WebView, for everything that the page asks for. */
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse = answer(request.url)

        private fun answer(address: Uri): WebResourceResponse {
            val path = address.path.orEmpty().removePrefix("/")
            val type = TYPES[path.substringAfterLast('.')]
            if ("${address.scheme}://${address.authority}" != ORIGIN || type == null || ".." in path) return nothing()
            return try {
                WebResourceResponse(type, "utf-8", 200, "OK", HEADERS, assets.open("$FOLDER/$path"))
            } catch (_: IOException) {
                nothing()
            }
        }

        private fun nothing() = WebResourceResponse("text/plain", "utf-8", 404, "Not found", emptyMap(), ByteArrayInputStream(ByteArray(0)))

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

        /** Without an answer to this the system ends the whole app along with the page. */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            if (!over) gone("lost", if (detail.didCrash()) "its process crashed" else "the system needed its memory")
            return true
        }
    }

    private companion object {
        /** An address that no name server will ever know. */
        const val ORIGIN = "https://sky.contrail.invalid"
        const val FOLDER = "sky"
        const val NIGHT = 0xFF0A1020.toInt()
        val TYPES = mapOf("html" to "text/html", "js" to "text/javascript")
        val HEADERS = mapOf(
            "Content-Security-Policy" to "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'unsafe-inline'; img-src 'self' data: blob:",
            "Cache-Control" to "no-store",
        )
    }
}
