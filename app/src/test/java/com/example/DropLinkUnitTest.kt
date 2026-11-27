package com.example

import com.example.data.LocalFileHelper
import com.example.network.CodeAuthResult
import com.example.network.LocalNetworkMonitor
import com.example.network.SecuritySessionManager
import com.example.network.WebPortalHtml
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DropLinkUnitTest {

    @Test
    fun securitySession_enforcesSixDigitCode_rateLimiting_andTenMinuteExpiry() {
        var fakeTime = 1_000_000L
        val mgr = SecuritySessionManager(clock = { fakeTime })
        val (sid, code) = mgr.createNewSession()
        assertTrue(sid.isNotEmpty())
        assertEquals(6, code.length)
        assertTrue(code.all { it.isDigit() })
        assertEquals(600L, mgr.remainingExpirySeconds())

        val wrong = if (code == "000000") "111111" else "000000"
        for (attempt in 1..4) {
            val res = mgr.authenticatePeer(wrong, "Peer", "Android", "192.168.1.50")
            assertTrue(res is CodeAuthResult.InvalidCode)
            assertEquals(5 - attempt, (res as CodeAuthResult.InvalidCode).remainingAttempts)
        }

        // 5th wrong attempt triggers 60-second cooldown
        val fifth = mgr.authenticatePeer(wrong, "Peer", "Android", "192.168.1.50")
        assertTrue(fifth is CodeAuthResult.RateLimited)

        // Different IP succeeds with correct 6-digit code
        val ok = mgr.authenticatePeer(code, "iPhone Safari", "iPhone Safari", "192.168.1.51")
        assertTrue(ok is CodeAuthResult.Success)
        val peer = (ok as CodeAuthResult.Success).peer
        assertFalse(peer.approved)

        // Approving peer enables token validation
        mgr.approvePeer(peer.peerId)
        assertTrue(mgr.validateToken(peer.token)?.approved == true)

        // After 10 minutes -> expired and token invalidated
        fakeTime += SecuritySessionManager.CODE_EXPIRY_MS + 1L
        val expiredRes = mgr.authenticatePeer(code, "Mac", "Mac Browser", "192.168.1.52")
        assertTrue(expiredRes is CodeAuthResult.Expired)
        assertNull(mgr.validateToken(peer.token))
    }

    @Test
    fun networkMonitor_strictlyAllowsPrivateLanAddressesOnly() {
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("192.168.1.42"))
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("10.0.0.15"))
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("172.16.5.9"))
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("172.31.255.1"))
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("169.254.12.3"))
        assertTrue(LocalNetworkMonitor.isPrivateLanIpv4("127.0.0.1"))

        assertFalse(LocalNetworkMonitor.isPrivateLanIpv4("8.8.8.8"))
        assertFalse(LocalNetworkMonitor.isPrivateLanIpv4("1.1.1.1"))
        assertFalse(LocalNetworkMonitor.isPrivateLanIpv4("172.32.0.1"))
        assertFalse(LocalNetworkMonitor.isPrivateLanIpv4("192.169.1.1"))
        assertFalse(LocalNetworkMonitor.isPrivateLanIpv4("cloud.example.com"))
    }

    @Test
    fun zxingQrMatrix_encodesValidLocalSessionUrl() {
        val url = "http://192.168.1.25:53318/?code=482910"
        val matrix = QRCodeWriter().encode(url, BarcodeFormat.QR_CODE, 128, 128)
        assertEquals(128, matrix.width)
        assertEquals(128, matrix.height)
    }

    @Test
    fun fileHelper_sanitizesNamesAndFormatsSizes() {
        assertEquals("report_final.pdf", LocalFileHelper.sanitizeFileName("../../dir/report_final.pdf"))
        assertEquals("file_name_.txt", LocalFileHelper.sanitizeFileName("file:name*.txt"))
        assertEquals("512 B", LocalFileHelper.formatBytes(512))
        assertEquals("1.5 KB", LocalFileHelper.formatBytes(1536))
        assertEquals("2.00 MB", LocalFileHelper.formatBytes(2L * 1024L * 1024L))
        assertEquals("1m 5s", LocalFileHelper.formatDuration(65))
    }

    @Test
    fun webPortal_rendersEscapedDeviceNameAndPwaManifest() {
        val html = WebPortalHtml.buildHtml("Pixel <Test>", "send")
        assertTrue(html.contains("Pixel &lt;Test&gt;"))
        assertTrue(html.contains("/api/auth"))
        assertTrue(html.contains("/manifest.webmanifest"))

        val manifest = WebPortalHtml.manifestJson()
        assertTrue(manifest.contains("DropLink"))
        assertTrue(manifest.contains("standalone"))
    }
}
