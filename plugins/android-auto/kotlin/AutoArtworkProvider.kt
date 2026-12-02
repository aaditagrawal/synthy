package expo.modules.audio.service

import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.os.Process
import java.io.File
import java.io.FileNotFoundException
import java.net.URL
import java.util.UUID

/** Opens local cover files on demand. A read-only grant covers one active account's images. */
class AutoArtworkProvider : ContentProvider() {
  override fun onCreate() = true

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    val context = context ?: throw FileNotFoundException()
    val parts = uri.pathSegments
    val scope = active ?: throw FileNotFoundException()
    if (mode != "r" || parts.size != 3 || parts[0] != scope.token) throw FileNotFoundException()
    val store = CoverStore.entries.find { it.key == parts[1] && it.names.matches(parts[2]) } ?: throw FileNotFoundException()
    fun cover(store: CoverStore, name: String): File? {
      val file = File(store.directory(context, scope.account).canonicalFile, name)
      return file.takeIf { it.canonicalFile == it && it.isFile }
    }
    val file = cover(store, parts[2]) ?: uri.getQueryParameter("saved")
      ?.takeIf { store == CoverStore.CACHE && CoverStore.DOWNLOAD.names.matches(it) }
      ?.let { cover(CoverStore.DOWNLOAD, it) } ?: throw FileNotFoundException()
    return synchronized(Companion) {
      if (scope !== active) throw FileNotFoundException()
      ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    }
  }

  override fun getType(uri: Uri) = "image/*"
  override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
                     selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
  override fun insert(uri: Uri, values: ContentValues?): Uri = throw UnsupportedOperationException()
  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int =
    throw UnsupportedOperationException()
  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int =
    throw UnsupportedOperationException()

  private enum class CoverStore(val key: String, val names: Regex) {
    CACHE("cache", Regex("[0-9a-f]{32}-[0-9a-f-]{36}\\.img")),
    DOWNLOAD("download", Regex("[A-Za-z0-9_~-]{1,247}-600\\.jpg")),
    PLAYER("player", Regex("[0-9a-f]{64}\\.jpg"));

    fun directory(context: Context, account: String): File = when (this) {
      CACHE -> File(context.cacheDir, "rill-artwork/$account")
      DOWNLOAD -> File(context.filesDir, "beatly/$account/art")
      PLAYER -> File(context.cacheDir, "beatly-private-media/$account")
    }
  }

  companion object {
    private val accountId = Regex("[0-9a-f]{16}")
    private val grantFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
    private class Scope(val account: String) {
      val token = UUID.randomUUID().toString()
      val readers = mutableSetOf<String>()
      var context: Context? = null
      var prefix: Uri? = null
      fun uri(context: Context): Uri = prefix ?: Uri.Builder().scheme(ContentResolver.SCHEME_CONTENT)
        .authority(context.packageName + ".autoart").appendPath(token).build().also { prefix = it }
    }
    @Volatile private var active: Scope? = null

    @Synchronized fun setAccount(id: String?) {
      val old = active
      if (old?.account == id) return
      active = id?.takeIf(accountId::matches)?.let(::Scope)
      old?.context?.let { it.revokeUriPermission(checkNotNull(old.prefix), Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }

    /** Android drops grants when the host is force-stopped or updated, so each new connection grants again. */
    @Synchronized internal fun grantReader(context: Context, pkg: String, uid: Int, renew: Boolean = false): Boolean {
      val scope = active ?: return false
      if (uid != Process.myUid() && (renew || pkg !in scope.readers)) {
        if (context.packageManager.getPackagesForUid(uid)?.contains(pkg) != true) return false
        try {
          context.grantUriPermission(pkg, scope.uri(context), grantFlags)
        } catch (_: SecurityException) { return false }
        scope.readers.add(pkg)
        scope.context = context.applicationContext
      }
      return true
    }

    @Synchronized internal fun image(context: Context, pkg: String, uid: Int, account: String, cache: String, download: String): Uri? {
      val scope = active?.takeIf { it.account == account } ?: return null
      val saved = download.removePrefix("art/").takeIf { download.startsWith("art/") && CoverStore.DOWNLOAD.names.matches(it) }
      val uri = scope.uri(context).buildUpon()
      // Android may purge the cache directory while the database still names the file.
      if (CoverStore.CACHE.names.matches(cache) && File(CoverStore.CACHE.directory(context, account), cache).isFile) {
        uri.appendPath(CoverStore.CACHE.key).appendPath(cache)
        if (saved != null) uri.appendQueryParameter("saved", saved)
      } else if (saved != null) uri.appendPath(CoverStore.DOWNLOAD.key).appendPath(saved)
      else return null
      return if (grantReader(context, pkg, uid)) uri.build() else null
    }

    @Synchronized internal fun nowPlaying(context: Context, file: URL): Uri? {
      val scope = active ?: return null
      if (file.protocol != "file" || file.host.isNotEmpty()) return null
      val local = try { File(file.toURI()) } catch (_: Exception) { return null }
      val store = CoverStore.entries.find { it.names.matches(local.name) && it.directory(context, scope.account) == local.parentFile }
        ?: return null
      return scope.uri(context).buildUpon().appendPath(store.key).appendPath(local.name).build()
    }
  }
}
