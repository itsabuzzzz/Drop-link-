package com.example.network

import android.content.Context
import android.net.Uri
import com.example.data.LocalFileHelper
import com.example.model.PendingPeerRequest
import com.example.model.SessionPhase
import com.example.model.TransferFileItem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

class LocalTransferServer(
    private val context: Context,
    private val securityManager: SecuritySessionManager,
    private val onPeerAuthRequested: (PendingPeerRequest) -> Unit,
    private val onTransferStateChanged: (SessionPhase, Long, Long, Long, String) -> Unit,
    private val onBrowserFileReceived: (TransferFileItem, Uri, String) -> Unit
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var serverSocket: ServerSocket? = null
    private var acceptJob: Job? = null

    @Volatile
    var port: Int = 0
        private set

    @Volatile
    private var deviceName: String = "DropLink Android"

    @Volatile
    private var mode: String = "send" // "send" or "receive_web"

    @Volatile
    private var filesToServe: List<TransferFileItem> = emptyList()

    @Volatile
    private var chunkSizeBytes: Int = 256 * 1024

    private val isPaused = AtomicBoolean(false)
    private val isCancelled = AtomicBoolean(false)
    private val totalBytesStreamed = AtomicLong(0L)
    private val transferStartMs = AtomicLong(0L)

    // For Browser -> Android chunked uploads
    private data class IncomingUploadSlot(
        val name: String,
        val expectedSize: Long,
        val mimeType: String,
        val tempFile: File
    )

    private val uploadSlots = ConcurrentHashMap<Int, IncomingUploadSlot>()
    private val uploadBytesReceived = AtomicLong(0L)
    private val uploadTotalExpected = AtomicLong(0L)

    fun start(
        bindIp: String?,
        deviceName: String,
        mode: String,
        files: List<TransferFileItem>,
        chunkSizeKb: Int
    ): Int {
        stop()
        this.deviceName = deviceName
        this.mode = mode
        this.filesToServe = files
        this.chunkSizeBytes = (chunkSizeKb * 1024).coerceIn(65536, 1024 * 1024)
        isPaused.set(false)
        isCancelled.set(false)
        totalBytesStreamed.set(0L)
        transferStartMs.set(0L)
        uploadBytesReceived.set(0L)
        uploadTotalExpected.set(0L)
        uploadSlots.clear()

        val socket = try {
            val addr = bindIp?.let { InetAddress.getByName(it) }
            runCatching { ServerSocket(53318, 32, addr) }.getOrElse {
                ServerSocket(0, 32, addr)
            }
        } catch (e: Exception) {
            ServerSocket(0, 32)
        }
        serverSocket = socket
        port = socket.localPort

        acceptJob = scope.launch {
            while (isActive && !socket.isClosed) {
                try {
                    val client = socket.accept()
                    launch { handleClient(client) }
                } catch (_: Exception) {
                    if (socket.isClosed) break
                }
            }
        }
        return port
    }

    fun updateServedFiles(files: List<TransferFileItem>) {
        filesToServe = files
    }

    fun setPaused(paused: Boolean) {
        isPaused.set(paused)
    }

    fun markCancelled() {
        isCancelled.set(true)
    }

    fun stop() {
        isCancelled.set(true)
        runCatching { serverSocket?.close() }
        serverSocket = null
        acceptJob?.cancel()
        acceptJob = null
        port = 0
        uploadSlots.values.forEach { runCatching { it.tempFile.delete() } }
        uploadSlots.clear()
    }

    private suspend fun handleClient(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 30_000
            val input = BufferedInputStream(sock.getInputStream(), 65536)
            val output = BufferedOutputStream(sock.getOutputStream(), 65536)
            val remoteIp = sock.inetAddress?.hostAddress ?: "unknown"

            val requestLine = readLine(input) ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val method = parts[0].uppercase()
            val fullPath = parts[1]
            val path = fullPath.substringBefore("?")

            val headers = mutableMapOf<String, String>()
            while (true) {
                val line = readLine(input) ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    headers[line.substring(0, colon).trim().lowercase()] =
                        line.substring(colon + 1).trim()
                }
            }

            if (method == "OPTIONS") {
                sendResponse(output, 204, "text/plain", ByteArray(0))
                return
            }

            val contentLength = headers["content-length"]?.toLongOrNull() ?: 0L
            val authToken = headers["authorization"]?.removePrefix("Bearer ")?.trim()

            when {
                method == "GET" && path == "/" -> {
                    val html = WebPortalHtml.buildHtml(deviceName, mode)
                    sendResponse(output, 200, "text/html; charset=utf-8", html.toByteArray(Charsets.UTF_8))
                }

                method == "GET" && path == "/manifest.webmanifest" -> {
                    sendResponse(
                        output,
                        200,
                        "application/manifest+json",
                        WebPortalHtml.manifestJson().toByteArray(Charsets.UTF_8)
                    )
                }

                method == "GET" && path == "/api/info" -> {
                    val json = JSONObject().apply {
                        put("deviceName", deviceName)
                        put("platform", "Android")
                        put("mode", mode)
                        put("active", securityManager.isActive && !securityManager.isExpired())
                        put("remainingSec", securityManager.remainingExpirySeconds())
                    }
                    sendJson(output, 200, json)
                }

                method == "POST" && path == "/api/auth" -> {
                    val bodyBytes = readFixedBody(input, contentLength.coerceAtMost(16_384L))
                    val json = runCatching { JSONObject(String(bodyBytes, Charsets.UTF_8)) }.getOrNull()
                    val code = json?.optString("code", "") ?: ""
                    val peerName = json?.optString("peerName", "Local Device") ?: "Local Device"
                    val peerPlatform = json?.optString("peerPlatform", "Unknown") ?: "Unknown"

                    when (val res = securityManager.authenticatePeer(code, peerName, peerPlatform, remoteIp)) {
                        is CodeAuthResult.Success -> {
                            onPeerAuthRequested(
                                PendingPeerRequest(
                                    peerId = res.peer.peerId,
                                    peerName = res.peer.peerName,
                                    peerPlatform = res.peer.peerPlatform,
                                    remoteIp = remoteIp
                                )
                            )
                            sendJson(output, 200, JSONObject().apply {
                                put("token", res.peer.token)
                                put("peerId", res.peer.peerId)
                            })
                        }
                        is CodeAuthResult.InvalidCode -> {
                            sendJson(output, 401, JSONObject().apply {
                                put("error", "Invalid 6-digit code. ${res.remainingAttempts} attempt(s) left before cooldown.")
                            })
                        }
                        is CodeAuthResult.RateLimited -> {
                            sendJson(output, 429, JSONObject().apply {
                                put("error", "Too many wrong codes. Try again in ${res.retryAfterSeconds}s.")
                            })
                        }
                        CodeAuthResult.Expired -> {
                            sendJson(output, 410, JSONObject().apply {
                                put("error", "Transfer code expired after 10 minutes.")
                            })
                        }
                        CodeAuthResult.NoActiveSession -> {
                            sendJson(output, 404, JSONObject().apply {
                                put("error", "No active transfer session on this device.")
                            })
                        }
                    }
                }

                method == "GET" && path == "/api/session" -> {
                    val peer = securityManager.validateToken(authToken)
                    if (peer == null) {
                        sendJson(output, 401, JSONObject().put("error", "Unauthorized or expired session"))
                        return
                    }
                    val statusStr = when {
                        isCancelled.get() -> "cancelled"
                        peer.rejected -> "rejected"
                        isPaused.get() -> "paused"
                        peer.approved -> "approved"
                        else -> "pending"
                    }
                    val filesJson = JSONArray()
                    if (peer.approved && !peer.rejected && !isCancelled.get()) {
                        filesToServe.forEachIndexed { idx, f ->
                            filesJson.put(JSONObject().apply {
                                put("index", idx)
                                put("name", f.name)
                                put("sizeBytes", f.sizeBytes)
                                put("mimeType", f.mimeType)
                                put("extension", f.extension)
                                put("sha256", f.sha256)
                            })
                        }
                    }
                    sendJson(output, 200, JSONObject().apply {
                        put("status", statusStr)
                        put("approved", peer.approved)
                        put("deviceName", deviceName)
                        put("mode", mode)
                        put("files", filesJson)
                    })
                }

                method == "POST" && path == "/api/receiver-action" -> {
                    val peer = securityManager.validateToken(authToken)
                    if (peer == null || !peer.approved) {
                        sendJson(output, 401, JSONObject().put("error", "Unauthorized"))
                        return
                    }
                    val body = String(readFixedBody(input, contentLength.coerceAtMost(4096L)), Charsets.UTF_8)
                    val action = runCatching { JSONObject(body).optString("action") }.getOrDefault("")
                    val totalSize = filesToServe.sumOf { it.sizeBytes }
                    when (action) {
                        "accept" -> {
                            transferStartMs.compareAndSet(0L, System.currentTimeMillis())
                            onTransferStateChanged(SessionPhase.TRANSFERRING, totalBytesStreamed.get(), totalSize, 0L, "Receiver accepted transfer")
                        }
                        "reject" -> {
                            isCancelled.set(true)
                            onTransferStateChanged(SessionPhase.CANCELLED, 0L, totalSize, 0L, "Receiver rejected transfer")
                        }
                        "pause" -> {
                            isPaused.set(true)
                            onTransferStateChanged(SessionPhase.PAUSED, totalBytesStreamed.get(), totalSize, 0L, "Transfer paused by receiver")
                        }
                        "resume" -> {
                            isPaused.set(false)
                            onTransferStateChanged(SessionPhase.TRANSFERRING, totalBytesStreamed.get(), totalSize, 0L, "Transfer resumed")
                        }
                        "complete" -> {
                            onTransferStateChanged(SessionPhase.COMPLETED, totalSize, totalSize, 0L, "Transfer completed & verified")
                        }
                        "cancel" -> {
                            isCancelled.set(true)
                            onTransferStateChanged(SessionPhase.CANCELLED, totalBytesStreamed.get(), totalSize, 0L, "Cancelled by receiver")
                        }
                    }
                    sendJson(output, 200, JSONObject().put("ok", true))
                }

                method == "GET" && path.startsWith("/api/file/") -> {
                    val peer = securityManager.validateToken(authToken)
                    if (peer == null || !peer.approved || peer.rejected) {
                        sendJson(output, 403, JSONObject().put("error", "Transfer not approved"))
                        return
                    }
                    if (isCancelled.get()) {
                        sendJson(output, 410, JSONObject().put("error", "Transfer cancelled"))
                        return
                    }
                    if (isPaused.get()) {
                        sendJson(output, 423, JSONObject().put("error", "Transfer paused"))
                        return
                    }
                    val index = path.removePrefix("/api/file/").toIntOrNull()
                    val item = index?.let { filesToServe.getOrNull(it) }
                    if (item == null) {
                        sendJson(output, 404, JSONObject().put("error", "File not found"))
                        return
                    }
                    streamFileToClient(output, item, headers["range"])
                }

                method == "POST" && path == "/api/upload/init" -> {
                    val peer = securityManager.validateToken(authToken)
                    if (peer == null || !peer.approved || mode != "receive_web") {
                        sendJson(output, 403, JSONObject().put("error", "Upload not authorized"))
                        return
                    }
                    val body = String(readFixedBody(input, contentLength.coerceAtMost(65_536L)), Charsets.UTF_8)
                    val arr = runCatching { JSONObject(body).getJSONArray("files") }.getOrNull()
                    if (arr == null || arr.length() == 0) {
                        sendJson(output, 400, JSONObject().put("error", "No files specified"))
                        return
                    }
                    var totalExpected = 0L
                    uploadSlots.clear()
                    uploadBytesReceived.set(0L)
                    val tempDir = LocalFileHelper.getTempPartDir(context)
                    for (i in 0 until arr.length()) {
                        val obj = arr.getJSONObject(i)
                        val name = LocalFileHelper.sanitizeFileName(obj.optString("name", "upload_$i"))
                        val size = obj.optLong("sizeBytes", 0L).coerceAtLeast(0L)
                        val mime = obj.optString("mimeType", "application/octet-stream")
                        totalExpected += size
                        val tmp = File(tempDir, "web_up_${securityManager.sessionId.take(6)}_$i.part")
                        if (tmp.exists()) tmp.delete()
                        tmp.createNewFile()
                        uploadSlots[i] = IncomingUploadSlot(name, size, mime, tmp)
                    }
                    val avail = LocalFileHelper.getAvailableStorageBytes(context)
                    if (totalExpected > avail) {
                        sendJson(output, 507, JSONObject().put("error", "Insufficient storage on Android device"))
                        return
                    }
                    uploadTotalExpected.set(totalExpected)
                    transferStartMs.compareAndSet(0L, System.currentTimeMillis())
                    onTransferStateChanged(SessionPhase.TRANSFERRING, 0L, totalExpected, 0L, "Receiving from ${peer.peerName}")
                    sendJson(output, 200, JSONObject().put("ok", true))
                }

                method == "PUT" && path.startsWith("/api/upload/chunk/") -> {
                    val peer = securityManager.validateToken(authToken)
                    if (peer == null || !peer.approved || mode != "receive_web") {
                        sendJson(output, 403, JSONObject().put("error", "Forbidden"))
                        return
                    }
                    val idx = path.removePrefix("/api/upload/chunk/").toIntOrNull()
                    val slot = idx?.let { uploadSlots[it] }
                    if (slot == null) {
                        sendJson(output, 404, JSONObject().put("error", "Unknown upload slot"))
                        return
                    }
                    val offset = headers["x-chunk-offset"]?.toLongOrNull() ?: 0L
                    RandomAccessFile(slot.tempFile, "rw").use { raf ->
                        raf.seek(offset)
                        val buf = ByteArray(65536)
                        var remaining = contentLength
                        while (remaining > 0 && !isCancelled.get()) {
                            val toRead = minOf(buf.size.toLong(), remaining).toInt()
                            val read = input.read(buf, 0, toRead)
                            if (read <= 0) break
                            raf.write(buf, 0, read)
                            remaining -= read
                            val done = uploadBytesReceived.addAndGet(read.toLong())
                            val elapsedSec = ((System.currentTimeMillis() - transferStartMs.get()).coerceAtLeast(200L)) / 1000.0
                            val speed = (done / elapsedSec).toLong()
                            onTransferStateChanged(SessionPhase.TRANSFERRING, done, uploadTotalExpected.get(), speed, "Receiving ${slot.name}")
                        }
                    }
                    sendJson(output, 200, JSONObject().put("ok", true))
                }

                method == "POST" && path.startsWith("/api/upload/finish/") -> {
                    val peer = securityManager.validateToken(authToken)
                    if (peer == null || !peer.approved || mode != "receive_web") {
                        sendJson(output, 403, JSONObject().put("error", "Forbidden"))
                        return
                    }
                    val idx = path.removePrefix("/api/upload/finish/").toIntOrNull()
                    val slot = idx?.let { uploadSlots[it] }
                    if (slot == null) {
                        sendJson(output, 404, JSONObject().put("error", "Unknown slot"))
                        return
                    }
                    val actualSize = slot.tempFile.length()
                    if (slot.expectedSize > 0 && actualSize != slot.expectedSize) {
                        sendJson(output, 422, JSONObject().put("error", "Incomplete file detected"))
                        return
                    }
                    val sha = LocalFileHelper.computeFileSha256(slot.tempFile)
                    val savedUri = LocalFileHelper.saveVerifiedFileToDownloads(
                        context,
                        slot.tempFile,
                        slot.name,
                        slot.mimeType
                    )
                    val item = TransferFileItem(
                        id = "web_$idx",
                        uriString = savedUri.toString(),
                        name = slot.name,
                        sizeBytes = actualSize,
                        mimeType = slot.mimeType,
                        extension = slot.name.substringAfterLast('.', ""),
                        sha256 = sha,
                        bytesTransferred = actualSize,
                        verified = true
                    )
                    onBrowserFileReceived(item, savedUri, peer.peerName)
                    if (idx == uploadSlots.size - 1) {
                        onTransferStateChanged(
                            SessionPhase.COMPLETED,
                            uploadTotalExpected.get(),
                            uploadTotalExpected.get(),
                            0L,
                            "All browser files verified & saved"
                        )
                    }
                    sendJson(output, 200, JSONObject().apply {
                        put("ok", true)
                        put("sha256", sha)
                    })
                }

                else -> {
                    sendJson(output, 404, JSONObject().put("error", "Not found"))
                }
            }
        }
    }

    private fun streamFileToClient(
        output: OutputStream,
        item: TransferFileItem,
        rangeHeader: String?
    ) {
        val uri = Uri.parse(item.uriString)
        val totalFileSize = item.sizeBytes
        val totalSessionBytes = filesToServe.sumOf { it.sizeBytes }
        var startByte = 0L
        var endByte = (totalFileSize - 1L).coerceAtLeast(0L)
        var isPartial = false

        if (!rangeHeader.isNullOrBlank() && rangeHeader.startsWith("bytes=")) {
            val rangeSpec = rangeHeader.removePrefix("bytes=").trim()
            val dash = rangeSpec.indexOf('-')
            if (dash >= 0) {
                val startStr = rangeSpec.substring(0, dash).trim()
                val endStr = rangeSpec.substring(dash + 1).trim()
                startByte = startStr.toLongOrNull() ?: 0L
                if (endStr.isNotEmpty()) {
                    endByte = (endStr.toLongOrNull() ?: endByte).coerceAtMost(endByte)
                }
                isPartial = startByte > 0L || endByte < totalFileSize - 1L
            }
        }

        val contentLength = if (totalFileSize == 0L) 0L else (endByte - startByte + 1L).coerceAtLeast(0L)
        transferStartMs.compareAndSet(0L, System.currentTimeMillis())

        val statusLine = if (isPartial) "HTTP/1.1 206 Partial Content" else "HTTP/1.1 200 OK"
        val headerText = buildString {
            append("$statusLine\r\n")
            append("Content-Type: ${item.mimeType.ifBlank { "application/octet-stream" }}\r\n")
            append("Content-Length: $contentLength\r\n")
            append("Accept-Ranges: bytes\r\n")
            if (isPartial) {
                append("Content-Range: bytes $startByte-$endByte/$totalFileSize\r\n")
            }
            append("Content-Disposition: attachment; filename=\"${item.name.replace("\"", "_")}\"\r\n")
            if (item.sha256.isNotEmpty()) {
                append("X-File-SHA256: ${item.sha256}\r\n")
            }
            append("Connection: close\r\n\r\n")
        }
        output.write(headerText.toByteArray(Charsets.UTF_8))

        if (contentLength > 0L) {
            context.contentResolver.openInputStream(uri)?.use { rawIn ->
                var skipped = 0L
                val skipBuf = ByteArray(16384)
                while (skipped < startByte) {
                    val toSkip = minOf(skipBuf.size.toLong(), startByte - skipped).toInt()
                    val r = rawIn.read(skipBuf, 0, toSkip)
                    if (r <= 0) break
                    skipped += r
                }

                val buf = ByteArray(chunkSizeBytes.coerceIn(65536, 512 * 1024))
                var remaining = contentLength
                var lastReportMs = 0L
                while (remaining > 0L && !isCancelled.get() && !isPaused.get()) {
                    val toRead = minOf(buf.size.toLong(), remaining).toInt()
                    val read = rawIn.read(buf, 0, toRead)
                    if (read <= 0) break
                    output.write(buf, 0, read)
                    remaining -= read
                    val totalSent = totalBytesStreamed.addAndGet(read.toLong())
                    val now = System.currentTimeMillis()
                    if (now - lastReportMs >= 200L || remaining == 0L) {
                        lastReportMs = now
                        val elapsedSec = ((now - transferStartMs.get()).coerceAtLeast(200L)) / 1000.0
                        val speed = (totalSent / elapsedSec).toLong()
                        onTransferStateChanged(
                            SessionPhase.TRANSFERRING,
                            totalSent.coerceAtMost(totalSessionBytes),
                            totalSessionBytes,
                            speed,
                            "Sending ${item.name}"
                        )
                    }
                }
            }
        }
        output.flush()
    }

    private fun sendJson(output: OutputStream, code: Int, json: JSONObject) {
        sendResponse(output, code, "application/json; charset=utf-8", json.toString().toByteArray(Charsets.UTF_8))
    }

    private fun sendResponse(output: OutputStream, code: Int, contentType: String, body: ByteArray) {
        val reason = when (code) {
            200 -> "OK"
            204 -> "No Content"
            400 -> "Bad Request"
            401 -> "Unauthorized"
            403 -> "Forbidden"
            404 -> "Not Found"
            410 -> "Gone"
            422 -> "Unprocessable Entity"
            423 -> "Locked"
            429 -> "Too Many Requests"
            507 -> "Insufficient Storage"
            else -> "Error"
        }
        val header = buildString {
            append("HTTP/1.1 $code $reason\r\n")
            append("Content-Type: $contentType\r\n")
            append("Content-Length: ${body.size}\r\n")
            append("Cache-Control: no-store\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(header.toByteArray(Charsets.UTF_8))
        if (body.isNotEmpty()) output.write(body)
        output.flush()
    }

    private fun readLine(input: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b == -1) return if (sb.isEmpty()) null else sb.toString()
            if (b == '\n'.code) {
                if (sb.isNotEmpty() && sb[sb.length - 1] == '\r') {
                    sb.deleteCharAt(sb.length - 1)
                }
                return sb.toString()
            }
            sb.append(b.toChar())
            if (sb.length > 8192) return sb.toString()
        }
    }

    private fun readFixedBody(input: InputStream, length: Long): ByteArray {
        if (length <= 0L) return ByteArray(0)
        val target = length.toInt()
        val data = ByteArray(target)
        var offset = 0
        while (offset < target) {
            val read = input.read(data, offset, target - offset)
            if (read <= 0) break
            offset += read
        }
        return if (offset == target) data else data.copyOf(offset)
    }
}
