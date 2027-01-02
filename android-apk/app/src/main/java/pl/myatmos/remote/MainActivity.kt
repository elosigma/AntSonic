package pl.myatmos.remote

import android.Manifest
import android.annotation.SuppressLint
import android.app.Dialog
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.os.PowerManager
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import kotlin.math.roundToInt

class MainActivity : AppCompatActivity() {
    companion object {
        const val OFFLINE_URL = "https://appassets.androidplatform.net/assets/web/index.html"
        const val DESKTOP_CHROME_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        const val MOBILE_CHROME_UA =
            "Mozilla/5.0 (Linux; Android 15; SM-S938B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    }

    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraPermissionRequest: PermissionRequest? = null
    private var gdriveProxy: GDriveStreamProxy? = null

    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private lateinit var rootContainer: FrameLayout
    private lateinit var mainWebView: BackgroundAudioWebView
    private var mediaWebView: BackgroundAudioWebView? = null
    private var oauthDialog: Dialog? = null

    @Volatile private var bgPlaybackEnabled: Boolean = true
    @Volatile private var mediaBrowserVisible: Boolean = false
    @Volatile private var activeMediaService: String = "spotify"
    @Volatile private var activeMediaTitle: String = ""
    @Volatile private var activeMediaArtist: String = ""
    @Volatile private var activeMediaPlaying: Boolean = false
    @Volatile private var activeMediaDspMode: String = "native_drm"
    @Volatile private var lastSpatialConfigJson: String =
        """{"enabled":true,"mode":"audio_8d","vocals":1.0,"drums":1.0,"bass":1.0,"instruments":1.0,"spatialWidth":1.25,"reverbMix":0.45,"distanceM":2.8}"""

    private val cameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val req = pendingCameraPermissionRequest
        pendingCameraPermissionRequest = null
        if (req != null) {
            if (granted) req.grant(req.resources) else req.deny()
        }
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* Service works regardless; notification shows if granted */ }

    private val filePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = fileUploadCallback
        fileUploadCallback = null
        if (cb == null) return@registerForActivityResult
        if (result.resultCode == RESULT_OK && result.data != null) {
            val data = result.data!!
            val uris = mutableListOf<Uri>()
            data.clipData?.let { clip ->
                for (i in 0 until clip.itemCount) {
                    uris.add(clip.getItemAt(i).uri)
                }
            } ?: data.data?.let { uri ->
                uris.add(uri)
            }
            cb.onReceiveValue(if (uris.isNotEmpty()) uris.toTypedArray() else null)
        } else {
            cb.onReceiveValue(null)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.parseColor("#202020")

        // Enable persistent cookies across app restarts (keeps Spotify & YouTube logged in!)
        CookieManager.getInstance().setAcceptCookie(true)

        // Start temporary-cache Google Drive Range 206 streaming proxy
        val proxy = GDriveStreamProxy(java.io.File(cacheDir, "myatmos_gdrive_cache"))
        proxy.start()
        gdriveProxy = proxy

        // Connect lockscreen/Bluetooth media buttons from foreground service to active player
        AntSonicPlaybackService.mediaControlListener = { cmd ->
            runOnUiThread {
                handleRemoteMediaCommand(cmd)
            }
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val webView = BackgroundAudioWebView(this)
        mainWebView = webView
        webView.keepAliveInBackground = bgPlaybackEnabled
        webView.isFocusable = true
        webView.isFocusableInTouchMode = true
        webView.setBackgroundColor(Color.parseColor("#202020"))
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        webView.addJavascriptInterface(AndroidBridge(proxy), "MyAtmosAndroid")
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
        }

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#202020"))
            addView(
                webView,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }
        }

        // Enable fullscreen video, camera permission (3D head scan), & file chooser inside main WebView
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                showFullscreenCustomView(view, callback)
            }

            override fun onHideCustomView() {
                hideFullscreenCustomView()
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val wantsVideo = request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                val wantsDrm = request.resources.contains(PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID)
                if (wantsDrm && !wantsVideo) {
                    runOnUiThread { request.grant(arrayOf(PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID)) }
                    return
                }
                if (!wantsVideo) {
                    request.deny()
                    return
                }
                if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    runOnUiThread { request.grant(request.resources) }
                } else {
                    pendingCameraPermissionRequest?.deny()
                    pendingCameraPermissionRequest = request
                    cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                fileUploadCallback?.onReceiveValue(null)
                fileUploadCallback = filePathCallback
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                return try {
                    filePickerLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    fileUploadCallback = null
                    false
                }
            }
        }

        setContentView(rootContainer)
        webView.loadUrl(OFFLINE_URL)

        // Request POST_NOTIFICATIONS on Android 13+ so lockscreen media controls appear immediately
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun showFullscreenCustomView(view: View?, callback: WebChromeClient.CustomViewCallback?) {
        if (view == null) return
        if (customView != null) {
            callback?.onCustomViewHidden()
            return
        }
        customView = view
        customViewCallback = callback
        mainWebView.visibility = View.GONE
        mediaWebView?.visibility = View.INVISIBLE
        rootContainer.addView(
            view,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        )
    }

    private fun hideFullscreenCustomView() {
        val view = customView ?: return
        rootContainer.removeView(view)
        customView = null
        customViewCallback?.onCustomViewHidden()
        customViewCallback = null
        mainWebView.visibility = View.VISIBLE
        if (mediaBrowserVisible) {
            mediaWebView?.visibility = View.VISIBLE
        }
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_VISIBLE
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun ensureMediaWebView(): BackgroundAudioWebView {
        mediaWebView?.let { return it }

        val wv = BackgroundAudioWebView(this)
        wv.keepAliveInBackground = bgPlaybackEnabled
        wv.isFocusable = true
        wv.isFocusableInTouchMode = true
        wv.setOnTouchListener { v, event ->
            if (event.action == MotionEvent.ACTION_DOWN && !v.hasFocus()) {
                v.requestFocus()
            }
            false
        }
        wv.setBackgroundColor(Color.parseColor("#141414"))
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)

        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            textZoom = 100
            builtInZoomControls = true
            displayZoomControls = false
            javaScriptCanOpenWindowsAutomatically = true
            setSupportMultipleWindows(true)
            userAgentString = DESKTOP_CHROME_UA
        }

        wv.addJavascriptInterface(object {
            @JavascriptInterface
            fun onTrackState(title: String, artist: String, playing: Boolean, dspMode: String) {
                activeMediaTitle = title
                activeMediaArtist = artist
                activeMediaPlaying = playing
                activeMediaDspMode = dspMode
                if (playing || bgPlaybackEnabled) {
                    val svcLabel = when (activeMediaService) {
                        "spotify" -> "Spotify"
                        "ytmusic" -> "YouTube Music"
                        else -> "YouTube"
                    }
                    val dspLabel = when (dspMode) {
                        "webaudio_71_hrtf" -> "7.1.2 Virtual Surround"
                        "webaudio_8d_hrtf" -> "8D HRTF 360°"
                        "webaudio_4stem_hrtf" -> "4 Stemy HRTF 3D"
                        else -> "Spatial 3D DSP"
                    }
                    val sub = buildString {
                        if (artist.isNotBlank()) append("$artist • ")
                        append("$svcLabel • $dspLabel")
                    }
                    startOrUpdatePlaybackService(title.ifBlank { svcLabel }, sub, playing)
                }
                pushTrackUpdateToMainUi(title, artist, playing, dspMode)
            }
        }, "AntSonicMediaBridge")

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                val scheme = (uri.scheme ?: "").lowercase()
                // Block spotify:// or intent:// links from kicking the user out of AntSonic!
                if (scheme == "spotify" || scheme == "intent" || scheme == "vnd.youtube" || scheme == "market") {
                    return true
                }
                if (scheme == "http" || scheme == "https") {
                    return false
                }
                return true
            }

            override fun onPageCommitVisible(view: WebView?, url: String?) {
                super.onPageCommitVisible(view, url)
                view?.evaluateJavascript(WebViewSpatialInjector.INJECT_JS, null)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                CookieManager.getInstance().flush()
                view?.evaluateJavascript(WebViewSpatialInjector.INJECT_JS, null)
                val escapedCfg = JSONObject.quote(lastSpatialConfigJson)
                view?.evaluateJavascript("window.__antsonicApplySpatial && window.__antsonicApplySpatial($escapedCfg);", null)
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                showFullscreenCustomView(view, callback)
            }

            override fun onHideCustomView() {
                hideFullscreenCustomView()
            }

            // CRITICAL for Spotify Web Player (Widevine EME DRM)!
            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val allowed = request.resources.filter {
                    it == PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID
                }
                if (allowed.isNotEmpty()) {
                    runOnUiThread { request.grant(allowed.toTypedArray()) }
                } else {
                    request.deny()
                }
            }

            // Support OAuth login popups (Google / Apple / Facebook sign-in inside Spotify & YouTube)
            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?
            ): Boolean {
                val popup = WebView(this@MainActivity)
                popup.isFocusable = true
                popup.isFocusableInTouchMode = true
                popup.setOnTouchListener { v, event ->
                    if (event.action == MotionEvent.ACTION_DOWN && !v.hasFocus()) {
                        v.requestFocus()
                    }
                    false
                }
                CookieManager.getInstance().setAcceptThirdPartyCookies(popup, true)
                popup.settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    databaseEnabled = true
                    userAgentString = MOBILE_CHROME_UA
                    setSupportMultipleWindows(false)
                }
                val dialog = Dialog(this@MainActivity, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
                dialog.setContentView(
                    popup,
                    ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )
                dialog.window?.clearFlags(
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                        WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM
                )
                dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
                popup.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(v: WebView?, req: WebResourceRequest?): Boolean {
                        val s = (req?.url?.scheme ?: "").lowercase()
                        return s != "http" && s != "https"
                    }
                    override fun onPageFinished(v: WebView?, url: String?) {
                        CookieManager.getInstance().flush()
                    }
                }
                popup.webChromeClient = object : WebChromeClient() {
                    override fun onCloseWindow(window: WebView?) {
                        CookieManager.getInstance().flush()
                        dialog.dismiss()
                        if (oauthDialog === dialog) oauthDialog = null
                    }
                }
                dialog.setOnDismissListener {
                    CookieManager.getInstance().flush()
                    popup.destroy()
                    if (oauthDialog === dialog) oauthDialog = null
                }
                oauthDialog?.dismiss()
                oauthDialog = dialog
                dialog.show()

                val transport = resultMsg?.obj as? WebView.WebViewTransport
                transport?.webView = popup
                resultMsg?.sendToTarget()
                return true
            }
        }

        val lp = FrameLayout.LayoutParams(1, 1, Gravity.TOP or Gravity.START)
        rootContainer.addView(wv, lp)
        wv.translationX = -20000f
        mediaWebView = wv
        return wv
    }

    private fun applyMediaBounds(
        leftCss: Float,
        topCss: Float,
        widthCss: Float,
        heightCss: Float,
        dpr: Float,
        vwCss: Float = 0f,
        vhCss: Float = 0f
    ) {
        val wv = mediaWebView ?: return
        val maxW = mainWebView.width.takeIf { it > 0 } ?: resources.displayMetrics.widthPixels
        val maxH = mainWebView.height.takeIf { it > 0 } ?: resources.displayMetrics.heightPixels
        val scaleX = if (vwCss > 50f) (maxW.toFloat() / vwCss) else if (dpr > 0.1f) dpr else resources.displayMetrics.density
        val scaleY = if (vhCss > 50f) (maxH.toFloat() / vhCss) else scaleX
        val leftPx = (leftCss * scaleX).roundToInt().coerceIn(0, (maxW - 100).coerceAtLeast(0))
        val topPx = (topCss * scaleY).roundToInt().coerceIn(0, (maxH - 100).coerceAtLeast(0))
        val widthPx = (widthCss * scaleX).roundToInt().coerceIn(100, (maxW - leftPx).coerceAtLeast(100))
        val heightPx = (heightCss * scaleY).roundToInt().coerceIn(100, (maxH - topPx).coerceAtLeast(100))

        val lp = (wv.layoutParams as? FrameLayout.LayoutParams)
            ?: FrameLayout.LayoutParams(widthPx, heightPx, Gravity.TOP or Gravity.START)
        val changed = lp.width != widthPx || lp.height != heightPx || lp.leftMargin != leftPx || lp.topMargin != topPx
        if (changed) {
            lp.width = widthPx
            lp.height = heightPx
            lp.leftMargin = leftPx
            lp.topMargin = topPx
            wv.layoutParams = lp
        }
        val wasHidden = !mediaBrowserVisible
        wv.translationX = 0f
        if (wv.visibility != View.VISIBLE) {
            wv.visibility = View.VISIBLE
        }
        if (wasHidden) {
            // Only bringToFront & transfer focus when first showing — NEVER on keyboard resize (which dismisses IME!)
            wv.bringToFront()
            mainWebView.clearFocus()
            wv.requestFocus()
        }
        mediaBrowserVisible = true
    }

    private fun hideMediaViewOffscreen() {
        mediaBrowserVisible = false
        mediaWebView?.let { wv ->
            wv.clearFocus()
            // Keep View.VISIBLE off-screen so Chromium audio keeps streaming uninterrupted!
            wv.translationX = -20000f
        }
        mainWebView.requestFocus()
    }

    private fun startOrUpdatePlaybackService(title: String, subtitle: String, playing: Boolean) {
        if (!bgPlaybackEnabled && !AntSonicPlaybackService.isRunning) return
        val intent = Intent(this, AntSonicPlaybackService::class.java).apply {
            action = AntSonicPlaybackService.ACTION_START_OR_UPDATE
            putExtra(AntSonicPlaybackService.EXTRA_TITLE, title)
            putExtra(AntSonicPlaybackService.EXTRA_SUBTITLE, subtitle)
            putExtra(AntSonicPlaybackService.EXTRA_PLAYING, playing)
            putExtra(AntSonicPlaybackService.EXTRA_SPATIAL_JSON, lastSpatialConfigJson)
        }
        try {
            ContextCompat.startForegroundService(this, intent)
        } catch (_: Throwable) {}
    }

    private fun applySpatialEverywhere(jsonStr: String) {
        lastSpatialConfigJson = jsonStr
        // 1. Update Native Android DSP (active for Spotify DRM & system mix)
        val existingDsp = AntSonicPlaybackService.activeDsp
        if (existingDsp != null) {
            existingDsp.applyConfigFromJson(jsonStr)
        } else if (bgPlaybackEnabled) {
            val intent = Intent(this, AntSonicPlaybackService::class.java).apply {
                action = AntSonicPlaybackService.ACTION_APPLY_SPATIAL
                putExtra(AntSonicPlaybackService.EXTRA_SPATIAL_JSON, jsonStr)
            }
            try { ContextCompat.startForegroundService(this, intent) } catch (_: Throwable) {}
        }
        // 2. Update WebView injected 4-stem HRTF DSP (active for YouTube / YT Music)
        val escaped = JSONObject.quote(jsonStr)
        mediaWebView?.evaluateJavascript(
            "window.__antsonicApplySpatial && window.__antsonicApplySpatial($escaped);",
            null
        )
    }

    private fun handleRemoteMediaCommand(cmd: String) {
        if (cmd == "stop") {
            mediaWebView?.evaluateJavascript("window.__antsonicRemoteControl && window.__antsonicRemoteControl('pause');", null)
            mainWebView.evaluateJavascript("window.__antsonicHandleNativeMediaCmd && window.__antsonicHandleNativeMediaCmd('pause');", null)
            return
        }
        if (mediaWebView != null && (mediaBrowserVisible || activeMediaPlaying)) {
            val q = JSONObject.quote(cmd)
            mediaWebView?.evaluateJavascript("window.__antsonicRemoteControl && window.__antsonicRemoteControl($q);", null)
        } else {
            val q = JSONObject.quote(cmd)
            mainWebView.evaluateJavascript("window.__antsonicHandleNativeMediaCmd && window.__antsonicHandleNativeMediaCmd($q);", null)
        }
    }

    private fun pushTrackUpdateToMainUi(title: String, artist: String, playing: Boolean, dspMode: String) {
        val obj = JSONObject().apply {
            put("service", activeMediaService)
            put("title", title)
            put("artist", artist)
            put("playing", playing)
            put("dspMode", dspMode)
        }
        val js = "window.__antsonicOnAndroidMediaUpdate && window.__antsonicOnAndroidMediaUpdate(${obj});"
        runOnUiThread {
            mainWebView.evaluateJavascript(js, null)
        }
    }

    private fun isIgnoringBatteryOptimizations(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
        return pm.isIgnoringBatteryOptimizations(packageName)
    }

    inner class AndroidBridge(private val proxy: GDriveStreamProxy) {
        @JavascriptInterface
        fun getProxyUrl(): String = "http://127.0.0.1:${proxy.port}"

        @JavascriptInterface
        fun downloadFromDrive(url: String, filename: String): Boolean {
            return try {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                startActivity(intent)
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun embedBrowserShow(
            serviceKey: String,
            url: String,
            left: Float,
            top: Float,
            width: Float,
            height: Float,
            dpr: Float,
            vw: Float,
            vh: Float
        ) {
            runOnUiThread {
                val wv = ensureMediaWebView()
                val svcChanged = activeMediaService != serviceKey
                activeMediaService = serviceKey

                // Spotify & YouTube Music need Desktop Chrome UA so full Web Player works instead of "Download App"
                val desiredUa = if (serviceKey == "youtube") MOBILE_CHROME_UA else DESKTOP_CHROME_UA
                if (wv.settings.userAgentString != desiredUa) {
                    wv.settings.userAgentString = desiredUa
                }
                wv.settings.loadWithOverviewMode = (serviceKey != "youtube")

                applyMediaBounds(left, top, width, height, dpr, vw, vh)

                val curUrl = wv.url ?: ""
                val hostMatches = when (serviceKey) {
                    "spotify" -> curUrl.contains("spotify.com", ignoreCase = true)
                    "ytmusic" -> curUrl.contains("music.youtube.com", ignoreCase = true)
                    "youtube" -> curUrl.contains("youtube.com", ignoreCase = true) && !curUrl.contains("music.youtube.com", ignoreCase = true)
                    else -> false
                }
                if (curUrl.isBlank() || svcChanged || !hostMatches) {
                    wv.loadUrl(url)
                }

                if (bgPlaybackEnabled) {
                    val label = when (serviceKey) {
                        "spotify" -> "Spotify"
                        "ytmusic" -> "YouTube Music"
                        else -> "YouTube"
                    }
                    startOrUpdatePlaybackService(
                        activeMediaTitle.ifBlank { label },
                        "$label • Przestrzenne 5.1.2 (aktywne przy zgaszonym ekranie)",
                        true
                    )
                }
            }
        }

        @JavascriptInterface
        fun embedBrowserBounds(left: Float, top: Float, width: Float, height: Float, dpr: Float, vw: Float, vh: Float) {
            runOnUiThread {
                if (mediaBrowserVisible) {
                    applyMediaBounds(left, top, width, height, dpr, vw, vh)
                }
            }
        }

        @JavascriptInterface
        fun embedBrowserHide() {
            runOnUiThread {
                hideMediaViewOffscreen()
            }
        }

        @JavascriptInterface
        fun embedBrowserNav(action: String) {
            runOnUiThread {
                val wv = mediaWebView ?: return@runOnUiThread
                when (action) {
                    "back" -> if (wv.canGoBack()) wv.goBack()
                    "forward" -> if (wv.canGoForward()) wv.goForward()
                    "reload" -> wv.reload()
                    "playPause", "next", "prev" -> {
                        val q = JSONObject.quote(action)
                        wv.evaluateJavascript("window.__antsonicRemoteControl && window.__antsonicRemoteControl($q);", null)
                    }
                }
            }
        }

        @JavascriptInterface
        fun setBackgroundPlayback(enabled: Boolean) {
            bgPlaybackEnabled = enabled
            runOnUiThread {
                mainWebView.keepAliveInBackground = enabled
                mediaWebView?.keepAliveInBackground = enabled
                if (enabled) {
                    startOrUpdatePlaybackService(
                        activeMediaTitle.ifBlank { "AntSonic 3D" },
                        "Odtwarzanie przestrzenne 5.1.2 w tle aktywne",
                        true
                    )
                } else {
                    stopService(Intent(this@MainActivity, AntSonicPlaybackService::class.java))
                }
            }
        }

        @JavascriptInterface
        fun setSpatialConfig(jsonStr: String) {
            runOnUiThread {
                applySpatialEverywhere(jsonStr)
            }
        }

        @JavascriptInterface
        fun notifyLocalPlayback(title: String, playing: Boolean) {
            runOnUiThread {
                if (playing && bgPlaybackEnabled) {
                    startOrUpdatePlaybackService(
                        title.ifBlank { "AntSonic 3D" },
                        "4 Stemy HRTF 5.1.2 • Odtwarzanie w tle",
                        true
                    )
                } else if (!playing && AntSonicPlaybackService.isRunning && !activeMediaPlaying) {
                    startOrUpdatePlaybackService(
                        title.ifBlank { "AntSonic 3D" },
                        "Wstrzymano",
                        false
                    )
                }
            }
        }

        @JavascriptInterface
        fun getSpatialStatus(): String {
            val res = AntSonicPlaybackService.activeDsp?.getStatusJson() ?: JSONObject()
            res.put("bgPlaybackEnabled", bgPlaybackEnabled)
            res.put("bgServiceRunning", AntSonicPlaybackService.isRunning)
            res.put("batteryExempt", isIgnoringBatteryOptimizations())
            res.put("activeService", activeMediaService)
            res.put("dspMode", activeMediaDspMode)
            res.put("trackTitle", activeMediaTitle)
            res.put("trackArtist", activeMediaArtist)
            res.put("playing", activeMediaPlaying)
            return res.toString()
        }

        @JavascriptInterface
        @SuppressLint("BatteryLife")
        fun requestBatteryOptimizationExemption(): Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
            if (isIgnoringBatteryOptimizations()) return true
            return try {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:$packageName")
                }
                startActivity(intent)
                true
            } catch (_: Exception) {
                try {
                    startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                    true
                } catch (_: Exception) {
                    false
                }
            }
        }
    }

    override fun onPause() {
        CookieManager.getInstance().flush()
        if (!bgPlaybackEnabled) {
            mainWebView.onPause()
            mediaWebView?.onPause()
        }
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        mainWebView.onResume()
        mediaWebView?.onResume()
        mainWebView.resumeTimers()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (customView != null) {
            hideFullscreenCustomView()
            return
        }
        if (oauthDialog?.isShowing == true) {
            oauthDialog?.dismiss()
            return
        }
        if (mediaBrowserVisible && mediaWebView?.canGoBack() == true) {
            mediaWebView?.goBack()
            return
        }
        @Suppress("DEPRECATION")
        super.onBackPressed()
    }

    override fun onDestroy() {
        CookieManager.getInstance().flush()
        AntSonicPlaybackService.mediaControlListener = null
        stopService(Intent(this, AntSonicPlaybackService::class.java))
        oauthDialog?.dismiss()
        mediaWebView?.destroy()
        mediaWebView = null
        gdriveProxy?.stop()
        gdriveProxy = null
        super.onDestroy()
    }
}
