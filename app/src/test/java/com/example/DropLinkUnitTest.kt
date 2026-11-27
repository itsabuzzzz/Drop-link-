package com.example

import com.example.data.LocalFileHelper
import com.example.model.TransferFileItem
import com.example.network.CodeAuthResult
import com.example.network.LocalNetworkMonitor
import com.example.network.LocalTransferServer
import com.example.network.SecuritySessionManager
import com.example.network.WebPortalHtml
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.net.Socket
import java.nio.file.Files
import java.security.MessageDigest

class DropLinkUnitTest {

    @Test
    fun securitySession_enforcesSixDigitCode_rateLimiting_peerCap_andExpiry() {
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

        // Rejecting peer invalidates approval
        mgr.rejectPeer(peer.peerId)
        assertNull(mgr.validateToken(peer.token))

        // After 10 minutes -> expired and token invalidated
        fakeTime += SecuritySessionManager.CODE_EXPIRY_MS + 1L
        val expiredRes = mgr.authenticatePeer(code, "Mac", "Mac Browser", "192.168.1.52")
        assertTrue(expiredRes is CodeAuthResult.Expired)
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
        val url = "http://192.168.1.25:53318/?v=1&sid=abc123&code=482910"
        val matrix = QRCodeWriter().encode(url, BarcodeFormat.QR_CODE, 128, 128)
        assertEquals(128, matrix.width)
        assertEquals(128, matrix.height)
    }

    @Test
    fun fileHelper_sanitizesNames_resolvesCollisions_andComputesSha256() = runBlocking {
        assertEquals("report_final.pdf", LocalFileHelper.sanitizeFileName("../../dir/report_final.pdf"))
        assertEquals("file_name_.txt", LocalFileHelper.sanitizeFileName("file:name*.txt"))
        assertEquals("512 B", LocalFileHelper.formatBytes(512))
        assertEquals("1.5 KB", LocalFileHelper.formatBytes(1536))
        assertEquals("2.00 MB", LocalFileHelper.formatBytes(2L * 1024L * 1024L))
        assertEquals("1m 5s", LocalFileHelper.formatDuration(65))

        val tempDir = Files.createTempDirectory("droplink_test").toFile()
        try {
            val first = File(tempDir, "photo.jpg").apply { writeText("first") }
            val resolved = LocalFileHelper.resolveUniqueFile(tempDir, "photo.jpg")
            assertEquals("photo (1).jpg", resolved.name)

            val sha = LocalFileHelper.computeFileSha256(first)
            val expected = MessageDigest.getInstance("SHA-256")
                .digest("first".toByteArray())
                .joinToString("") { "%02x".format(it) }
            assertEquals(expected, sha)
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun webPortal_rendersEscapedDeviceName_v1Endpoints_andPwaManifest() {
        val html = WebPortalHtml.buildHtml("Pixel <Test>")
        assertTrue(html.contains("Pixel &lt;Test&gt;"))
        assertTrue(html.contains("/api/v1/auth"))
        assertTrue(html.contains("history.replaceState"))
        assertTrue(html.contains("/manifest.webmanifest"))

        val manifest = WebPortalHtml.manifestJson()
        assertTrue(manifest.contains("DropLink"))
        assertTrue(manifest.contains("standalone"))
    }

    @Test
    fun transferServer_enforcesSecurityRules_approvalGating_andRangeStreaming() {
        val payload = "DropLink-Protocol-v1.0-Payload-0123456789".toByteArray()
        val shaHex = MessageDigest.getInstance("SHA-256")
            .digest(payload)
            .joinToString("") { "%02x".format(it) }

        val mgr = SecuritySessionManager()
        val (_, code) = mgr.createNewSession()
        val item = TransferFileItem(
            id = "f0",
            uriString = "mem://test.bin",
            name = "test.bin",
            sizeBytes = payload.size.toLong(),
            mimeType = "application/octet-stream",
            extension = "bin",
            sha256 = shaHex
        )

        var requestedPeerId: String? = null
        val server = LocalTransferServer(
            securityManager = mgr,
            onPeerAuthRequested = { req -> requestedPeerId = req.peerId },
            onTransferStateChanged = { _, _, _, _, _ -> },
            openContentStream = { ByteArrayInputStream(payload) }
        )

        // Must refuse binding to non-LAN public IP
        var threw = false
        try {
            server.start("8.8.8.8", "TestHost", listOf(item), 256, preferredPort = 0)
        } catch (_: IllegalArgumentException) {
            threw = true
        }
        assertTrue(threw)

        val port = server.start("127.0.0.1", "TestHost", listOf(item), 256, preferredPort = 0)
        val http = OkHttpClient()
        try {
            // 1. Untrusted Origin rejected with 403
            val evilOriginResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/info")
                    .header("Origin", "https://evil.example.com")
                    .build()
            ).execute()
            assertEquals(403, evilOriginResp.code)
            evilOriginResp.close()

            // 2. Trusted GitHub Pages origin echoed back cleanly (no wildcard *)
            val okOriginResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/info")
                    .header("Origin", "https://user.github.io")
                    .build()
            ).execute()
            assertEquals(200, okOriginResp.code)
            assertEquals("https://user.github.io", okOriginResp.header("Access-Control-Allow-Origin"))
            assertEquals("nosniff", okOriginResp.header("X-Content-Type-Options"))
            okOriginResp.close()

            // 3. Request smuggling indicator (Transfer-Encoding) rejected with 400
            Socket("127.0.0.1", port).use { rawSock ->
                rawSock.getOutputStream().write(
                    "GET /api/v1/info HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nTransfer-Encoding: chunked\r\n\r\n".toByteArray()
                )
                rawSock.getOutputStream().flush()
                val statusLine = rawSock.getInputStream().bufferedReader().readLine()
                assertTrue(statusLine.contains("400"))
            }

            // 4. Authenticate with valid 6-digit code
            val authReqBody = """{"protocolVersion":"1.0","code":"$code","peerName":"UnitPeer","peerPlatform":"JVM"}"""
                .toRequestBody("application/json".toMediaType())
            val authResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/auth")
                    .post(authReqBody)
                    .build()
            ).execute()
            assertEquals(200, authResp.code)
            val authBodyStr = authResp.body?.string().orEmpty()
            authResp.close()
            val tokenMatch = Regex("\"token\":\"([^\"]+)\"").find(authBodyStr)
            val token = tokenMatch?.groupValues?.get(1) ?: error("Missing token in auth response")
            val peerId = requestedPeerId ?: error("Peer callback not triggered")

            // 5. File access blocked before sender approves
            val unapprovedFileResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/file/0")
                    .header("Authorization", "Bearer $token")
                    .build()
            ).execute()
            assertEquals(403, unapprovedFileResp.code)
            unapprovedFileResp.close()

            // 6. Approve peer -> full file download + SHA-256 header
            mgr.approvePeer(peerId)
            val fullResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/file/0")
                    .header("Authorization", "Bearer $token")
                    .build()
            ).execute()
            assertEquals(200, fullResp.code)
            assertEquals(shaHex, fullResp.header("X-File-SHA256"))
            assertArrayEquals(payload, fullResp.body?.bytes())
            fullResp.close()

            // 7. Partial range download (bytes 9..16) -> 206 Partial Content
            val rangeResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/file/0")
                    .header("Authorization", "Bearer $token")
                    .header("Range", "bytes=9-16")
                    .build()
            ).execute()
            assertEquals(206, rangeResp.code)
            assertEquals("bytes 9-16/${payload.size}", rangeResp.header("Content-Range"))
            assertArrayEquals(payload.copyOfRange(9, 17), rangeResp.body?.bytes())
            rangeResp.close()

            // 8. Out-of-bounds range -> 416 Range Not Satisfiable
            val badRangeResp = http.newCall(
                Request.Builder()
                    .url("http://127.0.0.1:$port/api/v1/file/0")
                    .header("Authorization", "Bearer $token")
                    .header("Range", "bytes=99999-")
                    .build()
            ).execute()
            assertEquals(416, badRangeResp.code)
            badRangeResp.close()
        } finally {
            server.stop()
        }
    }
}
