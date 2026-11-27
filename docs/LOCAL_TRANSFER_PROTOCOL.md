# DropLink Local Transfer Protocol (v1.0)

**Status:** Active (`protocolVersion = "1.0"`)  
**Transport:** Direct peer-to-peer HTTP/1.1 over local Wi-Fi / LAN / Phone Hotspot only  
**Cloud / Internet Relay:** Strictly prohibited

---

## 1. Architectural Roles & Platform Reality

DropLink strictly transfers files over the **same local network** (RFC 1918 IPv4: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, or `169.254.0.0/16` link-local).

| Sender | Receiver | Supported? | Mechanism |
|---|---|---|---|
| **Android App** | **Android App** | Yes | Android Sender runs `LocalTransferServer` bound to LAN IPv4 + NSD `_droplink._tcp.`. Android Receiver discovers via NSD, scans QR, or enters IP + 6-digit code and streams via `LocalTransferClient`. |
| **Android App** | **Independent Web App / iPhone Safari / Desktop Browser** | Yes (local HTTP / LAN context) | Android Sender hosts `LocalTransferServer` on local Wi-Fi (`http://<lan-ip>:<port>`). Browser connects directly to the Android LAN endpoint using the 6-digit code + sender approval, and streams files via Fetch / File System Access API / Blob fallback. |
| **Browser** | **Browser** | **Not Supported Directly** | Modern browsers cannot open raw listening TCP/HTTP servers or perform mDNS discovery without a native companion host or cloud signaling server (which violates DropLink's local-only, no-cloud-relay architecture). |
| **Different Wi-Fi / Cellular / Remote IP** | Any | **Rejected** | Non-LAN addresses are rejected on both Android client/server and the web UI validator. |

### Mixed-Content Note for Public HTTPS Web Hosting
When the independent web app is loaded from an `https://` origin (such as `https://<user>.github.io/Drop-link-/`), browsers enforce **Mixed Content** and **Private Network Access** policies that block `fetch()` calls from an `https://` page to a plain `http://192.168.x.x` LAN server (notably in iOS Safari and modern Chromium).  
**Supported solution:**
1. Host/open the web UI on local HTTP (or use the Android sender's embedded local companion URL `http://<lan-ip>:<port>/` directly on the same Wi-Fi), **OR**
2. When accessing the static GitHub Pages URL, the Web UI explicitly detects mixed-content restrictions and guides the user to open the sender's local `http://<lan-ip>:<port>/?v=1&code=...` URL directly in Safari/Chrome — keeping 100% of file traffic on the local Wi-Fi with zero cloud relay.

---

## 2. Discovery & Pairing

### 2.1 Android NSD (mDNS)
- Service Type: `_droplink._tcp.`
- TXT Attributes:
  - `v`: `"1.0"`
  - `name`: UTF-8 device name (max 28 bytes)
  - `type`: `"Android"`
  - `sid`: Short session identifier prefix (12 chars)
  - `mode`: `"send"`

### 2.2 QR Code & Session URL Format
```text
http://<lan-ipv4>:<port>/?v=1&sid=<sessionId>&code=<6-digit-code>
```
- `code` is generated via `SecureRandom` (`000000`–`999999`), valid for **10 minutes** (`600,000 ms`), and valid only for the active single session.
- **Least-Privilege Rule:** Knowing `code` alone NEVER grants file access. It only allows requesting pairing; the sender must explicitly tap **Approve** before any file list or byte stream is exposed.
- On the Web client, query parameters (`code`, `sid`) are immediately scrubbed from the browser address bar via `history.replaceState` after parsing into in-memory state.

---

## 3. HTTP Endpoints (`/api/v1/*` + `/` compatibility)

All JSON bodies are capped at **16,384 bytes**. Requests combining `Transfer-Encoding` and `Content-Length` are rejected with `400 Bad Request`. Non-local `Host` headers or untrusted `Origin` headers are rejected with `403 Forbidden`.

### 3.1 `GET /api/v1/info` (and `GET /api/info`)
Public session status check (unauthenticated, exposes **no** filenames, sizes, or tokens).
- **Response `200 OK`**:
```json
{
  "protocolVersion": "1.0",
  "deviceName": "Pixel 8",
  "platform": "Android",
  "mode": "send",
  "active": true,
  "remainingSec": 542
}
```

### 3.2 `POST /api/v1/auth` (and `POST /api/auth`)
Verifies the 6-digit pairing code and registers a pending peer awaiting sender approval.
- **Request**:
```json
{
  "protocolVersion": "1.0",
  "code": "482910",
  "peerName": "iPhone Safari",
  "peerPlatform": "iOS Safari"
}
```
- **Security Controls**:
  - Constant-time comparison (`MessageDigest.isEqual`).
  - Per-IP rate limit: max **5** failed attempts within 60 seconds -> **60-second lockout** (`429 Too Many Requests`).
  - Max 8 peer entries per session to prevent state exhaustion.
  - Expired session -> `410 Gone`.
- **Response `200 OK`**:
```json
{
  "protocolVersion": "1.0",
  "token": "<24-byte-base64url-token>",
  "peerId": "<9-byte-base64url-id>",
  "expiresAtMs": 1795803000000
}
```

### 3.3 `GET /api/v1/session` (and `GET /api/session`)
- **Headers**: `Authorization: Bearer <token>`
- **Response `200 OK`**:
  - Before sender approval: `"approved": false`, `"status": "pending"`, `"files": []`.
  - After sender approval: `"approved": true`, `"status": "approved" | "paused" | "cancelled"`, and `"files"`:
```json
{
  "protocolVersion": "1.0",
  "status": "approved",
  "approved": true,
  "deviceName": "Pixel 8",
  "files": [
    {
      "index": 0,
      "name": "vacation.mp4",
      "sizeBytes": 48291840,
      "mimeType": "video/mp4",
      "extension": "mp4",
      "sha256": "e3b0c44298fc1c149afbf4c8996fb924..."
    }
  ]
}
```

### 3.4 `GET /api/v1/file/{index}` (and `GET /api/file/{index}`)
Streams file bytes in bounded chunks directly from `ContentResolver` (never buffered fully in RAM).
- **Headers**: `Authorization: Bearer <token>`, optional `Range: bytes=<start>-<end?>`
- **Access Gates**: Valid token + session active & not expired + `peer.approved == true` + not rejected/cancelled (`410 Gone`) + not paused (`423 Locked`).
- **Range Validation**:
  - Invalid syntax, `start < 0`, `start >= fileSize`, or `end < start` -> `416 Range Not Satisfiable`.
  - Valid partial range -> `206 Partial Content` with `Content-Range: bytes <start>-<end>/<total>`.
- **Integrity Headers**:
  - `X-File-SHA256: <hex>`
  - `Content-Disposition: attachment; filename="..."` (sanitized)
  - `X-Content-Type-Options: nosniff`

### 3.5 `POST /api/v1/receiver-action` (and `POST /api/receiver-action`)
- **Headers**: `Authorization: Bearer <token>`
- **Body**: `{ "action": "accept" | "reject" | "pause" | "resume" | "complete" | "cancel" }`
- `reject` / `cancel` are allowed even before transfer begins so receiver can cleanly decline.

---

## 4. Integrity & Resume Rules
1. Sender pre-computes streaming SHA-256 over 64 KB buffers before creating the session.
2. Receiver streams incoming bytes to a private unique `.part` temporary file (Android) or streaming `FileSystemWritableFileStream` / bounded chunk assembly (Browser), computing SHA-256 incrementally.
3. Completion is signaled **only** when `bytesWritten == expectedSizeBytes` **and** `computedSha256.equals(expectedSha256, ignoreCase = true)`.
4. Any mismatch, incomplete length, cancellation, or expiry immediately deletes temporary `.part` files and reports failure.
5. On Android, duplicate filenames in `Downloads/DropLink` are disambiguated (`name (1).ext`) and committed atomically via `MediaStore.Downloads.IS_PENDING = 0`.
