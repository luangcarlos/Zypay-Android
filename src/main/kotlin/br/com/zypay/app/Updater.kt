package br.com.zypay.app

import org.json.JSONArray
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

// Consulta o GitHub Releases em segundo plano e devolve o APK mais novo que o instalado, se houver.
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
                            a.optString("label"), a.optString("browser_download_url")))
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    fun shutdown() = worker.shutdown()
}
