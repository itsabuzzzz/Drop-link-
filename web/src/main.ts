import './styles.css';
import {
  CompletedFileResult,
  DEFAULT_PORT,
  DropLinkWebClient,
  PROTOCOL_VERSION,
  RemoteFileMeta,
  UPLOAD_CHUNK_BYTES,
  UploadCompletedResult,
  UploadFileMetadata,
  computeBlobSha256,
  detectBrowserPlatform,
  detectMixedContentRestriction,
  formatBytes,
  formatDuration,
  parseDropLinkUrl,
  parseHostPort,
  sanitizeFileName
} from './protocol';
import { QrScannerSession, startQrScanner } from './qrScanner';

type Screen = 'home' | 'send' | 'receive' | 'history';
type ReceiveStep = 'connect' | 'waiting' | 'preview' | 'downloading' | 'completed';
type SendStep = 'select' | 'waiting' | 'uploading' | 'completed';
type ThemeMode = 'system' | 'light' | 'dark';

const THEME_STORAGE_KEY = 'droplink_theme_mode';
const PEER_NAME_STORAGE_KEY = 'droplink_peer_name';
const LAST_HOST_STORAGE_KEY = 'droplink_last_host';
const HISTORY_STORAGE_KEY = 'droplink_transfer_history';
const SUPPORT_EMAIL = 'hello.ahmad.digital@gmail.com';
const MAX_HISTORY_ENTRIES = 40;

interface HistoryEntry {
  id: string;
  direction: 'sent' | 'received';
  peerName: string;
  fileCount: number;
  totalBytes: number;
  fileNames: string[];
  timestampMs: number;
  verified: boolean;
}

interface SelectedLocalFile {
  id: string;
  file: File;
  safeName: string;
  mimeType: string;
}

interface AppState {
  screen: Screen;
  receiveStep: ReceiveStep;
  sendStep: SendStep;
  theme: ThemeMode;
  settingsOpen: boolean;
  peerName: string;
  hostInput: string;
  codeInput: string;
  errorMsg: string;
  infoMsg: string;
  scannerActive: boolean;
  scannerTarget: 'receive' | 'send';
  senderName: string;
  files: RemoteFileMeta[];
  selectedFiles: SelectedLocalFile[];
  isDragging: boolean;
  progressPct: number;
  progressLabel: string;
  progressStats: string;
  isPaused: boolean;
  results: CompletedFileResult[];
  uploadResults: UploadCompletedResult[];
  history: HistoryEntry[];
}

const client = new DropLinkWebClient();
let pollTimer: number | null = null;
let scannerSession: QrScannerSession | null = null;

function readSavedTheme(): ThemeMode {
  const raw = localStorage.getItem(THEME_STORAGE_KEY);
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
}

function readHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is HistoryEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          (item.direction === 'sent' || item.direction === 'received') &&
          typeof item.peerName === 'string' &&
          typeof item.fileCount === 'number' &&
          typeof item.totalBytes === 'number' &&
          typeof item.timestampMs === 'number'
      )
      .slice(0, MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

function appendHistoryEntry(entry: Omit<HistoryEntry, 'id'>): void {
  const next: HistoryEntry[] = [
    {
      ...entry,
      id: `${entry.timestampMs}-${Math.random().toString(36).slice(2, 8)}`
    },
    ...state.history
  ].slice(0, MAX_HISTORY_ENTRIES);
  state.history = next;
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors cleanly
  }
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
  sendStep: 'select',
  theme: readSavedTheme(),
  settingsOpen: false,
  peerName: localStorage.getItem(PEER_NAME_STORAGE_KEY) || detectBrowserPlatform(),
  hostInput: localStorage.getItem(LAST_HOST_STORAGE_KEY) || '',
  codeInput: '',
  errorMsg: '',
  infoMsg: '',
  scannerActive: false,
  scannerTarget: 'receive',
  senderName: 'Android Peer',
  files: [],
  selectedFiles: [],
  isDragging: false,
  progressPct: 0,
  progressLabel: '',
  progressStats: '',
  isPaused: false,
  results: [],
  uploadResults: [],
  history: readHistory()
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

function navigateTo(screen: Screen, syncHash = true): void {
  stopScanner();
  stopPolling();
  state.screen = screen;
  state.errorMsg = '';
  state.infoMsg = '';
  if (syncHash && typeof window !== 'undefined') {
    const targetHash = screen === 'home' ? '#/' : `#/${screen}`;
    if (window.location.hash !== targetHash) {
      window.history.replaceState({}, document.title, `${window.location.pathname}${targetHash}`);
    }
  }
  render();
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | ((e?: Event) => void)>,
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
        node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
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
            client.clearSession();
            state.receiveStep = 'connect';
            state.sendStep = 'select';
            navigateTo('home');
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
        'aria-label': 'Open settings and help',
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
          state.sendStep = 'select';
          navigateTo('send');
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
          'Pick files or drag & drop, then send to an Android receiver on your local Wi-Fi.'
        )
      )
    ),
    el(
      'button',
      {
        className: 'hero-action',
        onClick: () => {
          state.receiveStep = 'connect';
          navigateTo('receive');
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
    'DropLink transfers files directly between devices on your same Wi-Fi network or phone hotspot. No cloud servers, no relay, and SHA-256 verification on every file.'
  );

  return el('main', { className: 'stack' }, actions, notice);
}

function renderMixedContentNotice(
  targetBaseUrl: string,
  mode: 'send' | 'receive'
): HTMLElement | null {
  const mixed = detectMixedContentRestriction(window.location.protocol, targetBaseUrl);
  if (!mixed.blocked) return null;

  const trimmedCode = state.codeInput.trim();
  const params = new URLSearchParams({ v: '1' });
  if (/^\d{6}$/.test(trimmedCode)) params.set('code', trimmedCode);
  if (mode === 'receive') params.set('mode', 'receive');
  const directUrl = `${targetBaseUrl}/?${params.toString()}`;
  const actionLabel = mode === 'receive' ? 'Open Receiver Local Page' : 'Open Sender Local Page';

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
        actionLabel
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
              state.infoMsg = `Open in browser on same Wi-Fi: ${directUrl}`;
              render();
            }
          }
        },
        'Copy Local Link'
      )
    )
  );
}

function addLocalFiles(fileList: FileList | null): void {
  if (!fileList || fileList.length === 0) return;
  const existingKeys = new Set(
    state.selectedFiles.map((f) => `${f.safeName}:${f.file.size}:${f.file.lastModified}`)
  );
  for (const file of Array.from(fileList)) {
    if (state.selectedFiles.length >= 64) {
      state.errorMsg = 'Maximum 64 files per transfer batch.';
      break;
    }
    const safeName = sanitizeFileName(file.name);
    const dedupKey = `${safeName}:${file.size}:${file.lastModified}`;
    if (existingKeys.has(dedupKey)) continue;
    existingKeys.add(dedupKey);
    state.selectedFiles.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      safeName,
      mimeType: file.type || 'application/octet-stream'
    });
  }
  render();
}

async function startQrFor(target: 'receive' | 'send'): Promise<void> {
  if (state.scannerActive && state.scannerTarget === target) {
    stopScanner();
    render();
    return;
  }
  stopScanner();
  state.errorMsg = '';
  state.scannerTarget = target;
  state.scannerActive = true;
  render();

  const videoEl = document.getElementById('qrVideo') as HTMLVideoElement | null;
  if (!videoEl) return;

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
      const resolvedTarget = parsed.mode === 'receive' ? 'send' : parsed.mode === 'send' ? 'receive' : target;
      state.screen = resolvedTarget;
      render();
      if (parsed.code) {
        if (resolvedTarget === 'send' && state.selectedFiles.length > 0) {
          void handleSendConnectAndUpload();
        } else if (resolvedTarget === 'receive') {
          void handleReceiveConnect();
        }
      }
    },
    (errText) => {
      state.scannerActive = false;
      state.errorMsg = errText;
      render();
    }
  );
}

async function handleSendConnectAndUpload(): Promise<void> {
  state.errorMsg = '';
  state.infoMsg = '';
  if (state.selectedFiles.length === 0) {
    state.errorMsg = 'Select at least one file to send.';
    render();
    return;
  }

  const parsedHost = parseHostPort(state.hostInput);
  if (!parsedHost) {
    state.errorMsg = `Enter the receiver's private Wi-Fi IPv4 address (e.g. 192.168.1.24:${DEFAULT_PORT}).`;
    render();
    return;
  }
  const code = state.codeInput.trim();
  if (!/^\d{6}$/.test(code)) {
    state.errorMsg = 'Enter the 6-digit code shown on the DropLink receiver.';
    render();
    return;
  }

  localStorage.setItem(LAST_HOST_STORAGE_KEY, `${parsedHost.host}:${parsedHost.port}`);

  const mixed = detectMixedContentRestriction(window.location.protocol, parsedHost.baseUrl);
  if (mixed.blocked) {
    state.errorMsg =
      'Direct fetch from HTTPS to local HTTP is blocked by your browser. Tap "Open Receiver Local Page" below on the same Wi-Fi to upload directly from the local portal.';
    render();
    return;
  }

  try {
    client.setConnection(parsedHost.baseUrl);
    const info = await client.getInfo();
    if (!info.active) {
      state.errorMsg = 'The receiver session is inactive or expired.';
      render();
      return;
    }
    if (info.mode !== 'receive') {
      state.errorMsg =
        'The target device is hosting a Send session, not a Receive session. On the receiver Android device, open Receive Files → Show Receive Code & QR.';
      render();
      return;
    }
    state.senderName = info.deviceName;
    await client.authenticate(code, state.peerName, detectBrowserPlatform());
    state.sendStep = 'waiting';
    render();
    scheduleSendApprovalPoll();
  } catch (err) {
    state.errorMsg =
      err instanceof Error ? err.message : 'Could not reach receiver on your local Wi-Fi network.';
    render();
  }
}

function scheduleSendApprovalPoll(): void {
  stopPolling();
  const tick = async () => {
    if (state.screen !== 'send' || state.sendStep !== 'waiting') return;
    try {
      const session = await client.pollSession();
      state.senderName = session.deviceName || state.senderName;
      if (session.status === 'rejected' || session.status === 'cancelled' || session.status === 'expired') {
        state.sendStep = 'select';
        state.errorMsg = `Upload request was ${session.status} by ${state.senderName}.`;
        client.clearSession();
        render();
        return;
      }
      if (session.approved) {
        void executeApprovedUpload();
        return;
      }
    } catch {
      // Transient retry
    }
    pollTimer = window.setTimeout(tick, 900);
  };
  pollTimer = window.setTimeout(tick, 500);
}

async function executeApprovedUpload(): Promise<void> {
  state.errorMsg = '';
  state.sendStep = 'uploading';
  state.isPaused = false;
  state.uploadResults = [];
  state.progressPct = 0;
  state.progressLabel = 'Preparing SHA-256 verification...';
  state.progressStats = '';
  render();

  const totalBytes = state.selectedFiles.reduce((acc, f) => acc + f.file.size, 0);

  try {
    const metadataList: UploadFileMetadata[] = [];
    for (let i = 0; i < state.selectedFiles.length; i += 1) {
      const item = state.selectedFiles[i];
      state.progressLabel = `Verifying ${item.safeName} (${i + 1}/${state.selectedFiles.length})...`;
      updateProgressDom(0, state.progressLabel, 'Computing local SHA-256 digest before upload');
      const sha256 = await computeBlobSha256(item.file);
      metadataList.push({
        name: item.safeName,
        sizeBytes: item.file.size,
        mimeType: item.mimeType,
        sha256
      });
    }

    const initResp = await client.initUpload(metadataList);
    const chunkSize = Math.min(UPLOAD_CHUNK_BYTES, initResp.maxChunkBytes || UPLOAD_CHUNK_BYTES);

    let bytesCompleted = 0;
    const startedAt = Date.now();

    for (let i = 0; i < state.selectedFiles.length; i += 1) {
      const item = state.selectedFiles[i];
      const meta = metadataList[i];
      state.progressLabel = `Sending ${meta.name}`;
      updateProgressDom(
        totalBytes > 0 ? Math.round((bytesCompleted / totalBytes) * 100) : 100,
        state.progressLabel,
        `${formatBytes(bytesCompleted)} / ${formatBytes(totalBytes)}`
      );

      const completed = await client.uploadFileChunked(
        i,
        item.file,
        meta,
        totalBytes,
        bytesCompleted,
        startedAt,
        (p) => {
          const pct =
            p.totalBytes > 0 ? Math.min(100, Math.round((p.bytesDone / p.totalBytes) * 100)) : 100;
          const stats = `${formatBytes(p.bytesDone)} / ${formatBytes(p.totalBytes)} · ${formatBytes(p.speedBps)}/s · ETA ${formatDuration(p.etaSeconds)}`;
          state.progressPct = pct;
          state.progressLabel = `Sending ${p.fileName}`;
          state.progressStats = stats;
          updateProgressDom(pct, state.progressLabel, stats);
        },
        chunkSize
      );

      bytesCompleted += item.file.size;
      state.uploadResults.push(completed);
    }

    state.progressPct = 100;
    state.sendStep = 'completed';
    appendHistoryEntry({
      direction: 'sent',
      peerName: state.senderName,
      fileCount: state.uploadResults.length,
      totalBytes,
      fileNames: state.uploadResults.map((r) => r.name),
      timestampMs: Date.now(),
      verified: state.uploadResults.every((r) => r.verified)
    });
    render();
  } catch (err) {
    state.errorMsg = err instanceof Error ? err.message : 'Upload failed.';
    state.sendStep = 'select';
    render();
  }
}

function updateProgressDom(pct: number, label: string, stats: string): void {
  const bar = document.getElementById('transferBar');
  const pctEl = document.getElementById('transferPct');
  const statsEl = document.getElementById('transferStats');
  const labelEl = document.getElementById('transferLabel');
  if (bar) bar.style.width = `${pct}%`;
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (statsEl) statsEl.textContent = stats;
  if (labelEl) labelEl.textContent = label;
}

function renderSendScreen(): HTMLElement {
  const container = el('main', { className: 'stack' });
  const parsedHost = parseHostPort(state.hostInput);

  if (state.sendStep === 'select') {
    const card = el('section', { className: 'glass-card stack' });
    card.append(
      el('h1', undefined, 'Send Files'),
      el(
        'p',
        { className: 'muted' },
        'Select or drop files below, then scan or enter the receiver’s local Wi-Fi IP and 6-digit code.'
      )
    );

    const fileInput = el('input', {
      type: 'file',
      multiple: true,
      style: 'display:none;',
      'aria-label': 'Choose files to send'
    }) as HTMLInputElement;
    fileInput.addEventListener('change', () => {
      addLocalFiles(fileInput.files);
      fileInput.value = '';
    });

    const dropzone = el(
      'div',
      {
        className: state.isDragging ? 'dropzone is-dragover' : 'dropzone',
        role: 'button',
        tabindex: '0',
        'aria-label': 'Select or drop files to send',
        onClick: () => fileInput.click(),
        onKeydown: (e?: Event) => {
          const ke = e as KeyboardEvent | undefined;
          if (ke && (ke.key === 'Enter' || ke.key === ' ')) {
            ke.preventDefault();
            fileInput.click();
          }
        }
      },
      el('div', { className: 'dropzone-icon' }, '↑'),
      el('strong', undefined, 'Tap to Choose Files or Drag & Drop'),
      el('span', { className: 'muted' }, 'Photos, videos, documents, or archives · up to 64 files')
    );

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (!state.isDragging) {
        state.isDragging = true;
        dropzone.classList.add('is-dragover');
      }
    });
    dropzone.addEventListener('dragleave', () => {
      state.isDragging = false;
      dropzone.classList.remove('is-dragover');
    });
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      state.isDragging = false;
      dropzone.classList.remove('is-dragover');
      addLocalFiles(e.dataTransfer?.files ?? null);
    });

    card.append(fileInput, dropzone);

    if (state.selectedFiles.length > 0) {
      const totalSize = state.selectedFiles.reduce((acc, f) => acc + f.file.size, 0);
      const summary = el(
        'div',
        { className: 'summary-row' },
        el('span', undefined, `${state.selectedFiles.length} file(s) selected`),
        el('span', undefined, `${formatBytes(totalSize)} total`)
      );
      const list = el('div', { className: 'stack' });
      for (const item of state.selectedFiles) {
        list.append(
          el(
            'div',
            { className: 'file-row' },
            el(
              'div',
              undefined,
              el('div', { className: 'file-name' }, item.safeName),
              el('div', { className: 'file-meta' }, `${formatBytes(item.file.size)} · ${item.mimeType}`)
            ),
            el(
              'button',
              {
                className: 'file-remove-btn',
                'aria-label': `Remove ${item.safeName}`,
                onClick: () => {
                  state.selectedFiles = state.selectedFiles.filter((f) => f.id !== item.id);
                  render();
                }
              },
              '✕'
            )
          )
        );
      }
      card.append(summary, list);
    }

    const scanBtn = el(
      'button',
      {
        className: 'btn btn-glass btn-full',
        onClick: () => void startQrFor('send')
      },
      state.scannerActive && state.scannerTarget === 'send'
        ? 'Close QR Camera'
        : 'Scan Receiver QR Code'
    );
    card.append(scanBtn);

    if (state.scannerActive && state.scannerTarget === 'send') {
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
      'aria-label': 'Receiver Wi-Fi IP address and port'
    }) as HTMLInputElement;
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
      'aria-label': '6-digit receiver pairing code'
    }) as HTMLInputElement;
    codeInput.addEventListener('input', () => {
      const digits = codeInput.value.replace(/\D/g, '').slice(0, 6);
      codeInput.value = digits;
      state.codeInput = digits;
    });

    card.append(
      el('div', undefined, el('label', { className: 'field-label' }, 'Receiver Wi-Fi IP : Port'), hostInput),
      el('div', undefined, el('label', { className: 'field-label' }, '6-Digit Receive Code'), codeInput),
      el(
        'button',
        {
          className: 'btn btn-primary btn-full',
          disabled: state.selectedFiles.length === 0,
          onClick: () => void handleSendConnectAndUpload()
        },
        state.selectedFiles.length === 0 ? 'Choose Files to Send' : `Send ${state.selectedFiles.length} File(s) Over Wi-Fi`
      )
    );

    container.append(card);
    if (parsedHost) {
      const mixedBanner = renderMixedContentNotice(parsedHost.baseUrl, 'receive');
      if (mixedBanner) container.append(mixedBanner);
    }
  } else if (state.sendStep === 'waiting') {
    container.append(
      el(
        'section',
        { className: 'glass-card stack' },
        el('h1', undefined, 'Waiting for Receiver Approval'),
        el(
          'p',
          { className: 'muted' },
          `Ask "${state.senderName}" to tap Approve for "${state.peerName}" before any files are uploaded.`
        ),
        el(
          'button',
          {
            className: 'btn btn-danger btn-full',
            onClick: async () => {
              stopPolling();
              await client.cancelUpload();
              client.clearSession();
              state.sendStep = 'select';
              render();
            }
          },
          'Cancel'
        )
      )
    );
  } else if (state.sendStep === 'uploading') {
    container.append(
      el(
        'section',
        { className: 'glass-card stack' },
        el('h1', undefined, `Sending to ${state.senderName}`),
        el(
          'div',
          { style: 'display:flex;justify-content:space-between;font-size:14px;font-weight:650;' },
          el('span', { id: 'transferLabel' }, state.progressLabel),
          el('span', { id: 'transferPct' }, `${state.progressPct}%`)
        ),
        el(
          'div',
          { className: 'progress-track' },
          el('div', { id: 'transferBar', className: 'progress-fill', style: `width:${state.progressPct}%` })
        ),
        el('div', { id: 'transferStats', className: 'muted' }, state.progressStats || 'Preparing...'),
        el(
          'div',
          { className: 'btn-row' },
          el(
            'button',
            {
              className: 'btn btn-glass',
              onClick: () => {
                state.isPaused = !state.isPaused;
                client.setPaused(state.isPaused);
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
                await client.cancelUpload();
                client.clearSession();
                state.sendStep = 'select';
                render();
              }
            },
            'Cancel'
          )
        )
      )
    );
  } else if (state.sendStep === 'completed') {
    const list = el('div', { className: 'stack' });
    for (const r of state.uploadResults) {
      list.append(
        el(
          'div',
          { className: 'file-row' },
          el(
            'div',
            undefined,
            el('div', { className: 'file-name' }, r.name),
            el('div', { className: 'file-meta' }, `${formatBytes(r.sizeBytes)} · Saved on ${state.senderName}`)
          ),
          el('span', { className: 'badge badge-ok' }, 'SHA-256 Verified')
        )
      );
    }

    container.append(
      el(
        'section',
        { className: 'glass-card stack' },
        el('h1', undefined, 'Files Sent'),
        el('p', { className: 'muted' }, `All files were verified by SHA-256 on ${state.senderName}.`),
        list,
        el(
          'button',
          {
            className: 'btn btn-primary btn-full',
            onClick: () => {
              client.clearSession();
              state.sendStep = 'select';
              state.selectedFiles = [];
              state.uploadResults = [];
              state.codeInput = '';
              render();
            }
          },
          'Send More Files'
        )
      )
    );
  }

  container.append(
    el(
      'div',
      { className: 'banner banner-info' },
      el('strong', undefined, 'How Browser Sending Works: '),
      'Browsers cannot open a listening TCP server, so the DropLink Android receiver hosts the local Wi-Fi session (Receive Files → Show Receive Code & QR). Your browser streams verified chunks straight to it on your Wi-Fi.'
    )
  );

  return container;
}

async function handleReceiveConnect(): Promise<void> {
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
    scheduleReceiveSessionPoll();
  } catch (err) {
    state.errorMsg =
      err instanceof Error
        ? err.message
        : 'Could not reach sender on your local Wi-Fi network.';
    render();
  }
}

function scheduleReceiveSessionPoll(): void {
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
      updateProgressDom(
        totalBytes > 0 ? Math.round((bytesCompleted / totalBytes) * 100) : 100,
        state.progressLabel,
        `${formatBytes(bytesCompleted)} / ${formatBytes(totalBytes)}`
      );

      const result = await client.downloadFile(file, totalBytes, bytesCompleted, startedAt, (p) => {
        const pct =
          p.totalBytes > 0 ? Math.min(100, Math.round((p.bytesDone / p.totalBytes) * 100)) : 100;
        const stats = `${formatBytes(p.bytesDone)} / ${formatBytes(p.totalBytes)} · ${formatBytes(p.speedBps)}/s · ETA ${formatDuration(p.etaSeconds)}`;
        state.progressPct = pct;
        state.progressLabel = `Downloading ${p.fileName}`;
        state.progressStats = stats;
        updateProgressDom(pct, state.progressLabel, stats);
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
    appendHistoryEntry({
      direction: 'received',
      peerName: state.senderName,
      fileCount: state.results.length,
      totalBytes,
      fileNames: state.results.map((r) => r.file.name),
      timestampMs: Date.now(),
      verified: state.results.every((r) => r.sha256Verified)
    });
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
        onClick: () => void startQrFor('receive')
      },
      state.scannerActive && state.scannerTarget === 'receive'
        ? 'Close QR Camera'
        : 'Scan Sender QR Code'
    );
    card.append(scanBtn);

    if (state.scannerActive && state.scannerTarget === 'receive') {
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
    }) as HTMLInputElement;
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
    }) as HTMLInputElement;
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
          onClick: () => void handleReceiveConnect()
        },
        'Connect to Sender'
      )
    );

    container.append(card);
    if (parsedHost) {
      const mixedBanner = renderMixedContentNotice(parsedHost.baseUrl, 'send');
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
          el('span', { id: 'transferLabel' }, state.progressLabel),
          el('span', { id: 'transferPct' }, `${state.progressPct}%`)
        ),
        el(
          'div',
          { className: 'progress-track' },
          el('div', { id: 'transferBar', className: 'progress-fill', style: `width:${state.progressPct}%` })
        ),
        el('div', { id: 'transferStats', className: 'muted' }, state.progressStats || 'Preparing stream...'),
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

function renderHistoryScreen(): HTMLElement {
  const card = el('section', { className: 'glass-card stack' });
  const headerRow = el(
    'div',
    { className: 'summary-row' },
    el('h1', { style: 'margin:0;' }, 'Transfer History'),
    state.history.length > 0
      ? el(
          'button',
          {
            className: 'btn btn-glass',
            style: 'min-height:40px;padding:8px 14px;font-size:13px;',
            onClick: () => {
              state.history = [];
              localStorage.removeItem(HISTORY_STORAGE_KEY);
              render();
            }
          },
          'Clear'
        )
      : null
  );
  card.append(headerRow);

  if (state.history.length === 0) {
    card.append(
      el(
        'p',
        { className: 'muted' },
        'No verified local transfers recorded in this browser yet. Completed transfers appear here without saving codes or tokens.'
      )
    );
  } else {
    const list = el('div', { className: 'stack' });
    for (const item of state.history) {
      const when = new Date(item.timestampMs).toLocaleString();
      const previewNames = item.fileNames.slice(0, 2).join(', ') + (item.fileNames.length > 2 ? ` +${item.fileNames.length - 2} more` : '');
      list.append(
        el(
          'div',
          { className: 'file-row' },
          el(
            'div',
            undefined,
            el(
              'div',
              { className: 'file-name' },
              `${item.direction === 'sent' ? '↑ Sent to' : '↓ Received from'} ${item.peerName}`
            ),
            el(
              'div',
              { className: 'file-meta' },
              `${item.fileCount} file(s) · ${formatBytes(item.totalBytes)} · ${when}`
            ),
            previewNames ? el('div', { className: 'file-meta' }, previewNames) : null
          ),
          el('span', { className: 'badge badge-ok' }, item.verified ? 'Verified' : 'Done')
        )
      );
    }
    card.append(list);
  }

  return el('main', { className: 'stack' }, card);
}

function renderBottomNav(): HTMLElement {
  const items: Array<{ id: Screen; icon: string; label: string }> = [
    { id: 'home', icon: '⌂', label: 'Home' },
    { id: 'send', icon: '↑', label: 'Send' },
    { id: 'receive', icon: '↓', label: 'Receive' },
    { id: 'history', icon: '◷', label: 'History' }
  ];

  return el(
    'nav',
    { className: 'bottom-nav', 'aria-label': 'Primary navigation' },
    ...items.map((item) =>
      el(
        'button',
        {
          className: state.screen === item.id ? 'nav-item active' : 'nav-item',
          'aria-current': state.screen === item.id ? 'page' : 'false',
          onClick: () => navigateTo(item.id)
        },
        el('span', { className: 'nav-icon' }, item.icon),
        el('span', undefined, item.label)
      )
    )
  );
}

function renderSettingsModal(): HTMLElement | null {
  if (!state.settingsOpen) return null;

  const nameInput = el('input', {
    className: 'input',
    type: 'text',
    maxlength: '36',
    value: state.peerName,
    'aria-label': 'Browser display name'
  }) as HTMLInputElement;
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
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Settings, About & Help',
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
      el('h2', undefined, 'Settings & Help'),
      el('div', undefined, el('label', { className: 'field-label' }, 'Device Display Name'), nameInput),
      el('div', undefined, el('label', { className: 'field-label' }, 'Appearance'), themeRow),
      el(
        'div',
        { className: 'support-box' },
        el('strong', { style: 'font-size:13.5px;' }, 'Install DropLink PWA'),
        el(
          'div',
          { className: 'footer-note' },
          'iPhone Safari: tap Share → Add to Home Screen. Android Chrome / Desktop: tap Install in the address bar or browser menu.'
        )
      ),
      el(
        'div',
        { className: 'support-box' },
        el('strong', { style: 'font-size:13.5px;' }, 'About & Support'),
        el(
          'div',
          { className: 'footer-note' },
          'Need help with DropLink? Contact ',
          el(
            'a',
            {
              className: 'support-link',
              href: `mailto:${SUPPORT_EMAIL}`
            },
            SUPPORT_EMAIL
          ),
          ' for setup, connection, transfer, or bug-report assistance.'
        )
      ),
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
      'div',
      { className: 'footer-note' },
      'Need help with DropLink? Contact ',
      el(
        'a',
        {
          className: 'support-link',
          href: `mailto:${SUPPORT_EMAIL}`
        },
        SUPPORT_EMAIL
      ),
      ' for setup, connection, transfer, or bug-report assistance.'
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
  else if (state.screen === 'receive') shell.append(renderReceiveScreen());
  else shell.append(renderHistoryScreen());

  shell.append(renderBottomNav());
  shell.append(renderFooter());
  root.append(shell);

  const modal = renderSettingsModal();
  if (modal) root.append(modal);
}

function hydrateFromLocation(): void {
  const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  if (hash === 'send') state.screen = 'send';
  else if (hash === 'receive') state.screen = 'receive';
  else if (hash === 'history') state.screen = 'history';
  else if (hash === 'settings') state.settingsOpen = true;

  const params = new URLSearchParams(window.location.search);
  const code = params.get('code')?.trim() ?? '';
  const host = params.get('host')?.trim() ?? '';
  const mode = params.get('mode')?.trim() ?? '';

  // Immediately scrub query params from address bar so pairing codes never linger in history
  if (window.history?.replaceState && window.location.search) {
    window.history.replaceState({}, document.title, `${window.location.pathname}${window.location.hash}`);
  }

  if (/^\d{6}$/.test(code)) {
    state.codeInput = code;
    state.screen = mode === 'receive' ? 'send' : 'receive';
  }
  if (host && parseHostPort(host)) {
    state.hostInput = host;
    state.screen = mode === 'receive' ? 'send' : 'receive';
  }
  if (!state.hostInput && parseHostPort(window.location.host)) {
    state.hostInput = window.location.host;
  }
}

applyTheme(state.theme);
hydrateFromLocation();
render();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}
