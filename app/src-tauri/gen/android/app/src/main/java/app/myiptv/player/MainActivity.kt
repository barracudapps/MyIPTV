package app.myiptv.player

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.FileProvider
import java.io.File
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  // L'interface est une seule page : l'historique du WebView ne sert à rien pour Retour.
  override val handleBackNavigation: Boolean = false

  // Sans ce verrou, Android ignore les réponses multicast (mDNS, SSDP) : aucun écran
  // ne serait trouvé pour la diffusion.
  private var multicastLock: WifiManager.MulticastLock? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
    multicastLock = wifi?.createMulticastLock("myiptv-cast")?.apply {
      setReferenceCounted(false)
      acquire()
    }
  }

  override fun onDestroy() {
    multicastLock?.release()
    super.onDestroy()
  }

  override fun onWebViewCreate(webView: WebView) {
    val callback = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript("window.__myiptvBack ? window.__myiptvBack() : false") { handled ->
          if (handled != "true") {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
            isEnabled = true
          }
        }
      }
    }
    onBackPressedDispatcher.addCallback(this, callback)
    webView.addJavascriptInterface(Updater(), "MyIptvAndroid")
  }

  /**
   * Installation d'une mise à jour téléchargée depuis les releases GitHub (APK hors store).
   * Seul le fichier du dossier `updates/` du cache est accepté, et seulement s'il porte le
   * même nom de paquet et la même signature que l'application installée.
   */
  inner class Updater {
    @JavascriptInterface
    fun canInstall(): Boolean =
      Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()

    @JavascriptInterface
    fun versionName(): String = packageManager.getPackageInfo(packageName, 0).versionName ?: ""

    /** Renvoie « ok », « permission » (autorisation à donner dans Réglages) ou un message d'erreur. */
    @JavascriptInterface
    fun installApk(path: String): String {
      val updates = File(cacheDir, "updates").canonicalFile
      val apk = File(path).canonicalFile
      if (apk.parentFile != updates || !apk.isFile) return "fichier refusé"
      val archive = archiveInfo(apk) ?: return "paquet illisible"
      if (archive.packageName != packageName) return "paquet d'une autre application"
      if (signatures(archive) != signatures(installedInfo())) return "signature différente"
      if (!canInstall()) {
        // Android 8+ : l'utilisateur autorise une fois MyIPTV à installer des applications.
        startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
        return "permission"
      }
      val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", apk)
      val intent = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      startActivity(intent)
      return "ok"
    }

    private val flags: Int
      get() = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES else @Suppress("DEPRECATION") PackageManager.GET_SIGNATURES

    private fun archiveInfo(apk: File): PackageInfo? =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) packageManager.getPackageArchiveInfo(apk.path, PackageManager.PackageInfoFlags.of(flags.toLong()))
      else @Suppress("DEPRECATION") packageManager.getPackageArchiveInfo(apk.path, flags)

    private fun installedInfo(): PackageInfo =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(flags.toLong()))
      else @Suppress("DEPRECATION") packageManager.getPackageInfo(packageName, flags)

    /** Empreintes des certificats de signature, comparables entre deux paquets. */
    private fun signatures(info: PackageInfo): Set<String> {
      val sigs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        info.signingInfo?.let { if (it.hasMultipleSigners()) it.apkContentsSigners else it.signingCertificateHistory }
      } else @Suppress("DEPRECATION") info.signatures
      return sigs?.map { it.toCharsString() }?.toSet() ?: emptySet()
    }
  }
}
