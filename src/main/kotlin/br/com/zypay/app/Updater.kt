package br.com.zypay.app

import org.json.JSONArray
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

// Consulta o GitHub Releases em segundo plano e devolve o APK mais novo que o instalado, se houver.
// Também baixa esse APK e confere o SHA-256 publicado pelo GitHub antes de entregá-lo ao instalador.
// Só lê dados públicos: não envia identificador, carteira nem nada do aparelho além do pedido HTTPS.
class Updater(private val installed: Long) {
    private val worker = Executors.newSingleThreadExecutor()
    @Volatile private var running = false

    fun check(done: (Policy.Update?) -> Unit) {
        if (running) return
        running = true
        worker.execute {
            val found = runCatching { Policy.pickUpdate(releases(), installed) }.getOrNull()
            running = false
            done(found)
        }
    }

    private fun releases(): List<Policy.Release> {
        val conn = URL(Policy.UPDATE_API).openConnection() as HttpURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 8000
            conn.readTimeout = 8000
            conn.useCaches = false
            conn.setRequestProperty("Accept", "application/vnd.github+json")
            conn.setRequestProperty("User-Agent", "Zypay-Android")
            if (conn.responseCode != 200) return emptyList()
            val out = ByteArrayOutputStream()
            conn.inputStream.use { input ->
                val buf = ByteArray(16384)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    check(out.size() <= Policy.UPDATE_MAX_BYTES)
                }
            }
            val list = JSONArray(out.toString(Charsets.UTF_8.name()))
            return buildList {
                for (i in 0 until list.length()) {
                    val r = list.optJSONObject(i) ?: continue
                    val assets = r.optJSONArray("assets") ?: continue
                    for (j in 0 until assets.length()) {
                        val a = assets.optJSONObject(j) ?: continue
                        add(Policy.Release(r.optBoolean("draft", true), a.optString("name"),
                            a.optString("label"), a.optString("browser_download_url"),
                            a.optString("digest").takeIf { it.isNotEmpty() }))
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    // Baixa o APK para dir/Zypay-<versão>.apk. Devolve o arquivo só se o SHA-256 bater com o do GitHub.
    fun download(update: Policy.Update, dir: File, done: (File?) -> Unit) {
        val sha = update.sha256 ?: return done(null)
        worker.execute {
            val target = File(dir, "Zypay-" + update.version + ".apk")
            val part = File(dir, "Zypay-" + update.version + ".part")
            val ok = runCatching {
                dir.mkdirs()
                dir.listFiles()?.forEach { if (it != target) it.delete() }
                if (target.isFile && hash(target) == sha) return@runCatching true
                target.delete()
                fetch(update.url, part)
                hash(part) == sha && part.renameTo(target)
            }.getOrDefault(false)
            part.delete()
            if (!ok) target.delete()
            done(if (ok) target else null)
        }
    }

    private fun fetch(start: String, out: File) {
        var url = start
        repeat(Policy.UPDATE_REDIRECTS + 1) {
            check(Policy.updateHost(url))
            val conn = URL(url).openConnection() as HttpURLConnection
            try {
                conn.instanceFollowRedirects = false
                conn.connectTimeout = 10000
                conn.readTimeout = 20000
                conn.useCaches = false
                conn.setRequestProperty("Accept", "application/octet-stream")
                conn.setRequestProperty("User-Agent", "Zypay-Android")
                when (conn.responseCode) {
                    301, 302, 303, 307, 308 -> {
                        url = URL(URL(url), requireNotNull(conn.getHeaderField("Location"))).toString()
                        return@repeat
                    }
                    200 -> {}
                    else -> error("HTTP " + conn.responseCode)
                }
                check(conn.contentLengthLong <= Policy.UPDATE_APK_MAX)
                var total = 0L
                conn.inputStream.use { input -> out.outputStream().use { output ->
                    val buf = ByteArray(65536)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        check(total <= Policy.UPDATE_APK_MAX)
                        output.write(buf, 0, n)
                    }
                } }
                return
            } finally {
                conn.disconnect()
            }
        }
        error("redirecionamentos demais")
    }

    private fun hash(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(65536)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    fun shutdown() = worker.shutdown()
}
