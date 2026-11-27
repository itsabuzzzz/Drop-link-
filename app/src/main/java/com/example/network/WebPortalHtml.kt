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

    fun buildHtml(deviceName: String): String {
        val escapedName = deviceName
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")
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
      --glass: rgba(255, 255, 255, 0.78);
      --border: rgba(201, 221, 248, 0.75);
      --accent: #0A84FF;
      --accent-soft: #EAF4FF;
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
    .header {
      display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px;
    }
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
    }
    .err-box {
      padding: 12px 14px; border-radius: 16px; background: rgba(239,68,68,0.1);
      color: var(--err); font-size: 13.5px; font-weight: 500; margin-bottom: 12px;
      display: none;
    }
    .hidden { display: none; }
  </style>
</head>
<body>
  <div class="shell">
    <div class="header">
      <div class="brand">
        <div class="logo">⇅</div>
        <div>
          <div class="title">DropLink</div>
          <div style="font-size:12px;color:var(--muted)">Sender: $escapedName</div>
        </div>
      </div>
      <div class="pill"><span class="dot"></span>Same Wi-Fi Only</div>
    </div>

    <div id="errBox" class="err-box"></div>

    <div id="authCard" class="card">
      <h2>Enter 6-Digit Transfer Code</h2>
      <p>Local Wi-Fi session expires in 10 minutes. Sender must also approve your request.</p>
      <input id="codeInput" type="tel" maxlength="6" inputmode="numeric" placeholder="000000" />
      <button id="connectBtn" class="btn btn-primary" onclick="verifyCode()">Connect &amp; Verify</button>
    </div>

    <div id="waitCard" class="card hidden">
      <h2>Waiting for Sender Approval</h2>
      <p>Ask the sender on $escapedName to tap Approve.</p>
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

    <div class="notice">
      <strong>Local Wi-Fi Notice:</strong> Keep this browser tab open during transfer. On iPhone Safari, switching apps or locking the screen pauses browser transfers. Note: Browser downloads buffer in memory unless File System Access streaming is available; very large multi-GB files work best on the native Android app or desktop Chrome/Edge.
    </div>
  </div>

<script>
let authToken = null;
let sessionFiles = [];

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
      showError('Transfer was ' + data.status + ' by sender.');
      return;
    }
    if (!data.approved) { setTimeout(pollSession, 900); return; }
    document.getElementById('waitCard').classList.add('hidden');
    sessionFiles = data.files || [];
    renderIncomingFiles();
    document.getElementById('receiveCard').classList.remove('hidden');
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
    row.innerHTML = '<div><div class="file-name"></div><div class="file-meta"></div></div>';
    row.querySelector('.file-name').textContent = f.name;
    row.querySelector('.file-meta').textContent = fmtBytes(f.sizeBytes) + ' · ' + (f.mimeType || 'file');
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
    let fileBytes = 0;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        fileBytes += value.byteLength;
        const pct = totalBytes > 0 ? Math.min(100, Math.round(((downloadedTotal + fileBytes) / totalBytes) * 100)) : 100;
        const elapsed = Math.max(0.2, (Date.now() - startTime) / 1000);
        const speed = Math.round((downloadedTotal + fileBytes) / elapsed);
        document.getElementById('dlBar').style.width = pct + '%';
        document.getElementById('dlPercent').textContent = pct + '%';
        document.getElementById('dlStats').textContent = fmtBytes(downloadedTotal + fileBytes) + ' / ' + fmtBytes(totalBytes) + ' · ' + fmtBytes(speed) + '/s';
      }
    } else {
      const blobFallback = await res.blob();
      chunks.push(blobFallback);
      fileBytes = blobFallback.size;
    }
    if (fileBytes !== f.sizeBytes) {
      showError('Incomplete file size for ' + f.name);
      return;
    }
    const blob = new Blob(chunks, { type: f.mimeType || 'application/octet-stream' });
    if (window.crypto && window.crypto.subtle && f.sha256) {
      const buf = await blob.arrayBuffer();
      const digest = await window.crypto.subtle.digest('SHA-256', buf);
      const hex = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
      if (hex.toLowerCase() !== f.sha256.toLowerCase()) {
        showError('SHA-256 integrity mismatch for ' + f.name);
        return;
      }
    }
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
</script>
</body>
</html>
""".trimIndent()
    }
}
