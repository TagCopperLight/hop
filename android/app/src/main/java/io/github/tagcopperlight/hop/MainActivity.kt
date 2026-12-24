package io.github.tagcopperlight.hop

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updateLayoutParams
import androidx.core.view.updatePadding
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {
    private lateinit var config: ConfigStore
    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var setupContainer: ScrollView
    private lateinit var urlForm: LinearLayout
    private lateinit var urlInput: EditText
    private lateinit var connectButton: Button
    private lateinit var codeCard: LinearLayout
    private lateinit var codeText: TextView
    private lateinit var cancelPairButton: Button
    private lateinit var setupError: TextView
    private lateinit var errorOverlay: LinearLayout
    private lateinit var errorDetail: TextView
    private lateinit var retryButton: Button
    private lateinit var changeServerButton: Button
    private lateinit var loadingOverlay: FrameLayout

    private val executor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    private var activePairingUrl: String? = null
    private var activePairingCookie: String? = null
    private var pollRunnable: Runnable? = null
    private var pendingPath: String? = null
    private var loadFailed = false
    private var splashExpired = false

    @Volatile
    private var webInsets = "0,0"

    private inner class Bridge {
        @JavascriptInterface
        fun insets(): String = webInsets

        @JavascriptInterface
        fun signedOut() {
            mainHandler.post {
                forgetSession()
                showSetup(getString(R.string.error_session_revoked))
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen()
        super.onCreate(savedInstanceState)
        val bars = SystemBarStyle.dark(Color.TRANSPARENT)
        enableEdgeToEdge(bars, bars)
        setContentView(R.layout.activity_main)

        config = ConfigStore(this)
        bindViews()
        applyWindowInsets()
        configureWebView()
        configureListeners()
        configureBackNavigation()

        pendingPath = extractTargetPath(intent)
        splash.setKeepOnScreenCondition { loadingOverlay.visibility == View.VISIBLE && !splashExpired }
        mainHandler.postDelayed({ splashExpired = true }, MAX_SPLASH_MS)
        bootstrap(savedInstanceState)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (webView.visibility == View.VISIBLE) webView.saveState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val path = extractTargetPath(intent) ?: return
        val baseUrl = config.serverUrl ?: return
        if (webView.visibility == View.VISIBLE) {
            webView.loadUrl(buildTargetUrl(baseUrl, path))
        } else {
            pendingPath = path
        }
    }

    override fun onDestroy() {
        stopPolling()
        executor.shutdownNow()
        webView.destroy()
        super.onDestroy()
    }

    private fun bindViews() {
        rootContainer = findViewById(R.id.rootContainer)
        webView = findViewById(R.id.webView)
        setupContainer = findViewById(R.id.setupContainer)
        urlForm = findViewById(R.id.urlForm)
        urlInput = findViewById(R.id.urlInput)
        connectButton = findViewById(R.id.connectButton)
        codeCard = findViewById(R.id.codeCard)
        codeText = findViewById(R.id.codeText)
        cancelPairButton = findViewById(R.id.cancelPairButton)
        setupError = findViewById(R.id.setupError)
        errorOverlay = findViewById(R.id.errorOverlay)
        errorDetail = findViewById(R.id.errorDetail)
        retryButton = findViewById(R.id.retryButton)
        changeServerButton = findViewById(R.id.changeServerButton)
        loadingOverlay = findViewById(R.id.loadingOverlay)
    }

    private fun applyWindowInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            view.updatePadding(left = bars.left, right = bars.right)
            for (screen in listOf(setupContainer, errorOverlay)) {
                screen.updatePadding(top = bars.top, bottom = maxOf(bars.bottom, keyboard))
            }
            webView.updateLayoutParams<FrameLayout.LayoutParams> { bottomMargin = keyboard }
            passInsetsToWeb(bars.top, if (keyboard > 0) 0 else bars.bottom)
            insets
        }
    }

    private fun passInsetsToWeb(top: Int, bottom: Int) {
        val density = resources.displayMetrics.density
        val updated = "${top / density},${bottom / density}"
        if (updated == webInsets) return
        webInsets = updated
        webView.evaluateJavascript("dispatchEvent(new Event('hop-insets'))", null)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        webView.setBackgroundColor(getColor(R.color.bg))
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            setSupportMultipleWindows(false)
        }
        webView.addJavascriptInterface(Bridge(), BRIDGE_NAME)
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean {
                val target = request.url ?: return false
                val baseUrl = config.serverUrl ?: return false
                if (isSameOrigin(baseUrl, target)) {
                    return false
                }
                if (target.scheme == "http" || target.scheme == "https") {
                    startActivity(Intent(Intent.ACTION_VIEW, target))
                    return true
                }
                return false
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                if (request.isForMainFrame) failLoading(error.description.toString())
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                response: WebResourceResponse,
            ) {
                if (request.isForMainFrame) failLoading("HTTP ${response.statusCode}")
            }

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                loadFailed = false
            }

            override fun onPageCommitVisible(view: WebView, url: String) {
                if (!loadFailed && webView.visibility == View.VISIBLE) {
                    loadingOverlay.visibility = View.GONE
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                recreate()
                return true
            }
        }
    }

    private fun configureListeners() {
        connectButton.setOnClickListener { startEnrollment() }
        urlInput.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                startEnrollment()
                true
            } else {
                false
            }
        }
        cancelPairButton.setOnClickListener {
            stopPolling()
            showSetup(errorMessage = null)
        }
        retryButton.setOnClickListener { bootstrap() }
        changeServerButton.setOnClickListener {
            forgetSession()
            showSetup(errorMessage = null)
        }
    }

    private fun configureBackNavigation() {
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (codeCard.isShown) {
                        cancelPairButton.performClick()
                    } else if (webView.visibility == View.VISIBLE && webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        moveTaskToBack(true)
                    }
                }
            },
        )
    }

    private fun bootstrap(savedState: Bundle? = null) {
        val url = config.serverUrl
        if (url.isNullOrBlank() || config.sessionToken.isNullOrBlank()) {
            showSetup(errorMessage = null)
        } else {
            openWebApp(url, savedState)
        }
    }

    private fun failLoading(detail: String) {
        loadFailed = true
        showError(detail)
    }

    private fun forgetSession() {
        stopPolling()
        config.clearSession()
        clearWebCookies()
    }

    private fun startEnrollment() {
        val normalized = HopApi.normalizeUrl(urlInput.text.toString())
        if (normalized == null) {
            showSetupError(getString(R.string.error_invalid_url))
            return
        }

        stopPolling()
        hideSetupError()
        connectButton.isEnabled = false
        connectButton.text = getString(R.string.connecting)

        val hint = "Android (${Build.MODEL})"
        executor.execute {
            val result = HopApi.startPairing(normalized, hint)
            mainHandler.post {
                if (isDestroyed) return@post
                connectButton.isEnabled = true
                connectButton.text = getString(R.string.connect)
                result.fold(
                    onSuccess = { started ->
                        activePairingUrl = normalized
                        activePairingCookie = started.pairingCookie
                        config.serverUrl = normalized
                        if (started.approved) {
                            finishEnrollment(normalized, started.pairingCookie)
                        } else {
                            showCodeCard(started.code)
                            schedulePoll()
                        }
                    },
                    onFailure = { err ->
                        showSetupError(err.message ?: getString(R.string.error_unreachable))
                    },
                )
            }
        }
    }

    private fun schedulePoll() {
        val runnable = Runnable {
            val url = activePairingUrl ?: return@Runnable
            val cookie = activePairingCookie ?: return@Runnable
            executor.execute {
                val poll = HopApi.pollPairing(url, cookie)
                mainHandler.post {
                    if (isDestroyed || activePairingCookie != cookie) return@post
                    when (poll) {
                        is HopApi.PollResult.Waiting -> schedulePoll()
                        is HopApi.PollResult.Approved -> finishEnrollment(url, cookie)
                        is HopApi.PollResult.Expired -> {
                            stopPolling()
                            showSetup(getString(R.string.error_pairing_expired))
                        }
                        is HopApi.PollResult.Error -> schedulePoll()
                    }
                }
            }
        }
        pollRunnable = runnable
        mainHandler.postDelayed(runnable, POLL_INTERVAL_MS)
    }

    private fun finishEnrollment(url: String, cookie: String) {
        stopPolling()
        executor.execute {
            val result = HopApi.completePairing(url, cookie)
            mainHandler.post {
                if (isDestroyed) return@post
                result.fold(
                    onSuccess = { tokens ->
                        config.saveSession(url, tokens.deviceToken, tokens.sessionToken)
                        openWebApp(url)
                    },
                    onFailure = { err ->
                        showSetup(err.message ?: getString(R.string.error_unreachable))
                    },
                )
            }
        }
    }

    private fun stopPolling() {
        pollRunnable?.let { mainHandler.removeCallbacks(it) }
        pollRunnable = null
        activePairingUrl = null
        activePairingCookie = null
    }

    private fun openWebApp(baseUrl: String, savedState: Bundle? = null) {
        injectWebCookies(baseUrl)
        showLoading()
        if (pendingPath == null && savedState != null && webView.restoreState(savedState) != null) return
        webView.loadUrl(buildTargetUrl(baseUrl, pendingPath))
        pendingPath = null
    }

    private fun injectWebCookies(baseUrl: String) {
        val manager = CookieManager.getInstance()
        manager.setAcceptCookie(true)
        manager.setAcceptThirdPartyCookies(webView, false)
        val secure = if (baseUrl.startsWith("https://")) "; Secure" else ""
        config.deviceToken?.let { token ->
            manager.setCookie(baseUrl, "hop_device=$token; Path=/; HttpOnly; SameSite=Lax$secure")
        }
        config.sessionToken?.let { token ->
            manager.setCookie(baseUrl, "hop_session=$token; Path=/; HttpOnly; SameSite=Lax$secure")
        }
        manager.flush()
    }

    private fun clearWebCookies() {
        val manager = CookieManager.getInstance()
        manager.removeAllCookies(null)
        manager.flush()
    }

    private fun showLoading() {
        loadingOverlay.visibility = View.VISIBLE
        setupContainer.visibility = View.GONE
        errorOverlay.visibility = View.GONE
        webView.visibility = View.VISIBLE
    }

    private fun showSetup(errorMessage: String?) {
        loadingOverlay.visibility = View.GONE
        errorOverlay.visibility = View.GONE
        webView.visibility = View.GONE
        setupContainer.visibility = View.VISIBLE
        urlForm.visibility = View.VISIBLE
        codeCard.visibility = View.GONE

        if (urlInput.text.isNullOrBlank()) {
            config.serverUrl?.let { urlInput.setText(it) }
        }
        if (errorMessage != null) {
            showSetupError(errorMessage)
        } else {
            hideSetupError()
        }
    }

    private fun showCodeCard(code: String) {
        urlForm.visibility = View.GONE
        codeCard.visibility = View.VISIBLE
        codeText.text = code
        hideSetupError()
    }

    private fun showSetupError(message: String) {
        setupError.text = message
        setupError.visibility = View.VISIBLE
    }

    private fun hideSetupError() {
        setupError.visibility = View.GONE
    }

    private fun showError(detail: String) {
        loadingOverlay.visibility = View.GONE
        setupContainer.visibility = View.GONE
        webView.visibility = View.GONE
        errorOverlay.visibility = View.VISIBLE
        errorDetail.text = detail
    }

    private fun isSameOrigin(baseUrl: String, target: Uri): Boolean {
        val base = Uri.parse(baseUrl)
        return base.scheme == target.scheme &&
            base.host.equals(target.host, ignoreCase = true) &&
            effectivePort(base) == effectivePort(target)
    }

    private fun effectivePort(uri: Uri): Int {
        if (uri.port != -1) return uri.port
        return if (uri.scheme == "https") 443 else 80
    }

    private fun extractTargetPath(intent: Intent?): String? {
        val extra = intent?.getStringExtra(EXTRA_PATH)
        if (!extra.isNullOrBlank()) return extra
        val data = intent?.data ?: return null
        val path = data.path ?: return null
        val query = data.query?.let { "?$it" } ?: ""
        return "$path$query"
    }

    private fun buildTargetUrl(baseUrl: String, path: String?): String {
        if (path.isNullOrBlank()) return baseUrl
        val normalizedPath = if (path.startsWith("/")) path else "/$path"
        return "$baseUrl$normalizedPath"
    }

    companion object {
        const val EXTRA_PATH = "path"
        private const val POLL_INTERVAL_MS = 2_000L
        private const val MAX_SPLASH_MS = 1_200L
        private const val BRIDGE_NAME = "hopApp"
    }
}
