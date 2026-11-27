package com.example.network

import android.content.Context
import android.net.Uri
import com.example.model.PendingPeerRequest
import com.example.model.SessionPhase
import com.example.model.TransferFileItem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

class LocalTransferServer(
    private val securityManager: SecuritySessionManager,
    private val onPeerAuthRequested: (PendingPeerRequest) -> Unit,
    private val onTransferStateChanged: (SessionPhase, Long, Long, Long, String) -> Unit,
    private val openContentStream: (String) -> InputStream?
) {
    constructor(
        context: Context,
        securityManager: SecuritySessionManager,
        onPeerAuthRequested: (PendingPeerRequest) -> Unit,
        onTransferStateChanged: (SessionPhase, Long, Long, Long, String) -> Unit
    ) : this(
        securityManager = securityManager,
        onPeerAuthRequested = onPeerAuthRequested,
        onTransferStateChanged = onTransferStateChanged,
        openContentStream = { uriStr -> context.contentResolver.openInputStream(Uri.parse(uriStr)) }
    )

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var serverSocket: ServerSocket? = null
    private var acceptJob: Job? = null

    @Volatile
    var port: Int = 0
        private set

    @Volatile
    private var deviceName: String = "DropLink Android"

    @Volatile
    private var filesToServe: List<TransferFileItem> = emptyList()

    @Volatile
    private var chunkSizeBytes: Int = 256 * 1024

    private val isPaused = AtomicBoolean(false)
    private val isCancelled = AtomicBoolean(false)
    private val totalBytesStreamed = AtomicLong(0L)
    private val transferStartMs = AtomicLong(0L)

    companion object {
        const val PROTOCOL_VERSION = "1.0"
        private const val MAX_JSON_BODY_BYTES = 16_384L
        private const val MAX_HEADERS = 64
        private const val PREFERRED_PORT = 53318
    }

    fun start(
        bindIp: String,
        deviceName: String,
        files: List<TransferFileItem>,
        chunkSizeKb: Int,
        preferredPort: Int = PREFERRED_PORT
    ): Int {
        require(LocalNetworkMonitor.isPrivateLanIpv4(bindIp)) {
            "Refusing to bind local transfer server to non-LAN address: $bindIp"
        }
        stop()
        this.deviceName = deviceName
        this.filesToServe = files
        this.chunkSizeBytes = (chunkSizeKb * 1024).coerceIn(65536, 1024 * 1024)
        isPaused.set(false)
        isCancelled.set(false)
        totalBytesStreamed.set(0L)
        transferStartMs.set(0L)

        val addr = InetAddress.getByName(bindIp)
        val socket = if (preferredPort > 0) {
            runCatching { ServerSocket(preferredPort, 32, addr) }.getOrElse {
                ServerSocket(0, 32, addr)
            }
        } else {
            ServerSocket(0, 32, addr)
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
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 30_000
            val input = BufferedInputStream(sock.getInputStream(), 65536)
            val output = BufferedOutputStream(sock.getOutputStream(), 65536)
            val remoteIp = sock.inetAddress?.hostAddress ?: "unknown"

            if (!LocalNetworkMonitor.isPrivateLanIpv4(remoteIp)) {
                sendJson(output, 403, jsonError("Local LAN peers only"), null)
                return
            }

            val requestLine = readLine(input) ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val method = parts[0].uppercase()
            val fullPath = parts[1]
            val path = fullPath.substringBefore("?")

            val headers = mutableMapOf<String, String>()
            var headerCount = 0
            while (true) {
                val line = readLine(input) ?: break
                if (line.isEmpty()) break
                if (++headerCount > MAX_HEADERS) {
                    sendJson(output, 400, jsonError("Too many headers"), null)
                    return
                }
                val colon = line.indexOf(':')
                if (colon > 0) {
                    headers[line.substring(0, colon).trim().lowercase()] =
                        line.substring(colon + 1).trim()
                }
            }

            // Reject HTTP request smuggling indicators
            if (headers.containsKey("transfer-encoding")) {
                sendJson(output, 400, jsonError("Chunked request encoding not supported"), null)
                return
            }

            // Validate Host header against private LAN IPv4
            val hostHeader = headers["host"]?.substringBefore(":")?.trim()
            if (!hostHeader.isNullOrEmpty() && !LocalNetworkMonitor.isPrivateLanIpv4(hostHeader)) {
                sendJson(output, 403, jsonError("Invalid Host header"), null)
                return
            }

            // Validate Origin header (never use wildcard * CORS)
            val originHeader = headers["origin"]?.trim()
            val allowedOrigin = resolveAllowedOrigin(originHeader)
            if (originHeader != null && allowedOrigin == null) {
                sendJson(output, 403, jsonError("Origin not allowed"), null)
                return
            }

            if (method == "OPTIONS") {
                sendResponse(output, 204, "text/plain", ByteArray(0), allowedOrigin)
                return
            }

            val contentLengthRaw = headers["content-length"]
            val contentLength = if (contentLengthRaw != null) {
                val parsed = contentLengthRaw.toLongOrNull()
                if (parsed == null || parsed < 0L) {
                    sendJson(output, 400, jsonError("Invalid Content-Length"), allowedOrigin)
                    return
                }
                if (parsed > MAX_JSON_BODY_BYTES) {
                    sendJson(output, 413, jsonError("Payload too large"), allowedOrigin)
                    return
                }
                parsed
            } else 0L

            val authToken = headers["authorization"]?.removePrefix("Bearer ")?.trim()

            when {
                method == "GET" && path == "/" -> {
                    val html = WebPortalHtml.buildHtml(deviceName)
                    sendResponse(output, 200, "text/html; charset=utf-8", html.toByteArray(Charsets.UTF_8), allowedOrigin)
                }

                method == "GET" && path == "/manifest.webmanifest" -> {
                    sendResponse(
                        output,
                        200,
                        "application/manifest+json",
                        WebPortalHtml.manifestJson().toByteArray(Charsets.UTF_8),
                        allowedOrigin
                    )
                }

                method == "GET" && (path == "/api/v1/info" || path == "/api/info") -> {
                    val active = securityManager.isActive && !securityManager.isExpired()
                    val jsonStr = """{"protocolVersion":${jsonQuote(PROTOCOL_VERSION)},"deviceName":${jsonQuote(deviceName)},"platform":"Android","mode":"send","active":$active,"remainingSec":${securityManager.remainingExpirySeconds()}}"""
                    sendJson(output, 200, jsonStr, allowedOrigin)
                }

                method == "POST" && (path == "/api/v1/auth" || path == "/api/auth") -> {
                    val bodyStr = String(readFixedBody(input, contentLength), Charsets.UTF_8)
                    val fields = parseSimpleJsonObject(bodyStr)
                    if (fields == null) {
                        sendJson(output, 400, jsonError("Malformed JSON request"), allowedOrigin)
                        return
                    }
                    val reqVer = fields["protocolVersion"] ?: PROTOCOL_VERSION
                    if (reqVer.isNotBlank() && reqVer != PROTOCOL_VERSION) {
                        sendJson(output, 400, jsonError("Unsupported protocol version: $reqVer"), allowedOrigin)
                        return
                    }
                    val code = fields["code"].orEmpty()
                    val peerName = fields["peerName"] ?: "Local Device"
                    val peerPlatform = fields["peerPlatform"] ?: "Unknown"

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
                            val jsonStr = """{"protocolVersion":${jsonQuote(PROTOCOL_VERSION)},"token":${jsonQuote(res.peer.token)},"peerId":${jsonQuote(res.peer.peerId)},"expiresAtMs":${securityManager.expiresAtMs}}"""
                            sendJson(output, 200, jsonStr, allowedOrigin)
                        }
                        is CodeAuthResult.InvalidCode -> {
                            sendJson(
                                output,
                                401,
                                jsonError("Invalid 6-digit code. ${res.remainingAttempts} attempt(s) left before cooldown."),
                                allowedOrigin
                            )
                        }
                        is CodeAuthResult.RateLimited -> {
                            sendJson(
                                output,
                                429,
                                jsonError("Too many wrong codes. Try again in ${res.retryAfterSeconds}s."),
                                allowedOrigin
                            )
                        }
                        CodeAuthResult.Expired -> {
                            sendJson(output, 410, jsonError("Transfer code expired after 10 minutes."), allowedOrigin)
                        }
                        CodeAuthResult.NoActiveSession -> {
                            sendJson(output, 404, jsonError("No active transfer session on this device."), allowedOrigin)
                        }
                    }
                }

                method == "GET" && (path == "/api/v1/session" || path == "/api/session") -> {
                    val peer = securityManager.validateToken(authToken)
                    if (peer == null) {
                        sendJson(output, 401, jsonError("Unauthorized or expired session"), allowedOrigin)
                        return
                    }
                    val statusStr = when {
                        isCancelled.get() -> "cancelled"
                        peer.rejected -> "rejected"
                        isPaused.get() -> "paused"
                        peer.approved -> "approved"
                        else -> "pending"
                    }
                    val filesJsonArray = if (peer.approved && !peer.rejected && !isCancelled.get()) {
                        filesToServe.mapIndexed { idx, f ->
                            """{"index":$idx,"name":${jsonQuote(f.name)},"sizeBytes":${f.sizeBytes},"mimeType":${jsonQuote(f.mimeType)},"extension":${jsonQuote(f.extension)},"sha256":${jsonQuote(f.sha256)}}"""
                        }.joinToString(",", prefix = "[", postfix = "]")
                    } else {
                        "[]"
                    }
                    val jsonStr = """{"protocolVersion":${jsonQuote(PROTOCOL_VERSION)},"status":${jsonQuote(statusStr)},"approved":${peer.approved},"deviceName":${jsonQuote(deviceName)},"files":$filesJsonArray}"""
                    sendJson(output, 200, jsonStr, allowedOrigin)
                }

                method == "POST" && (path == "/api/v1/receiver-action" || path == "/api/receiver-action") -> {
                    val peer = securityManager.validateToken(authToken)
                    if (peer == null) {
                        sendJson(output, 401, jsonError("Unauthorized"), allowedOrigin)
                        return
                    }
                    val body = String(readFixedBody(input, contentLength), Charsets.UTF_8)
                    val action = parseSimpleJsonObject(body)?.get("action").orEmpty()
                    val totalSize = filesToServe.sumOf { it.sizeBytes }

                    if (action == "reject" || action == "cancel") {
                        isCancelled.set(true)
                        val msg = if (action == "reject") "Receiver rejected transfer" else "Cancelled by receiver"
                        onTransferStateChanged(SessionPhase.CANCELLED, totalBytesStreamed.get(), totalSize, 0L, msg)
                        sendJson(output, 200, """{"ok":true}""", allowedOrigin)
                        return
                    }

                    if (!peer.approved) {
                        sendJson(output, 403, jsonError("Sender approval pending"), allowedOrigin)
                        return
                    }

                    when (action) {
                        "accept" -> {
                            transferStartMs.compareAndSet(0L, System.currentTimeMillis())
                            onTransferStateChanged(SessionPhase.TRANSFERRING, totalBytesStreamed.get(), totalSize, 0L, "Receiver accepted transfer")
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
                        else -> {
                            sendJson(output, 400, jsonError("Unknown receiver action"), allowedOrigin)
                            return
                        }
                    }
                    sendJson(output, 200, """{"ok":true}""", allowedOrigin)
                }

                method == "GET" && (path.startsWith("/api/v1/file/") || path.startsWith("/api/file/")) -> {
                    val peer = securityManager.validateToken(authToken)
                    if (peer == null || !peer.approved || peer.rejected) {
                        sendJson(output, 403, jsonError("Transfer not approved"), allowedOrigin)
                        return
                    }
                    if (isCancelled.get()) {
                        sendJson(output, 410, jsonError("Transfer cancelled"), allowedOrigin)
                        return
                    }
                    if (isPaused.get()) {
                        sendJson(output, 423, jsonError("Transfer paused"), allowedOrigin)
                        return
                    }
                    val idxStr = if (path.startsWith("/api/v1/file/")) {
                        path.removePrefix("/api/v1/file/")
                    } else {
                        path.removePrefix("/api/file/")
                    }
                    val index = idxStr.toIntOrNull()
                    val item = index?.let { filesToServe.getOrNull(it) }
                    if (item == null) {
                        sendJson(output, 404, jsonError("File not found"), allowedOrigin)
                        return
                    }
                    streamFileToClient(output, item, headers["range"], allowedOrigin)
                }

                else -> {
                    sendJson(output, 404, jsonError("Not found"), allowedOrigin)
                }
            }
        }
    }

    private fun resolveAllowedOrigin(origin: String?): String? {
        if (origin.isNullOrBlank()) return null
        val uri = runCatching { java.net.URI(origin.trim()) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        return when {
            scheme == "http" && LocalNetworkMonitor.isPrivateLanIpv4(host) -> origin
            scheme == "https" && (host.endsWith(".github.io") || host == "localhost" || host == "127.0.0.1") -> origin
            else -> null
        }
    }

    private fun streamFileToClient(
        output: OutputStream,
        item: TransferFileItem,
        rangeHeader: String?,
        allowedOrigin: String?
    ) {
        val totalFileSize = item.sizeBytes
        val totalSessionBytes = filesToServe.sumOf { it.sizeBytes }
        var startByte = 0L
        var endByte = (totalFileSize - 1L).coerceAtLeast(0L)
        var isPartial = false

        if (!rangeHeader.isNullOrBlank()) {
            if (!rangeHeader.startsWith("bytes=")) {
                sendRangeNotSatisfiable(output, totalFileSize, allowedOrigin)
                return
            }
            val rangeSpec = rangeHeader.removePrefix("bytes=").trim()
            val dash = rangeSpec.indexOf('-')
            if (dash < 0 || rangeSpec.contains(',')) {
                sendRangeNotSatisfiable(output, totalFileSize, allowedOrigin)
                return
            }
            val startStr = rangeSpec.substring(0, dash).trim()
            val endStr = rangeSpec.substring(dash + 1).trim()
            val parsedStart = startStr.toLongOrNull()
            if (parsedStart == null || parsedStart < 0L || (totalFileSize > 0L && parsedStart >= totalFileSize)) {
                sendRangeNotSatisfiable(output, totalFileSize, allowedOrigin)
                return
            }
            startByte = parsedStart
            if (endStr.isNotEmpty()) {
                val parsedEnd = endStr.toLongOrNull()
                if (parsedEnd == null || parsedEnd < startByte) {
                    sendRangeNotSatisfiable(output, totalFileSize, allowedOrigin)
                    return
                }
                endByte = parsedEnd.coerceAtMost((totalFileSize - 1L).coerceAtLeast(0L))
            }
            isPartial = true
        }

        val contentLength = if (totalFileSize == 0L) 0L else (endByte - startByte + 1L).coerceAtLeast(0L)
        transferStartMs.compareAndSet(0L, System.currentTimeMillis())

        val statusLine = if (isPartial) "HTTP/1.1 206 Partial Content" else "HTTP/1.1 200 OK"
        val headerText = buildString {
            append("$statusLine\r\n")
            append("Content-Type: ${item.mimeType.ifBlank { "application/octet-stream" }}\r\n")
            append("Content-Length: $contentLength\r\n")
            append("Accept-Ranges: bytes\r\n")
            append("X-Content-Type-Options: nosniff\r\n")
            append("Referrer-Policy: no-referrer\r\n")
            if (allowedOrigin != null) {
                append("Access-Control-Allow-Origin: $allowedOrigin\r\n")
                append("Vary: Origin\r\n")
                append("Access-Control-Expose-Headers: Content-Range, Content-Length, X-File-SHA256\r\n")
            }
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
            openContentStream(item.uriString)?.use { rawIn ->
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

    private fun sendRangeNotSatisfiable(output: OutputStream, totalSize: Long, allowedOrigin: String?) {
        val body = jsonError("Requested range not satisfiable").toByteArray(Charsets.UTF_8)
        val header = buildString {
            append("HTTP/1.1 416 Range Not Satisfiable\r\n")
            append("Content-Type: application/json; charset=utf-8\r\n")
            append("Content-Length: ${body.size}\r\n")
            append("Content-Range: bytes */$totalSize\r\n")
            if (allowedOrigin != null) {
                append("Access-Control-Allow-Origin: $allowedOrigin\r\n")
                append("Vary: Origin\r\n")
            }
            append("Connection: close\r\n\r\n")
        }
        output.write(header.toByteArray(Charsets.UTF_8))
        output.write(body)
        output.flush()
    }

    private fun sendJson(output: OutputStream, code: Int, jsonString: String, allowedOrigin: String?) {
        sendResponse(output, code, "application/json; charset=utf-8", jsonString.toByteArray(Charsets.UTF_8), allowedOrigin)
    }

    private fun jsonError(message: String): String = """{"error":${jsonQuote(message)}}"""

    private fun jsonQuote(value: String): String = buildString(value.length + 2) {
        append('"')
        for (ch in value) {
            when (ch) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\b' -> append("\\b")
                '\u000C' -> append("\\f")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> if (ch.code < 0x20) {
                    append(String.format("\\u%04x", ch.code))
                } else {
                    append(ch)
                }
            }
        }
        append('"')
    }

    private fun parseSimpleJsonObject(raw: String): Map<String, String>? {
        val trimmed = raw.trim()
        if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null
        val result = mutableMapOf<String, String>()
        var i = 1
        val len = trimmed.length - 1

        fun skipWs() {
            while (i < len && trimmed[i].isWhitespace()) i++
        }

        fun readString(): String? {
            if (i >= len || trimmed[i] != '"') return null
            i++
            val sb = StringBuilder()
            while (i < len) {
                val c = trimmed[i++]
                when {
                    c == '"' -> return sb.toString()
                    c == '\\' && i < len -> {
                        when (val esc = trimmed[i++]) {
                            '"', '\\', '/' -> sb.append(esc)
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            else -> sb.append(esc)
                        }
                    }
                    else -> sb.append(c)
                }
            }
            return null
        }

        skipWs()
        while (i < len) {
            val key = readString() ?: return null
            skipWs()
            if (i >= len || trimmed[i] != ':') return null
            i++
            skipWs()
            if (i < len && trimmed[i] == '"') {
                val value = readString() ?: return null
                result[key] = value
            } else {
                val start = i
                while (i < len && trimmed[i] != ',') i++
                result[key] = trimmed.substring(start, i).trim()
            }
            skipWs()
            if (i < len) {
                if (trimmed[i] == ',') {
                    i++
                    skipWs()
                } else {
                    return null
                }
            }
        }
        return result
    }

    private fun sendResponse(
        output: OutputStream,
        code: Int,
        contentType: String,
        body: ByteArray,
        allowedOrigin: String?
    ) {
        val reason = when (code) {
            200 -> "OK"
            204 -> "No Content"
            400 -> "Bad Request"
            401 -> "Unauthorized"
            403 -> "Forbidden"
            404 -> "Not Found"
            410 -> "Gone"
            413 -> "Payload Too Large"
            416 -> "Range Not Satisfiable"
            423 -> "Locked"
            429 -> "Too Many Requests"
            else -> "Error"
        }
        val header = buildString {
            append("HTTP/1.1 $code $reason\r\n")
            append("Content-Type: $contentType\r\n")
            append("Content-Length: ${body.size}\r\n")
            append("Cache-Control: no-store\r\n")
            append("X-Content-Type-Options: nosniff\r\n")
            append("Referrer-Policy: no-referrer\r\n")
            if (allowedOrigin != null) {
                append("Access-Control-Allow-Origin: $allowedOrigin\r\n")
                append("Vary: Origin\r\n")
                append("Access-Control-Allow-Headers: Authorization, Content-Type, Range\r\n")
                append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n")
                append("Access-Control-Expose-Headers: Content-Range, Content-Length, X-File-SHA256\r\n")
            }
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
