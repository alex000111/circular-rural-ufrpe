package br.ufrpe.onde.circular

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.GeolocationPermissions
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding
import androidx.webkit.WebResourceErrorCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

/**
 * Native Android shell for Onde? — Circular UFRPE (Campus Dois Irmãos).
 *
 *  • Loads the LIVE site (R.string.live_url) so every improvement reaches students immediately.
 *    Without internet it falls back to the copy bundled in the APK (https://appassets.androidplatform.net/).
 *  • While the student broadcasts the bus position ("Estou no Circular") the screen stays on and an
 *    ongoing notification "Transmitindo o Circular" (with a Stop button) is shown.
 *  • The web ⇄ Android bridge only accepts messages from the official site and the bundled copy.
 */
class MainActivity : ComponentActivity() {

  companion object {
    private const val ASSETS_HOST = "appassets.androidplatform.net"
    private const val FALLBACK_URL = "https://$ASSETS_HOST/index.html"
    private const val CHANNEL_ID = "beacon"
    private const val NOTIFICATION_ID = 42
    private const val ACTION_STOP_BEACON = "br.ufrpe.onde.circular.STOP_BEACON"
    private val ALLOWED_EXTERNAL_SCHEMES = setOf("https", "http", "mailto", "tel", "whatsapp", "geo")
  }

  private lateinit var webView: WebView
  private val liveUrl by lazy { getString(R.string.live_url) }
  private val liveHost by lazy { Uri.parse(liveUrl).host.orEmpty() }
  private var usingFallback = false
  private var beaconActive = false
  private var pendingGeoOrigin: String? = null
  private var pendingGeoCallback: GeolocationPermissions.Callback? = null

  private val locationPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestMultiplePermissions()
  ) { results ->
    val granted = results[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
      results[Manifest.permission.ACCESS_COARSE_LOCATION] == true
    pendingGeoCallback?.invoke(pendingGeoOrigin, granted, false)
    pendingGeoOrigin = null
    pendingGeoCallback = null
  }

  private val notificationPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission()
  ) { granted ->
    if (granted && beaconActive) showBeaconNotification(paused = false)
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    // UFRPE Institutional Navy (#1b2d4f) system bars with clean light icons
    WindowCompat.setDecorFitsSystemWindows(window, true)
    @Suppress("DEPRECATION")
    window.statusBarColor = Color.parseColor("#1b2d4f")
    @Suppress("DEPRECATION")
    window.navigationBarColor = Color.parseColor("#1b2d4f")
    val insetsController = WindowCompat.getInsetsController(window, window.decorView)
    insetsController.isAppearanceLightStatusBars = false
    insetsController.isAppearanceLightNavigationBars = false

    val rootContainer = FrameLayout(this).apply {
      setBackgroundColor(Color.parseColor("#1b2d4f"))
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    }

    webView = WebView(this).apply {
      layoutParams = FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT,
        FrameLayout.LayoutParams.MATCH_PARENT
      )
      setBackgroundColor(Color.parseColor("#1b2d4f"))
    }
    rootContainer.addView(webView)
    setContentView(rootContainer)

    ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { v, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
      v.updatePadding(left = bars.left, top = bars.top, right = bars.right, bottom = bars.bottom)
      insets
    }

    val assetLoader = WebViewAssetLoader.Builder()
      .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
      .build()

    webView.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      databaseEnabled = true
      setGeolocationEnabled(true)
      allowFileAccess = false
      allowContentAccess = false
      mediaPlaybackRequiresUserGesture = false
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      userAgentString = "$userAgentString OndeUFRPE-Android/1.2"
    }

    webView.webViewClient = object : WebViewClientCompat() {
      override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest
      ): WebResourceResponse? {
        return assetLoader.shouldInterceptRequest(request.url)
      }

      override fun shouldOverrideUrlLoading(
        view: WebView,
        request: WebResourceRequest
      ): Boolean {
        val scheme = request.url.scheme.orEmpty().lowercase()
        val host = request.url.host.orEmpty()
        // Only HTTPS requests to the official site or bundled offline copy stay inside the app
        if (scheme == "https" && (host == ASSETS_HOST || host == liveHost)) return false
        // WhatsApp, phone, mail and other allowlisted links open in their own Android apps
        return openExternalUri(request.url)
      }

      override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceErrorCompat
      ) {
        super.onReceivedError(view, request, error)
        if (request.isForMainFrame && request.url.host == liveHost) loadFallback()
      }

      override fun onReceivedHttpError(
        view: WebView,
        request: WebResourceRequest,
        errorResponse: WebResourceResponse
      ) {
        super.onReceivedHttpError(view, request, errorResponse)
        if (request.isForMainFrame && request.url.host == liveHost && errorResponse.statusCode >= 500) loadFallback()
      }
    }

    webView.webChromeClient = object : WebChromeClient() {
      override fun onGeolocationPermissionsShowPrompt(
        origin: String,
        callback: GeolocationPermissions.Callback
      ) {
        val uri = Uri.parse(origin)
        val allowedOrigin = uri.scheme.equals("https", ignoreCase = true) &&
          (uri.host == liveHost || uri.host == ASSETS_HOST)
        if (!allowedOrigin) {
          callback.invoke(origin, false, false)
          return
        }

        val hasFine = ContextCompat.checkSelfPermission(
          this@MainActivity,
          Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        val hasCoarse = ContextCompat.checkSelfPermission(
          this@MainActivity,
          Manifest.permission.ACCESS_COARSE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED

        if (hasFine || hasCoarse) {
          callback.invoke(origin, true, false)
        } else {
          pendingGeoCallback?.invoke(pendingGeoOrigin, false, false)
          pendingGeoOrigin = origin
          pendingGeoCallback = callback
          locationPermissionLauncher.launch(
            arrayOf(
              Manifest.permission.ACCESS_FINE_LOCATION,
              Manifest.permission.ACCESS_COARSE_LOCATION
            )
          )
        }
      }
    }

    installWebBridge()

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        if (webView.canGoBack()) {
          webView.goBack()
        } else {
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
        }
      }
    })

    if (savedInstanceState != null) {
      webView.restoreState(savedInstanceState)
    } else if (isOnline()) {
      webView.loadUrl(liveUrl)
    } else {
      loadFallback()
    }

    handleIntent(intent)
  }

  // ── Live site with offline fallback ────────────────────────────────────────
  private fun isOnline(): Boolean {
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
    val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
    return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
      caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
  }

  private fun loadFallback() {
    if (usingFallback) return
    usingFallback = true
    webView.post { webView.loadUrl(FALLBACK_URL) }
  }

  // ── Web ⇄ Android bridge (window.OndeAndroid.postMessage) ───────────────────
  private fun installWebBridge() {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
    val allowed = setOf("https://$liveHost", "https://$ASSETS_HOST")
    WebViewCompat.addWebMessageListener(webView, "OndeAndroid", allowed) { _, message, _, isMainFrame, _ ->
      if (!isMainFrame) return@addWebMessageListener
      when (message.data) {
        "beacon:start" -> onBeaconStarted()
        "beacon:stop" -> onBeaconStopped()
        "beacon:paused" -> if (beaconActive) showBeaconNotification(paused = true)
        "beacon:resumed" -> if (beaconActive) showBeaconNotification(paused = false)
      }
    }
  }

  private fun onBeaconStarted() {
    beaconActive = true
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
    } else {
      showBeaconNotification(paused = false)
    }
  }

  private fun onBeaconStopped() {
    beaconActive = false
    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    NotificationManagerCompat.from(this).cancel(NOTIFICATION_ID)
  }

  @SuppressLint("MissingPermission")
  private fun showBeaconNotification(paused: Boolean) {
    val manager = NotificationManagerCompat.from(this)
    if (!manager.areNotificationsEnabled()) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(CHANNEL_ID, getString(R.string.beacon_channel_name), NotificationManager.IMPORTANCE_LOW).apply {
        description = getString(R.string.beacon_channel_description)
        setShowBadge(false)
      }
      (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(channel)
    }
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val openApp = PendingIntent.getActivity(
      this, 0,
      Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      flags
    )
    val stop = PendingIntent.getActivity(
      this, 1,
      Intent(this, MainActivity::class.java).setAction(ACTION_STOP_BEACON).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      flags
    )
    val text = if (paused) getString(R.string.beacon_paused_text) else getString(R.string.beacon_active_text)
    val notification = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_launcher_foreground)
      .setContentTitle(getString(if (paused) R.string.beacon_paused_title else R.string.beacon_active_title))
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setColor(Color.parseColor("#1b2d4f"))
      .setContentIntent(openApp)
      .addAction(0, getString(R.string.beacon_stop_action), stop)
      .build()
    manager.notify(NOTIFICATION_ID, notification)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    handleIntent(intent)
  }

  private fun handleIntent(intent: Intent?) {
    if (intent?.action == ACTION_STOP_BEACON) {
      webView.evaluateJavascript("window.ondeStopBeacon && window.ondeStopBeacon()", null)
      onBeaconStopped()
    }
  }

  override fun onPause() {
    super.onPause()
    if (beaconActive) {
      showBeaconNotification(paused = true)
    } else {
      webView.onPause()
    }
  }

  override fun onResume() {
    super.onResume()
    webView.onResume()
    if (beaconActive) {
      showBeaconNotification(paused = false)
    } else if (usingFallback && isOnline()) {
      usingFallback = false
      webView.loadUrl(liveUrl)
    }
  }

  private fun openExternalUri(uri: Uri): Boolean {
    val scheme = uri.scheme.orEmpty().lowercase()
    if (scheme !in ALLOWED_EXTERNAL_SCHEMES) return true
    return try {
      val intent = Intent(Intent.ACTION_VIEW, uri).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      startActivity(intent)
      true
    } catch (_: Exception) {
      true
    }
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    webView.saveState(outState)
  }

  override fun onDestroy() {
    NotificationManagerCompat.from(this).cancel(NOTIFICATION_ID)
    webView.destroy()
    super.onDestroy()
  }
}
