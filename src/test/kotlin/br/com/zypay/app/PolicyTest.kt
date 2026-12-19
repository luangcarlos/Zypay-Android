package br.com.zypay.app

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PolicyTest {
    private val release = "a".repeat(64)
    private val known = setOf("mobile.html", "android.js", "p2p/release.json", "auth/wallet.js")
    private fun route(url: String, method: String = "GET", main: Boolean = false): Policy.Route {
        val u = java.net.URI(url)
        return Policy.route(u.scheme, u.host, u.rawAuthority, u.rawPath, u.rawQuery, method, main, url) { it in known }
    }

    @Test fun servesOnlyKnownAssets() {
        assertEquals(Policy.Route.Asset("android.js"), route("${Policy.ORIGIN}/android.js"))
        assertEquals(Policy.Route.Asset("mobile.html"), route(Policy.START, main = true))
        assertEquals(Policy.Route.Deny, route("${Policy.ORIGIN}/index.php"))
        assertEquals(Policy.Route.Deny, route("${Policy.ORIGIN}/p2p/../auth/wallet.js"))
        assertEquals(Policy.Route.Deny, route("${Policy.ORIGIN}/auth%2Fwallet.js"))
        assertEquals(Policy.Route.Deny, route("${Policy.ORIGIN}/android.js?x=1"))
        assertEquals(Policy.Route.Deny, route("${Policy.ORIGIN}/android.js", method = "POST"))
        assertEquals(Policy.Route.Deny, route("${Policy.ORIGIN}/android.js", main = true))
        assertEquals(Policy.Route.Deny, route("https://${Policy.HOST}:444/android.js"))
        assertEquals(Policy.Route.Deny, route("https://user@${Policy.HOST}/android.js"))
        assertEquals(Policy.Route.Deny, route("${Policy.ORIGIN}/"))
    }

    @Test fun networkOnlyForHttpsSubresources() {
        assertEquals(Policy.Route.Network, route("https://app.zypay.com.br/p2p/bootstrap.php", "POST"))
        assertEquals(Policy.Route.Network, route("https://forno.celo.org/", "POST"))
        assertEquals(Policy.Route.Deny, route("http://app.zypay.com.br/p2p/bootstrap.php"))
        assertEquals(Policy.Route.Deny, route("https://evil.example/", main = true))
        assertEquals(Policy.Route.Deny, route("https://evil.example/", "PUT"))
        assertEquals(Policy.Route.Deny, route("https://evil.example/", "DELETE"))
    }

    @Test fun navigationOnlyToStart() {
        assertTrue(Policy.navigationAllowed(Policy.START, true))
        assertFalse(Policy.navigationAllowed(Policy.START, false))
        assertFalse(Policy.navigationAllowed("https://evil.example/", true))
        assertFalse(Policy.navigationAllowed("${Policy.START}#x", true))
    }

    @Test fun externalLinksAreAllowListed() {
        assertEquals("https://github.com/luangcarlos/Zypay/blob/teste-aaaaaaaaaaaa/API.md",
            Policy.externalTarget("${Policy.ORIGIN}/API.md", release))
        assertEquals("https://github.com/luangcarlos/Zypay/releases/download/teste-aaaaaaaaaaaa/Zypay.zip",
            Policy.externalTarget("${Policy.ORIGIN}/downloads/Zypay.zip", release))
        assertEquals("https://github.com/luangcarlos/Zypay-Android",
            Policy.externalTarget("https://github.com/luangcarlos/Zypay-Android", release))
        assertNull(Policy.externalTarget("https://github.com/luangcarlos/Zypay/../evil", release))
        assertNull(Policy.externalTarget("intent://scan#Intent;end", release))
        assertNull(Policy.externalTarget("javascript:alert(1)", release))
        assertNull(Policy.externalTarget("${Policy.ORIGIN}/API.md", "xyz"))
    }

    @Test fun identifiers() {
        assertTrue(Policy.isUuid("123e4567-e89b-42d3-a456-426614174000"))
        assertFalse(Policy.isUuid("123E4567-E89B-42D3-A456-426614174000"))
        assertFalse(Policy.isUuid("1-2-3-4-5"))
        assertFalse(Policy.isUuid(null))
        assertTrue(Policy.isRelease(release))
        assertFalse(Policy.isRelease("A".repeat(64)))
    }

    @Test fun backupAndNfcLimits() {
        assertEquals(64L, Policy.backupSize("64"))
        assertNull(Policy.backupSize("63"))
        assertNull(Policy.backupSize((65L * 1024 * 1024 + 1).toString()))
        assertNull(Policy.backupSize("abc"))
        assertTrue(Policy.backupHeader("ZYPAY-BACKUP-2\nresto".toByteArray()))
        assertFalse(Policy.backupHeader("ZYPAY".toByteArray()))
        assertFalse(Policy.backupHeader("ZYPAY-BACKUP-1\nresto".toByteArray()))
        assertTrue(Policy.nfcPayload("ZYPAY2abcdef"))
        assertFalse(Policy.nfcPayload("ZYPAY2"))
        assertFalse(Policy.nfcPayload("https://x.y/abcdef"))
        assertFalse(Policy.nfcPayload("ZYPAY1" + "x".repeat(2048)))
    }

    @Test fun pdfRules() {
        assertEquals("comprovante-zypay-1a2b3c4d.pdf", Policy.pdfName("comprovante-zypay-1a2b3c4d.pdf"))
        assertNull(Policy.pdfName("../comprovante-zypay-1a2b3c4d.pdf"))
        assertNull(Policy.pdfName("comprovante-zypay-1a2b.pdf/x"))
        assertNull(Policy.pdfName("outro.pdf"))
        assertTrue(Policy.pdfBytes(("%PDF-1.4\n" + "x".repeat(80)).toByteArray()))
        assertFalse(Policy.pdfBytes(("<html>" + "x".repeat(80)).toByteArray()))
        assertFalse(Policy.pdfBytes("%PDF-".toByteArray()))
        assertTrue(Policy.needsUnlocked("sharePdf"))
    }

    @Test fun alertRules() {
        assertEquals("Zypay", Policy.alert("Zypay", "Transferência recebida", "a1")?.title)
        assertNull(Policy.alert(" ", "texto", ""))
        assertNull(Policy.alert("x".repeat(81), "texto", ""))
        assertNull(Policy.alert("Zypay", "y".repeat(241), ""))
        assertNull(Policy.alert("Zypay", "linha\u0000", ""))
        assertFalse(Policy.needsUnlocked("notify")) // chega com o app bloqueado ou em segundo plano
        val now = 1_000_000L
        assertTrue(Policy.alertAllowed(List(9) { now - 1000 }, now))
        assertFalse(Policy.alertAllowed(List(10) { now - 1000 }, now))
        assertTrue(Policy.alertAllowed(List(10) { now - 60_000 }, now))
    }

    @Test fun lockRules() {
        assertFalse(Policy.lockDue(0, 100_000))
        assertFalse(Policy.lockDue(10_000, 39_999))
        assertTrue(Policy.lockDue(10_000, 40_000))
        assertTrue(Policy.lockDue(50_000, 10_000)) // relógio voltou (reinício): bloqueia
        for (action in listOf("save", "scan", "write", "external", "unknown")) assertTrue(action, Policy.needsUnlocked(action))
        for (action in listOf("capabilities", "cancelNfc", "chunk", "finish", "cancel", "seal", "open"))
            assertFalse(action, Policy.needsUnlocked(action))
    }

    @Test fun webViewVersion() {
        assertEquals(131, Policy.webViewMajor("131.0.6778.39"))
        assertEquals(0, Policy.webViewMajor(null))
        assertEquals(0, Policy.webViewMajor("abc"))
        assertTrue(Policy.webViewSupported("120.0.0.0"))
        assertFalse(Policy.webViewSupported("119.0.6045.193"))
        assertFalse(Policy.webViewSupported(""))
    }

    @Test fun sealedEnvelope() {
        val iv = ByteArray(12) { it.toByte() }
        val ct = ByteArray(32) { (it + 100).toByte() }
        val blob = Policy.packSealed(iv, ct)
        assertEquals(1 + 12 + 32, blob.size)
        val (iv2, ct2) = Policy.unpackSealed(blob)!!
        assertArrayEquals(iv, iv2)
        assertArrayEquals(ct, ct2)
        assertNull(Policy.unpackSealed(blob.copyOf(28)))
        assertNull(Policy.unpackSealed(byteArrayOf(2) + blob.copyOfRange(1, blob.size)))
        assertNull(Policy.unpackSealed(ByteArray(Policy.MAX_SEALED_INPUT + 30) { 1 }))
    }

    @Test fun mimeTypes() {
        assertEquals("application/javascript", Policy.mime("p2p/app.js"))
        assertEquals("text/html", Policy.mime("mobile.html"))
        assertEquals("text/plain", Policy.mime("licenses/react.txt"))
        assertEquals("application/octet-stream", Policy.mime("x.bin"))
        assertEquals("text/css", Policy.mime("assets/css/app.css"))
    }

    @Test fun sessionFlag() {
        assertEquals(true, Policy.session("on"))
        assertEquals(false, Policy.session("off"))
        assertNull(Policy.session(""))
        assertNull(Policy.session("ON"))
        assertFalse("encerrar a sessão funciona bloqueado", Policy.needsUnlocked("session"))
        assertTrue(Policy.WAKE_LIMIT_MS in 1L..(6 * 60 * 60 * 1000L))
    }

    private val apk = "https://github.com/luangcarlos/Zypay-Android/releases/download/teste-0123456789ab/Zypay.apk"

    @Test fun readsUpdateLabel() {
        assertEquals(1061, Policy.updateVersion("Zypay 1.0.1061"))
        assertNull(Policy.updateVersion("Zypay 1.0.x"))
        assertNull(Policy.updateVersion("Zypay 2.0.10"))
        assertNull(Policy.updateVersion(null))
        assertNull(Policy.updateVersion("Zypay 1.0.9999999999"))
    }

    @Test fun acceptsOnlyRepositoryApk() {
        assertTrue(Policy.updateUrl(apk))
        assertTrue(Policy.updateUrl("https://github.com/luangcarlos/Zypay-Android/releases/download/v1.2.3/Zypay.apk"))
        assertFalse(Policy.updateUrl("https://github.com/outro/Zypay-Android/releases/download/teste-0123456789ab/Zypay.apk"))
        assertFalse(Policy.updateUrl("http://github.com/luangcarlos/Zypay-Android/releases/download/teste-0123456789ab/Zypay.apk"))
        assertFalse(Policy.updateUrl("https://github.com/luangcarlos/Zypay-Android/releases/download/../x/Zypay.apk"))
        assertFalse(Policy.updateUrl(apk.replace("Zypay.apk", "Outro.apk")))
        assertFalse(Policy.updateUrl(apk + "?x=1"))
    }

    @Test fun readsGithubDigest() {
        val hex = "aad1b950b9c1098dd240516e9d05148d20571ebb339e358cb8aaba3b99558305"
        assertEquals(hex, Policy.updateDigest("sha256:$hex"))
        assertEquals(hex, Policy.updateDigest("SHA256:" + hex.uppercase()))
        assertNull(Policy.updateDigest(hex))
        assertNull(Policy.updateDigest("sha1:$hex"))
        assertNull(Policy.updateDigest("sha256:" + hex.drop(1)))
        assertNull(Policy.updateDigest(null))
        val r = Policy.Release(false, "Zypay.apk", "Zypay 1.0.1078", apk, "sha256:$hex")
        assertEquals(Policy.Update(1078, apk, hex), Policy.pickUpdate(listOf(r), 1077))
    }

    @Test fun downloadsOnlyFromGithub() {
        assertTrue(Policy.updateHost(apk))
        assertTrue(Policy.updateHost("https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sp=r&sig=x"))
        assertTrue(Policy.updateHost("https://objects.githubusercontent.com/github-production-release-asset-2e65be/1/2"))
        assertFalse(Policy.updateHost("http://objects.githubusercontent.com/x"))
        assertFalse(Policy.updateHost("https://evil.example/Zypay.apk"))
        assertFalse(Policy.updateHost("https://github.com.evil.example/x"))
        assertFalse(Policy.updateHost("https://user@github.com/x"))
        assertFalse(Policy.updateHost("https://github.com:8443/x"))
        assertFalse(Policy.updateHost("not a url"))
        assertFalse(Policy.updateHost(null))
    }

    @Test fun installsAloneOnlyWhenSafe() {
        assertTrue(Policy.autoInstall(background = true, session = false, silent = true))
        assertFalse("com a tela aberta", Policy.autoInstall(background = false, session = false, silent = true))
        assertFalse("com a carteira aberta (mediação PIX)", Policy.autoInstall(background = true, session = true, silent = true))
        assertFalse("precisa confirmação", Policy.autoInstall(background = true, session = false, silent = false))
    }

    @Test fun picksNewestPublishedApk() {
        val older = Policy.Release(false, "Zypay.apk", "Zypay 1.0.1059", apk)
        val newer = Policy.Release(false, "Zypay.apk", "Zypay 1.0.1061", apk.replace("0123456789ab", "ba9876543210"))
        val draft = Policy.Release(true, "Zypay.apk", "Zypay 1.0.1099", apk)
        val foreign = Policy.Release(false, "Zypay.apk", "Zypay 1.0.1099", "https://evil.example/Zypay.apk")
        val unlabeled = Policy.Release(false, "Zypay.apk", null, apk)
        val list = listOf(older, newer, draft, foreign, unlabeled)
        assertEquals(Policy.Update(1061, newer.url!!), Policy.pickUpdate(list, 1059))
        assertEquals(Policy.Update(1061, newer.url!!), Policy.pickUpdate(list, 55))
        assertNull(Policy.pickUpdate(list, 1061))
        assertNull(Policy.pickUpdate(listOf(unlabeled, draft), 55))
    }

    @Test fun checksUpdatesPeriodically() {
        assertTrue(Policy.updateDue(0, 1000))
        assertFalse(Policy.updateDue(1000, 1000 + Policy.UPDATE_EVERY_MS - 1))
        assertTrue(Policy.updateDue(1000, 1000 + Policy.UPDATE_EVERY_MS))
        assertTrue(Policy.updateDue(5000, 1000))
    }
}
