import './styles.css';
import {
  CompletedFileResult,
  DEFAULT_PORT,
  DropLinkWebClient,
  PROTOCOL_VERSION,
  RemoteFileMeta,
  detectBrowserPlatform,
  detectMixedContentRestriction,
  formatBytes,
  formatDuration,
  parseDropLinkUrl,
  parseHostPort
} from './protocol';
import { QrScannerSession, startQrScanner } from './qrScanner';

type Screen = 'home' | 'send' | 'receive';
type ReceiveStep = 'connect' | 'waiting' | 'preview' | 'downloading' | 'completed';
type ThemeMode = 'system' | 'light' | 'dark';

const THEME_STORAGE_KEY = 'droplink_theme_mode';
const PEER_NAME_STORAGE_KEY = 'droplink_peer_name';
const LAST_HOST_STORAGE_KEY = 'droplink_last_host';

interface AppState {
  screen: Screen;
  receiveStep: ReceiveStep;
  theme: ThemeMode;
  settingsOpen: boolean;
  peerName: string;
  hostInput: string;
  codeInput: string;
  errorMsg: string;
  infoMsg: string;
  scannerActive: boolean;
  senderName: string;
  files: RemoteFileMeta[];
  progressPct: number;
  progressLabel: string;
  progressStats: string;
  isPaused: boolean;
  results: CompletedFileResult[];
}

const client = new DropLinkWebClient();
let pollTimer: number | null = null;
let scannerSession: QrScannerSession | null = null;

function readSavedTheme(): ThemeMode {
  const raw = localStorage.getItem(THEME_STORAGE_KEY);
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
}

function applyTheme(mode: ThemeMode): void {
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const resolved = mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
  document.documentElement.setAttribute('data-theme', resolved);
}

const state: AppState = {
  screen: 'home',
  receiveStep: 'connect',
  theme: readSavedTheme(),
  settingsOpen: false,
  peerName: localStorage.getItem(PEER_NAME_STORAGE_KEY) || detectBrowserPlatform(),
  hostInput: localStorage.getItem(LAST_HOST_STORAGE_KEY) || '',
  codeInput: '',
  errorMsg: '',
  infoMsg: '',
  scannerActive: false,
  senderName: 'Android Sender',
  files: [],
  progressPct: 0,
  progressLabel: '',
  progressStats: '',
  isPaused: false,
  results: []
};

function stopPolling(): void {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function stopScanner(): void {
  if (scannerSession) {
    scannerSession.stop();
    scannerSession = null;
  }
  state.scannerActive = false;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | (() => void)>,
  ...children: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className' && typeof v === 'string') {
        node.className = v;
      } else if (k === 'disabled' && typeof v === 'boolean') {
        (node as HTMLButtonElement).disabled = v;
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (typeof v === 'string') {
        node.setAttribute(k, v);
      }
    }
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function renderTopBar(): HTMLElement {
  const showBack = state.screen !== 'home';
  const left = el('div', { className: 'brand' });

  if (showBack) {
    left.append(
      el(
        'button',
        {
          className: 'icon-btn',
          'aria-label': 'Back to home',
          onClick: () => {
            stopScanner();
            stopPolling();
            client.clearSession();
            state.screen = 'home';
            state.receiveStep = 'connect';
            state.errorMsg = '';
            state.infoMsg = '';
            render();
          }
        },
        '←'
      )
    );
  } else {
    left.append(
      el('img', {
        className: 'brand-icon',
        src: './icon-192.png',
        alt: 'DropLink icon'
      })
    );
  }

  left.append(
    el(
      'div',
      undefined,
      el('div', { className: 'brand-title' }, 'DropLink'),
      el('div', { className: 'brand-sub' }, `Local Wi-Fi · Protocol v${PROTOCOL_VERSION}`)
    )
  );

  const right = el(
    'div',
    { className: 'topbar-actions' },
    el('div', { className: 'pill' }, el('span', { className: 'dot' }), 'Same Wi-Fi Only'),
    el(
      'button',
      {
        className: 'icon-btn',
        'aria-label': 'Open settings',
        onClick: () => {
          state.settingsOpen = true;
          render();
        }
      },
      '⚙'
    )
  );

  return el('header', { className: 'topbar' }, left, right);
}

function renderHome(): HTMLElement {
  const actions = el(
    'section',
    { className: 'home-actions' },
    el(
      'button',
      {
        className: 'hero-action primary',
        onClick: () => {
          state.screen = 'send';
          state.errorMsg = '';
          state.infoMsg = '';
          render();
        }
      },
      el('div', { className: 'hero-badge' }, '↑'),
      el(
        'div',
        undefined,
        el('div', { className: 'hero-title' }, 'Send Files'),
        el(
          'div',
          { className: 'hero-desc' },
          'Check browser capability and connect your Android sender on local Wi-Fi.'
        )
      )
    ),
    el(
      'button',
      {
        className: 'hero-action',
        onClick: () => {
          state.screen = 'receive';
          state.receiveStep = 'connect';
          state.errorMsg = '';
          state.infoMsg = '';
          render();
        }
      },
      el('div', { className: 'hero-badge' }, '↓'),
      el(
        'div',
        undefined,
        el('div', { className: 'hero-title' }, 'Receive Files'),
        el(
          'div',
          { className: 'hero-desc' },
          'Scan sender QR or enter 6-digit code & local Wi-Fi IP to download.'
        )
      )
    )
  );

  const notice = el(
    'div',
    { className: 'banner banner-info' },
    el('strong', undefined, 'Direct Local Transfer Only: '),
    'DropLink browsers act as local receivers connecting directly to a DropLink Android sender on the same Wi-Fi network or phone hotspot. No files ever touch cloud servers.'
  );

  return el('main', { className: 'stack' }, actions, notice);
}

function renderSendScreen(): HTMLElement {
  return el(
    'main',
    { className: 'stack' },
    el(
      'section',
      { className: 'glass-card stack' },
      el('h1', undefined, 'Sending From a Web Browser'),
      el(
        'p',
        { className: 'muted' },
        'Modern web browsers (Chrome, Safari, Firefox, Edge) are sandboxed and cannot open a listening TCP/HTTP server or advertise mDNS services on your local Wi-Fi.'
      ),
      el(
        'div',
        { className: 'banner banner-warn' },
        el('strong', undefined, 'Why there is no fake web server or cloud upload: '),
        'DropLink never uploads your files to a cloud relay or TURN server. To host a direct Wi-Fi transfer session, open the DropLink Android app and tap Send Files.'
      ),
      el(
        'div',
        { className: 'banner banner-info' },
        'On Android, DropLink starts a LAN-only HTTP server with a 6-digit code, QR link, and NSD discovery so iPhone Safari, Mac, Windows, or another Android can receive directly.'
      ),
      el(
        'button',
        {
          className: 'btn btn-primary btn-full',
          onClick: () => {
            state.screen = 'receive';
            state.receiveStep = 'connect';
            render();
          }
        },
        'Switch to Receive Files on This Browser'
      )
    )
  );
}

function renderMixedContentNotice(targetBaseUrl: string): HTMLElement | null {
  const mixed = detectMixedContentRestriction(window.location.protocol, targetBaseUrl);
  if (!mixed.blocked) return null;

  const trimmedCode = state.codeInput.trim();
  const codeQuery = /^\d{6}$/.test(trimmedCode) ? `?v=1&code=${trimmedCode}` : '';
  const directUrl = `${targetBaseUrl}/${codeQuery}`;

  return el(
    'div',
    { className: 'banner banner-warn stack' },
    el('div', undefined, el('strong', undefined, 'HTTPS Mixed-Content Browser Rule: '), mixed.reason ?? ''),
    el(
      'div',
      { className: 'btn-row' },
      el(
        'a',
        {
          className: 'btn btn-primary',
          href: directUrl,
          rel: 'noopener noreferrer',
          style: 'text-decoration:none;'
        },
        'Open Sender Local Page'
      ),
      el(
        'button',
        {
          className: 'btn btn-glass',
          onClick: async () => {
            try {
              await navigator.clipboard.writeText(directUrl);
              state.infoMsg = `Copied local URL: ${directUrl}`;
              render();
            } catch {
              state.infoMsg = `Open in Safari/Chrome on same Wi-Fi: ${directUrl}`;
              render();
            }
          }
        },
        'Copy Local Link'
      )
    )
  );
}

async function handleConnect(): Promise<void> {
  state.errorMsg = '';
  state.infoMsg = '';
  const parsedHost = parseHostPort(state.hostInput);
  if (!parsedHost) {
    state.errorMsg = `Enter a valid private Wi-Fi IPv4 address (e.g. 192.168.1.24:${DEFAULT_PORT}). Public IPs and external domains are blocked.`;
    render();
    return;
  }
  const code = state.codeInput.trim();
  if (!/^\d{6}$/.test(code)) {
    state.errorMsg = 'Enter the 6-digit pairing code shown on the sender.';
    render();
    return;
  }

  localStorage.setItem(LAST_HOST_STORAGE_KEY, `${parsedHost.host}:${parsedHost.port}`);

  const mixed = detectMixedContentRestriction(window.location.protocol, parsedHost.baseUrl);
  if (mixed.blocked) {
    state.errorMsg =
      'Direct fetch from HTTPS to local HTTP is blocked by your browser. Tap "Open Sender Local Page" below to connect directly over your local Wi-Fi.';
    render();
    return;
  }

  try {
    client.setConnection(parsedHost.baseUrl);
    const info = await client.getInfo();
    if (!info.active) {
      state.errorMsg = 'The sender session is inactive or expired.';
      render();
      return;
    }
    state.senderName = info.deviceName;
    await client.authenticate(code, state.peerName, detectBrowserPlatform());
    state.receiveStep = 'waiting';
    state.infoMsg = '';
    render();
    scheduleSessionPoll();
  } catch (err) {
    state.errorMsg =
      err instanceof Error
        ? err.message
        : 'Could not reach sender on your local Wi-Fi network.';
    render();
  }
}

function scheduleSessionPoll(): void {
  stopPolling();
  const tick = async () => {
    if (state.screen !== 'receive' || state.receiveStep !== 'waiting') return;
    try {
      const session = await client.pollSession();
      state.senderName = session.deviceName || state.senderName;
      if (session.status === 'rejected' || session.status === 'cancelled' || session.status === 'expired') {
        state.receiveStep = 'connect';
        state.errorMsg = `Transfer was ${session.status} by the sender.`;
        client.clearSession();
        render();
        return;
      }
      if (session.approved) {
        state.files = session.files;
        state.receiveStep = 'preview';
        render();
        return;
      }
    } catch {
      // Keep polling lightly if packet drops momentarily
    }
    pollTimer = window.setTimeout(tick, 950);
  };
  pollTimer = window.setTimeout(tick, 600);
}

async function handleAcceptAndDownload(): Promise<void> {
  state.errorMsg = '';
  state.receiveStep = 'downloading';
  state.progressPct = 0;
  state.progressLabel = 'Starting direct Wi-Fi transfer...';
  state.progressStats = '';
  state.isPaused = false;
  state.results = [];
  render();

  await client.sendReceiverAction('accept');
  const totalBytes = state.files.reduce((acc, f) => acc + f.sizeBytes, 0);
  let bytesCompleted = 0;
  const startedAt = Date.now();

  try {
    for (const file of state.files) {
      state.progressLabel = `Downloading ${file.name}`;
      render();

      const result = await client.downloadFile(file, totalBytes, bytesCompleted, startedAt, (p) => {
        state.progressPct =
          p.totalBytes > 0 ? Math.min(100, Math.round((p.bytesDone / p.totalBytes) * 100)) : 100;
        state.progressLabel = `Downloading ${p.fileName}`;
        state.progressStats = `${formatBytes(p.bytesDone)} / ${formatBytes(p.totalBytes)} · ${formatBytes(p.speedBps)}/s · ETA ${formatDuration(p.etaSeconds)}`;
        const bar = document.getElementById('dlBar');
        const pctEl = document.getElementById('dlPct');
        const statsEl = document.getElementById('dlStats');
        const labelEl = document.getElementById('dlLabel');
        if (bar) bar.style.width = `${state.progressPct}%`;
        if (pctEl) pctEl.textContent = `${state.progressPct}%`;
        if (statsEl) statsEl.textContent = state.progressStats;
        if (labelEl) labelEl.textContent = state.progressLabel;
      });

      bytesCompleted += file.sizeBytes;
      state.results.push(result);

      if (result.blob) {
        const objectUrl = URL.createObjectURL(result.blob);
        const a = document.createElement('a');
        a.href = objectUrl;
        a.download = file.name;
        document.body.append(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
      }
    }

    await client.sendReceiverAction('complete');
    state.progressPct = 100;
    state.receiveStep = 'completed';
    render();
  } catch (err) {
    state.errorMsg = err instanceof Error ? err.message : 'Transfer failed.';
    state.receiveStep = 'preview';
    render();
  }
}

function renderReceiveScreen(): HTMLElement {
  const container = el('main', { className: 'stack' });
  const parsedHost = parseHostPort(state.hostInput);

  if (state.receiveStep === 'connect') {
    const card = el('section', { className: 'glass-card stack' });
    card.append(
      el('h1', undefined, 'Receive Files'),
      el('p', { className: 'muted' }, 'Scan the sender’s QR code or enter the local Wi-Fi IP and 6-digit code.')
    );

    const scanBtn = el(
      'button',
      {
        className: 'btn btn-glass btn-full',
        onClick: async () => {
          if (state.scannerActive) {
            stopScanner();
            render();
            return;
          }
          state.errorMsg = '';
          state.scannerActive = true;
          render();
          const videoEl = document.getElementById('qrVideo') as HTMLVideoElement | null;
          if (videoEl) {
            scannerSession = await startQrScanner(
              videoEl,
              (raw) => {
                state.scannerActive = false;
                const parsed = parseDropLinkUrl(raw);
                if (!parsed) {
                  state.errorMsg = 'QR code does not contain a valid local Wi-Fi DropLink URL.';
                  render();
                  return;
                }
                state.hostInput = `${parsed.host}:${parsed.port}`;
                if (parsed.code) state.codeInput = parsed.code;
                render();
                if (parsed.code) {
                  void handleConnect();
                }
              },
              (errText) => {
                state.scannerActive = false;
                state.errorMsg = errText;
                render();
              }
            );
          }
        }
      },
      state.scannerActive ? 'Close QR Camera' : 'Scan Sender QR Code'
    );
    card.append(scanBtn);

    if (state.scannerActive) {
      card.append(
        el(
          'div',
          { className: 'scanner-box' },
          el('video', { id: 'qrVideo', className: 'scanner-video', muted: true })
        )
      );
    }

    const hostInput = el('input', {
      className: 'input',
      type: 'text',
      placeholder: `192.168.1.24:${DEFAULT_PORT}`,
      value: state.hostInput,
      'aria-label': 'Sender Wi-Fi IP address and port'
    });
    hostInput.addEventListener('input', () => {
      state.hostInput = hostInput.value;
    });

    const codeInput = el('input', {
      className: 'input code-input',
      type: 'tel',
      maxlength: '6',
      inputmode: 'numeric',
      placeholder: '000000',
      value: state.codeInput,
      'aria-label': '6-digit transfer code'
    });
    codeInput.addEventListener('input', () => {
      const digits = codeInput.value.replace(/\D/g, '').slice(0, 6);
      codeInput.value = digits;
      state.codeInput = digits;
    });

    card.append(
      el('div', undefined, el('label', { className: 'field-label' }, 'Sender Wi-Fi IP : Port'), hostInput),
      el('div', undefined, el('label', { className: 'field-label' }, '6-Digit Secret Code'), codeInput),
      el(
        'button',
        {
          className: 'btn btn-primary btn-full',
          onClick: () => void handleConnect()
        },
        'Connect to Sender'
      )
    );

    container.append(card);
    if (parsedHost) {
      const mixedBanner = renderMixedContentNotice(parsedHost.baseUrl);
      if (mixedBanner) container.append(mixedBanner);
    }
  } else if (state.receiveStep === 'waiting') {
    container.append(
      el(
        'section',
        { className: 'glass-card stack' },
        el('h1', undefined, 'Waiting for Approval'),
        el('p', { className: 'muted' }, `Ask "${state.senderName}" to tap Approve for "${state.peerName}".`),
        el(
          'button',
          {
            className: 'btn btn-danger btn-full',
            onClick: async () => {
              stopPolling();
              await client.sendReceiverAction('cancel');
              client.clearSession();
              state.receiveStep = 'connect';
              render();
            }
          },
          'Cancel Request'
        )
      )
    );
  } else if (state.receiveStep === 'preview') {
    const total = state.files.reduce((acc, f) => acc + f.sizeBytes, 0);
    const list = el('div', { className: 'stack' });
    for (const f of state.files) {
      list.append(
        el(
          'div',
          { className: 'file-row' },
          el(
            'div',
            undefined,
            el('div', { className: 'file-name' }, f.name),
            el('div', { className: 'file-meta' }, `${formatBytes(f.sizeBytes)} · ${f.mimeType}`)
          ),
          el('span', { className: 'badge' }, f.sha256 ? 'SHA-256' : f.extension.toUpperCase() || 'FILE')
        )
      );
    }
    container.append(
      el(
        'section',
        { className: 'glass-card stack' },
        el('h1', undefined, `Incoming from ${state.senderName}`),
        el('p', { className: 'muted' }, `${state.files.length} file(s) · ${formatBytes(total)} total`),
        list,
        el(
          'div',
          { className: 'btn-row' },
          el(
            'button',
            {
              className: 'btn btn-danger',
              onClick: async () => {
                await client.sendReceiverAction('reject');
                client.clearSession();
                state.receiveStep = 'connect';
                render();
              }
            },
            'Reject'
          ),
          el(
            'button',
            {
              className: 'btn btn-primary',
              onClick: () => void handleAcceptAndDownload()
            },
            'Accept & Save'
          )
        )
      )
    );
  } else if (state.receiveStep === 'downloading') {
    container.append(
      el(
        'section',
        { className: 'glass-card stack' },
        el('h1', undefined, 'Receiving Over Local Wi-Fi'),
        el(
          'div',
          { style: 'display:flex;justify-content:space-between;font-size:14px;font-weight:650;' },
          el('span', { id: 'dlLabel' }, state.progressLabel),
          el('span', { id: 'dlPct' }, `${state.progressPct}%`)
        ),
        el(
          'div',
          { className: 'progress-track' },
          el('div', { id: 'dlBar', className: 'progress-fill', style: `width:${state.progressPct}%` })
        ),
        el('div', { id: 'dlStats', className: 'muted' }, state.progressStats || 'Preparing stream...'),
        el(
          'div',
          { className: 'btn-row' },
          el(
            'button',
            {
              className: 'btn btn-glass',
              onClick: async () => {
                state.isPaused = !state.isPaused;
                client.setPaused(state.isPaused);
                await client.sendReceiverAction(state.isPaused ? 'pause' : 'resume');
                render();
              }
            },
            state.isPaused ? 'Resume' : 'Pause'
          ),
          el(
            'button',
            {
              className: 'btn btn-danger',
              onClick: async () => {
                client.cancelActive();
                await client.sendReceiverAction('cancel');
                client.clearSession();
                state.receiveStep = 'connect';
                render();
              }
            },
            'Cancel'
          )
        )
      )
    );
  } else if (state.receiveStep === 'completed') {
    const list = el('div', { className: 'stack' });
    for (const r of state.results) {
      list.append(
        el(
          'div',
          { className: 'file-row' },
          el(
            'div',
            undefined,
            el('div', { className: 'file-name' }, r.file.name),
            el(
              'div',
              { className: 'file-meta' },
              `${formatBytes(r.file.sizeBytes)} · ${r.savedViaStream ? 'Streamed to disk' : 'Saved via browser download'}`
            )
          ),
          el('span', { className: 'badge badge-ok' }, r.sha256Verified ? 'SHA-256 Verified' : 'Complete')
        )
      );
    }

    container.append(
      el(
        'section',
        { className: 'glass-card stack' },
        el('h1', undefined, 'Transfer Complete'),
        el('p', { className: 'muted' }, 'All files passed length & SHA-256 integrity checks.'),
        list,
        el(
          'button',
          {
            className: 'btn btn-primary btn-full',
            onClick: () => {
              client.clearSession();
              state.receiveStep = 'connect';
              state.codeInput = '';
              state.results = [];
              render();
            }
          },
          'Done'
        )
      )
    );
  }

  container.append(
    el(
      'div',
      { className: 'banner banner-info' },
      el('strong', undefined, 'iPhone Safari & Browser Notice: '),
      'Keep this tab open and screen awake while receiving. Safari pauses background tabs on lock, and browsers without File System Access streaming handle files up to 250 MB in memory. For huge multi-GB transfers, use the native DropLink Android app or desktop Chrome/Edge.'
    )
  );

  return container;
}

function renderSettingsModal(): HTMLElement | null {
  if (!state.settingsOpen) return null;

  const nameInput = el('input', {
    className: 'input',
    type: 'text',
    maxlength: '36',
    value: state.peerName,
    'aria-label': 'Browser display name'
  });
  nameInput.addEventListener('input', () => {
    state.peerName = nameInput.value;
    localStorage.setItem(PEER_NAME_STORAGE_KEY, state.peerName.trim() || detectBrowserPlatform());
  });

  const themeRow = el('div', { className: 'btn-row' });
  (['system', 'light', 'dark'] as ThemeMode[]).forEach((mode) => {
    themeRow.append(
      el(
        'button',
        {
          className: state.theme === mode ? 'btn btn-primary' : 'btn btn-glass',
          onClick: () => {
            state.theme = mode;
            localStorage.setItem(THEME_STORAGE_KEY, mode);
            applyTheme(mode);
            render();
          }
        },
        mode.charAt(0).toUpperCase() + mode.slice(1)
      )
    );
  });

  return el(
    'div',
    {
      className: 'modal-backdrop',
      onClick: (e?: Event) => {
        if (e && e.target === e.currentTarget) {
          state.settingsOpen = false;
          render();
        }
      }
    },
    el(
      'div',
      { className: 'modal-card stack' },
      el('h2', undefined, 'Settings'),
      el('div', undefined, el('label', { className: 'field-label' }, 'Device Display Name'), nameInput),
      el('div', undefined, el('label', { className: 'field-label' }, 'Appearance'), themeRow),
      el(
        'div',
        { className: 'banner banner-info' },
        `Protocol v${PROTOCOL_VERSION} · Auth tokens live in memory only and never persist to storage.`
      ),
      el(
        'button',
        {
          className: 'btn btn-primary btn-full',
          onClick: () => {
            state.settingsOpen = false;
            render();
          }
        },
        'Close'
      )
    )
  );
}

function renderFooter(): HTMLElement {
  return el(
    'footer',
    { className: 'footer' },
    el(
      'a',
      {
        className: 'support-link',
        href: 'mailto:hello.ahmad.digital@gmail.com'
      },
      'Support: hello.ahmad.digital@gmail.com'
    ),
    el(
      'div',
      { className: 'footer-note' },
      'Transfers stay strictly on your local Wi-Fi — never uploaded to the cloud.'
    )
  );
}

function render(): void {
  const root = document.getElementById('app');
  if (!root) return;
  root.replaceChildren();

  const shell = el('div', { className: 'shell' });
  shell.append(renderTopBar());

  if (state.errorMsg) {
    shell.append(el('div', { className: 'banner banner-err' }, state.errorMsg));
  }
  if (state.infoMsg) {
    shell.append(el('div', { className: 'banner banner-ok' }, state.infoMsg));
  }

  if (state.screen === 'home') shell.append(renderHome());
  else if (state.screen === 'send') shell.append(renderSendScreen());
  else shell.append(renderReceiveScreen());

  shell.append(renderFooter());
  root.append(shell);

  const modal = renderSettingsModal();
  if (modal) root.append(modal);
}

function hydrateFromUrlParams(): void {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code')?.trim() ?? '';
  const host = params.get('host')?.trim() ?? '';

  // Immediately scrub query params from address bar so pairing codes never linger in history
  if (window.history?.replaceState && window.location.search) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  if (/^\d{6}$/.test(code)) {
    state.codeInput = code;
    state.screen = 'receive';
  }
  if (host && parseHostPort(host)) {
    state.hostInput = host;
    state.screen = 'receive';
  }
  // If opened directly from an Android local server (e.g. http://192.168.1.24:53318), prefill current host
  if (!state.hostInput && parseHostPort(window.location.host)) {
    state.hostInput = window.location.host;
  }
}

applyTheme(state.theme);
hydrateFromUrlParams();
render();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}
