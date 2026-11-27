package com.example.network

object WebPortalHtml {

    fun manifestJson(): String = """
        {
          "name": "DropLink Local Transfer",
          "short_name": "DropLink",
          "start_url": "/",
          "display": "standalone",
          "background_color": "#F7F9FC",
          "theme_color": "#0A84FF",
          "description": "Same Wi-Fi local file sharing companion"
        }
    """.trimIndent()

    fun buildHtml(deviceName: String, mode: String = "send"): String {
        val escapedName = deviceName
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")
        val safeMode = if (mode == "receive") "receive" else "send"
        val roleLabel = if (safeMode == "receive") "Receiver Host" else "Sender"
        return """
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="default" />
  <meta name="theme-color" content="#F7F9FC" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <title>DropLink · Local Wi-Fi Transfer</title>
  <style>
    :root {
      --bg1: #F7F9FC;
      --bg2: #EDF3FB;
      --bg3: #E3EEFF;
      --glass: rgba(255, 255, 255, 0.80);
      --border: rgba(201, 221, 248, 0.78);
      --accent: #0A84FF;
      --ink: #0F172A;
      --muted: #475569;
      --ok: #10B981;
      --err: #EF4444;
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
      color: var(--ink);
      background: linear-gradient(155deg, var(--bg1) 0%, var(--bg2) 52%, var(--bg3) 100%);
      display: flex;
      justify-content: center;
      padding: 20px 16px 40px;
    }
    .shell { width: 100%; max-width: 520px; }
    .header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
    .brand { display: flex; align-items: center; gap: 10px; }
    .logo {
      width: 38px; height: 38px; border-radius: 12px;
      background: linear-gradient(135deg, #3898FF, #0A84FF);
      display: grid; place-items: center; color: #fff; font-weight: 700;
      box-shadow: 0 6px 18px rgba(10,132,255,0.28);
    }
    .title { font-size: 20px; font-weight: 700; letter-spacing: -0.3px; }
    .pill {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 7px 12px; border-radius: 999px;
      background: var(--glass); border: 1px solid var(--border);
      font-size: 12px; font-weight: 600; color: var(--muted);
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); }
    .card {
      background: var(--glass); border: 1px solid var(--border);
      border-radius: 26px; padding: 20px;
      box-shadow: 0 12px 32px rgba(11, 59, 140, 0.08);
      margin-bottom: 14px;
    }
    h2 { margin: 0 0 6px; font-size: 18px; letter-spacing: -0.2px; }
    p { margin: 0 0 14px; font-size: 14px; color: var(--muted); line-height: 1.45; }
    input[type="tel"] {
      width: 100%; padding: 14px 16px; border-radius: 18px;
      border: 1px solid var(--border); background: rgba(255,255,255,0.92);
      font-size: 22px; font-weight: 700; letter-spacing: 6px; text-align: center;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: var(--ink); outline: none; margin-bottom: 14px;
    }
    input[type="file"] { width: 100%; margin-bottom: 12px; }
    input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(10,132,255,0.16); }
    .btn {
      width: 100%; min-height: 48px; padding: 13px 18px;
      border-radius: 18px; border: none; font-size: 15px; font-weight: 600;
      cursor: pointer; transition: transform .12s ease;
    }
    .btn:active { transform: scale(0.98); }
    .btn-primary { background: var(--accent); color: #fff; box-shadow: 0 8px 20px rgba(10,132,255,0.24); }
    .btn-danger { background: rgba(239,68,68,0.12); color: var(--err); }
    .btn-row { display: flex; gap: 10px; }
    .file-row {
      display: flex; align-items: center; justify-content: space-between;
      gap: 10px; padding: 12px 14px; border-radius: 18px;
      background: rgba(255,255,255,0.78); border: 1px solid var(--border);
      margin-bottom: 8px;
    }
    .file-name { font-size: 14px; font-weight: 600; word-break: break-word; }
    .file-meta { font-size: 12px; color: var(--muted); margin-top: 2px; }
    .progress-wrap {
      width: 100%; height: 10px; border-radius: 999px;
      background: rgba(10,132,255,0.14); overflow: hidden; margin: 10px 0;
    }
    .progress-bar {
      height: 100%; width: 0%; border-radius: 999px;
      background: linear-gradient(90deg, #3898FF, #0A84FF);
      transition: width .15s linear;
    }
    .notice {
      font-size: 12.5px; color: var(--muted); padding: 10px 12px;
      border-radius: 14px; background: rgba(255,255,255,0.65); border: 1px solid var(--border);
      margin-bottom: 10px;
    }
    .err-box {
      padding: 12px 14px; border-radius: 16px; background: rgba(239,68,68,0.1);
      color: var(--err); font-size: 13.5px; font-weight: 500; margin-bottom: 12px;
      display: none;
    }
    .hidden { display: none; }
    .support { text-align:center; font-size:12.5px; color:var(--muted); margin-top:8px; }
    .support a { color:var(--accent); text-decoration:none; font-weight:600; }
  </style>
</head>
<body>
  <div class="shell">
    <div class="header">
      <div class="brand">
        <div class="logo">⇅</div>
        <div>
          <div class="title">DropLink</div>
          <div style="font-size:12px;color:var(--muted)">$roleLabel: $escapedName</div>
        </div>
      </div>
      <div class="pill"><span class="dot"></span>Same Wi-Fi Only</div>
    </div>

    <div id="errBox" class="err-box"></div>

    <div id="authCard" class="card">
      <h2>Enter 6-Digit Transfer Code</h2>
      <p>Local Wi-Fi session expires in 10 minutes. Host must approve your pairing request.</p>
      <input id="codeInput" type="tel" maxlength="6" inputmode="numeric" placeholder="000000" />
      <button id="connectBtn" class="btn btn-primary" onclick="verifyCode()">Connect &amp; Verify</button>
    </div>

    <div id="waitCard" class="card hidden">
      <h2>Waiting for Approval</h2>
      <p>Ask the host on $escapedName to tap Approve.</p>
    </div>

    <div id="receiveCard" class="card hidden">
      <h2>Incoming Files</h2>
      <p id="sessionMeta">Review files before saving to your device.</p>
      <div id="fileList"></div>
      <div id="decisionRow" class="btn-row" style="margin-top:12px">
        <button class="btn btn-danger" onclick="rejectTransfer()">Reject</button>
        <button class="btn btn-primary" onclick="acceptAndDownload()">Accept &amp; Save</button>
      </div>
      <div id="dlProgressBox" class="hidden" style="margin-top:14px">
        <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:600">
          <span id="dlStatus">Preparing...</span>
          <span id="dlPercent">0%</span>
        </div>
        <div class="progress-wrap"><div id="dlBar" class="progress-bar"></div></div>
        <div id="dlStats" style="font-size:12px;color:var(--muted)"></div>
      </div>
    </div>

    <div id="uploadCard" class="card hidden">
      <h2>Send Files to $escapedName</h2>
      <p>Select files from this device to upload directly over local Wi-Fi.</p>
      <input id="uploadInput" type="file" multiple />
      <div id="uploadFileList"></div>
      <button id="uploadStartBtn" class="btn btn-primary" onclick="startUpload()">Send Selected Files</button>
      <div id="ulProgressBox" class="hidden" style="margin-top:14px">
        <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:600">
          <span id="ulStatus">Preparing...</span>
          <span id="ulPercent">0%</span>
        </div>
        <div class="progress-wrap"><div id="ulBar" class="progress-bar"></div></div>
        <div id="ulStats" style="font-size:12px;color:var(--muted)"></div>
      </div>
    </div>

    <div class="notice">
      <strong>Local Wi-Fi Notice:</strong> Keep this browser tab open during transfer. On iPhone Safari, switching apps or locking the screen pauses browser transfers.
    </div>
    <div class="support">
      Need help? <a href="mailto:hello.ahmad.digital@gmail.com">hello.ahmad.digital@gmail.com</a>
    </div>
  </div>

<script>
let authToken = null;
let sessionFiles = [];
const hostMode = '$safeMode';

function showError(msg) {
  const b = document.getElementById('errBox');
  if (!msg) { b.style.display = 'none'; return; }
  b.textContent = msg;
  b.style.display = 'block';
}
function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n/1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n/1048576).toFixed(2) + ' MB';
  return (n/1073741824).toFixed(2) + ' GB';
}
function detectPlatform() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iPhone Safari';
  if (/Mac/i.test(ua)) return 'Mac Browser';
  if (/Windows/i.test(ua)) return 'Windows Browser';
  if (/Android/i.test(ua)) return 'Android Browser';
  return 'Web Browser';
}

// Compact incremental SHA-256 for plain HTTP LAN contexts where crypto.subtle is unavailable
const SHA_K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);
function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
class Sha256Inc {
  constructor() {
    this.h = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
    this.blk = new Uint8Array(64);
    this.w = new Uint32Array(64);
    this.off = 0; this.len = 0;
  }
  update(chunk) {
    let i = 0; this.len += chunk.length;
    while (i < chunk.length) {
      const take = Math.min(64 - this.off, chunk.length - i);
      this.blk.set(chunk.subarray(i, i + take), this.off);
      this.off += take; i += take;
      if (this.off === 64) { this.compress(); this.off = 0; }
    }
    return this;
  }
  compress() {
    const dv = new DataView(this.blk.buffer, this.blk.byteOffset, 64);
    for (let i = 0; i < 16; i++) this.w[i] = dv.getUint32(i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(this.w[i-15],7)^rotr(this.w[i-15],18)^(this.w[i-15]>>>3);
      const s1 = rotr(this.w[i-2],17)^rotr(this.w[i-2],19)^(this.w[i-2]>>>10);
      this.w[i] = (this.w[i-16]+s0+this.w[i-7]+s1)>>>0;
    }
    let [a,b,c,d,e,f,g,h] = this.h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e,6)^rotr(e,11)^rotr(e,25);
      const ch = (e&f)^(~e&g);
      const t1 = (h+S1+ch+SHA_K[i]+this.w[i])>>>0;
      const S0 = rotr(a,2)^rotr(a,13)^rotr(a,22);
      const maj = (a&b)^(a&c)^(b&c);
      const t2 = (S0+maj)>>>0;
      h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
    }
    this.h[0]=(this.h[0]+a)>>>0; this.h[1]=(this.h[1]+b)>>>0; this.h[2]=(this.h[2]+c)>>>0; this.h[3]=(this.h[3]+d)>>>0;
    this.h[4]=(this.h[4]+e)>>>0; this.h[5]=(this.h[5]+f)>>>0; this.h[6]=(this.h[6]+g)>>>0; this.h[7]=(this.h[7]+h)>>>0;
  }
  hex() {
    const bits = this.len * 8;
    this.blk[this.off++] = 0x80;
    if (this.off > 56) { this.blk.fill(0, this.off, 64); this.compress(); this.off = 0; }
    this.blk.fill(0, this.off, 56);
    const dv = new DataView(this.blk.buffer, this.blk.byteOffset, 64);
    dv.setUint32(56, Math.floor(bits / 0x100000000), false);
    dv.setUint32(60, bits >>> 0, false);
    this.compress();
    return Array.from(this.h).map(v => v.toString(16).padStart(8, '0')).join('');
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const params = new URLSearchParams(window.location.search);
  const c = params.get('code');
  if (window.history && window.history.replaceState && window.location.search) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }
  if (c && /^\d{6}$/.test(c)) {
    document.getElementById('codeInput').value = c;
    verifyCode();
  }
});

async function verifyCode() {
  showError('');
  const code = document.getElementById('codeInput').value.trim();
  if (!/^\d{6}$/.test(code)) { showError('Please enter a valid 6-digit code.'); return; }
  const btn = document.getElementById('connectBtn');
  btn.disabled = true; btn.textContent = 'Verifying...';
  try {
    const res = await fetch('/api/v1/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocolVersion: '1.0', code, peerName: detectPlatform(), peerPlatform: detectPlatform() })
    });
    const data = await res.json();
    if (!res.ok) {
      showError(data.error || 'Verification failed.');
      btn.disabled = false; btn.textContent = 'Connect & Verify';
      return;
    }
    authToken = data.token;
    document.getElementById('authCard').classList.add('hidden');
    document.getElementById('waitCard').classList.remove('hidden');
    pollSession();
  } catch (e) {
    showError('Could not reach DropLink host on local Wi-Fi.');
    btn.disabled = false; btn.textContent = 'Connect & Verify';
  }
}

async function pollSession() {
  if (!authToken) return;
  try {
    const res = await fetch('/api/v1/session', { headers: { 'Authorization': 'Bearer ' + authToken } });
    const data = await res.json();
    if (!res.ok) { showError(data.error || 'Session closed.'); return; }
    if (data.status === 'rejected' || data.status === 'cancelled' || data.status === 'expired') {
      document.getElementById('waitCard').classList.add('hidden');
      showError('Transfer was ' + data.status + ' by host.');
      return;
    }
    if (!data.approved) { setTimeout(pollSession, 900); return; }
    document.getElementById('waitCard').classList.add('hidden');
    if (hostMode === 'receive') {
      document.getElementById('uploadCard').classList.remove('hidden');
    } else {
      sessionFiles = data.files || [];
      renderIncomingFiles();
      document.getElementById('receiveCard').classList.remove('hidden');
    }
  } catch (e) {
    setTimeout(pollSession, 1400);
  }
}

function renderIncomingFiles() {
  const list = document.getElementById('fileList');
  list.innerHTML = '';
  let total = 0;
  sessionFiles.forEach(f => {
    total += f.sizeBytes;
    const row = document.createElement('div');
    row.className = 'file-row';
    const wrap = document.createElement('div');
    const nameEl = document.createElement('div'); nameEl.className = 'file-name'; nameEl.textContent = f.name;
    const metaEl = document.createElement('div'); metaEl.className = 'file-meta'; metaEl.textContent = fmtBytes(f.sizeBytes) + ' · ' + (f.mimeType || 'file');
    wrap.append(nameEl, metaEl);
    row.appendChild(wrap);
    list.appendChild(row);
  });
  document.getElementById('sessionMeta').textContent = sessionFiles.length + ' file(s) · ' + fmtBytes(total) + ' total';
}

async function rejectTransfer() {
  await fetch('/api/v1/receiver-action', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'reject' })
  });
  document.getElementById('decisionRow').classList.add('hidden');
  showError('Transfer rejected.');
}

async function acceptAndDownload() {
  document.getElementById('decisionRow').classList.add('hidden');
  document.getElementById('dlProgressBox').classList.remove('hidden');
  await fetch('/api/v1/receiver-action', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'accept' })
  });

  const totalBytes = sessionFiles.reduce((a, f) => a + f.sizeBytes, 0);
  let downloadedTotal = 0;
  const startTime = Date.now();

  for (let i = 0; i < sessionFiles.length; i++) {
    const f = sessionFiles[i];
    document.getElementById('dlStatus').textContent = 'Downloading ' + f.name;
    const res = await fetch('/api/v1/file/' + i, { headers: { 'Authorization': 'Bearer ' + authToken } });
    if (!res.ok) { showError('Download failed for ' + f.name); return; }

    const reader = res.body ? res.body.getReader() : null;
    const chunks = [];
    const hasher = new Sha256Inc();
    let fileBytes = 0;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        hasher.update(value);
        fileBytes += value.byteLength;
        const pct = totalBytes > 0 ? Math.min(100, Math.round(((downloadedTotal + fileBytes) / totalBytes) * 100)) : 100;
        const elapsed = Math.max(0.2, (Date.now() - startTime) / 1000);
        const speed = Math.round((downloadedTotal + fileBytes) / elapsed);
        document.getElementById('dlBar').style.width = pct + '%';
        document.getElementById('dlPercent').textContent = pct + '%';
        document.getElementById('dlStats').textContent = fmtBytes(downloadedTotal + fileBytes) + ' / ' + fmtBytes(totalBytes) + ' · ' + fmtBytes(speed) + '/s';
      }
    } else {
      const buf = new Uint8Array(await res.arrayBuffer());
      chunks.push(buf); hasher.update(buf); fileBytes = buf.byteLength;
    }
    if (fileBytes !== f.sizeBytes) { showError('Incomplete file size for ' + f.name); return; }
    if (f.sha256 && hasher.hex().toLowerCase() !== f.sha256.toLowerCase()) {
      showError('SHA-256 integrity mismatch for ' + f.name);
      return;
    }
    const blob = new Blob(chunks, { type: f.mimeType || 'application/octet-stream' });
    downloadedTotal += fileBytes;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  await fetch('/api/v1/receiver-action', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'complete' })
  });
  document.getElementById('dlBar').style.width = '100%';
  document.getElementById('dlPercent').textContent = '100%';
  document.getElementById('dlStatus').textContent = 'Transfer Complete';
}

async function computeFileSha(file) {
  const h = new Sha256Inc();
  const chunk = 262144;
  for (let off = 0; off < file.size; off += chunk) {
    const ab = await file.slice(off, Math.min(file.size, off + chunk)).arrayBuffer();
    h.update(new Uint8Array(ab));
  }
  return h.hex();
}

async function startUpload() {
  showError('');
  const inputEl = document.getElementById('uploadInput');
  const files = Array.from(inputEl.files || []);
  if (!files.length) { showError('Select at least one file first.'); return; }
  document.getElementById('uploadStartBtn').disabled = true;
  document.getElementById('ulProgressBox').classList.remove('hidden');
  document.getElementById('ulStatus').textContent = 'Computing SHA-256 checksums...';

  const manifest = [];
  for (const f of files) {
    const sha = await computeFileSha(f);
    manifest.push({ name: f.name, sizeBytes: f.size, mimeType: f.type || 'application/octet-stream', sha256: sha });
  }
  const initRes = await fetch('/api/v1/upload/init', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ protocolVersion: '1.0', files: manifest })
  });
  const initJson = await initRes.json().catch(() => ({}));
  if (!initRes.ok) { showError(initJson.error || 'Upload init rejected.'); return; }

  const totalBytes = files.reduce((a, f) => a + f.size, 0);
  let uploadedTotal = 0;
  const startTime = Date.now();
  const chunkBytes = 262144;

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    document.getElementById('ulStatus').textContent = 'Sending ' + f.name;
    for (let off = 0; off < f.size; off += chunkBytes) {
      const slice = new Uint8Array(await f.slice(off, Math.min(f.size, off + chunkBytes)).arrayBuffer());
      const chunkRes = await fetch('/api/v1/upload/chunk/' + i, {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + authToken,
          'Content-Type': 'application/octet-stream',
          'X-Upload-Offset': String(off)
        },
        body: slice
      });
      if (!chunkRes.ok) {
        const cj = await chunkRes.json().catch(() => ({}));
        showError(cj.error || 'Chunk upload failed.');
        return;
      }
      uploadedTotal += slice.byteLength;
      const pct = totalBytes > 0 ? Math.min(100, Math.round((uploadedTotal / totalBytes) * 100)) : 100;
      const elapsed = Math.max(0.2, (Date.now() - startTime) / 1000);
      const speed = Math.round(uploadedTotal / elapsed);
      document.getElementById('ulBar').style.width = pct + '%';
      document.getElementById('ulPercent').textContent = pct + '%';
      document.getElementById('ulStats').textContent = fmtBytes(uploadedTotal) + ' / ' + fmtBytes(totalBytes) + ' · ' + fmtBytes(speed) + '/s';
    }
    const finRes = await fetch('/api/v1/upload/finish/' + i, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha256: manifest[i].sha256 })
    });
    const finJson = await finRes.json().catch(() => ({}));
    if (!finRes.ok || !finJson.verified) {
      showError(finJson.error || 'Receiver SHA-256 verification failed.');
      return;
    }
  }
  document.getElementById('ulBar').style.width = '100%';
  document.getElementById('ulPercent').textContent = '100%';
  document.getElementById('ulStatus').textContent = 'All Files Verified & Saved';
}
</script>
</body>
</html>
""".trimIndent()
    }
}
