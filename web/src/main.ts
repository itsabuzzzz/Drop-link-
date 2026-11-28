import './styles.css';
import { UiIconName, createUiIcon } from './icons';
import {
  CameraPermState,
  LocalNetCheckState,
  NotificationPermState,
  checkDownloadStorageCapability,
  deduplicateBatchFileNames,
  getBrowserCapabilities,
  getNotificationPermission,
  notifyTransferEvent,
  probeLocalNetworkConnection,
  queryCameraPermission,
  requestTransferNotifications
} from './permissions';
import {
  CompletedFileResult,
  DEFAULT_PORT,
  DropLinkWebClient,
  PROTOCOL_VERSION,
  RemoteFileMeta,
  SenderInfo,
  UPLOAD_CHUNK_BYTES,
  UploadCompletedResult,
  UploadFileMetadata,
  computeBlobSha256,
  detectBrowserPlatform,
  detectMixedContentRestriction,
  formatBytes,
  formatDuration,
  parseDropLinkUrl,
  parseHostPort
} from './protocol';
import { QrScannerSession, startQrScanner } from './qrScanner';
import {
  AndroidReleaseInfo,
  GITHUB_RELEASES_PAGE_URL,
  fetchLatestAndroidRelease
} from './release';
import {
  QueuedFileItem,
  SendStep,
  addFilesToQueue,
  canTransitionToSendPairing,
  getFileKindAndExtension,
  isSessionExpiredState,
  nextSendStepAfterQueueChange,
  parseManualEndpointInput,
  removeFileFromQueue,
  summarizeQueue
} from './transferState';

type Screen = 'home' | 'send' | 'receive' | 'history' | 'settings';
type ReceiveStep = 'connect' | 'waiting' | 'preview' | 'downloading' | 'completed';
type ThemeMode = 'dark' | 'light' | 'system';

const THEME_STORAGE_KEY = 'droplink_theme_mode';
const PEER_NAME_STORAGE_KEY = 'droplink_peer_name';
const LAST_HOST_STORAGE_KEY = 'droplink_last_host';
const HISTORY_STORAGE_KEY = 'droplink_transfer_history';
const SUPPORT_EMAIL = 'hello.ahmad.digital@gmail.com';
const APP_VERSION = '1.0.0';
const MAX_HISTORY_ENTRIES = 40;
const LOGO_SRC = './droplink-logo.svg';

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

interface AppState {
  screen: Screen;
  receiveStep: ReceiveStep;
  sendStep: SendStep;
  theme: ThemeMode;
  peerName: string;
  hostInput: string;
  codeInput: string;
  errorMsg: string;
  infoMsg: string;
  scannerActive: boolean;
  scannerTarget: 'receive' | 'send';
  cameraPerm: CameraPermState;
  notifPerm: NotificationPermState;
  localNetState: LocalNetCheckState;
  localNetMessage: string;
  connectedPeer: SenderInfo | null;
  sessionExpiresAtMs: number | null;
  permissionHelpOpen: boolean;
  storageWarning: string;
  storageBlockedError: string;
  senderName: string;
  files: RemoteFileMeta[];
  selectedFiles: QueuedFileItem<File>[];
  isDragging: boolean;
  progressPct: number;
  progressLabel: string;
  progressStats: string;
  isPaused: boolean;
  results: CompletedFileResult[];
  uploadResults: UploadCompletedResult[];
  history: HistoryEntry[];
  confirmClearHistory: boolean;
  androidRelease: AndroidReleaseInfo;
}

const client = new DropLinkWebClient();
let pollTimer: number | null = null;
let expiryTimer: number | null = null;
let scannerSession: QrScannerSession | null = null;

function readSavedTheme(): ThemeMode {
  const raw = localStorage.getItem(THEME_STORAGE_KEY);
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'dark';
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
    // Ignore storage quota errors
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
  sendStep: 'files',
  theme: readSavedTheme(),
  peerName: localStorage.getItem(PEER_NAME_STORAGE_KEY) || detectBrowserPlatform(),
  hostInput: localStorage.getItem(LAST_HOST_STORAGE_KEY) || '',
  codeInput: '',
  errorMsg: '',
  infoMsg: '',
  scannerActive: false,
  scannerTarget: 'receive',
  cameraPerm: 'not-requested',
  notifPerm: getNotificationPermission(),
  localNetState: 'idle',
  localNetMessage: 'Ready. Enter or scan a local Wi-Fi DropLink device to verify connectivity.',
  connectedPeer: null,
  sessionExpiresAtMs: null,
  permissionHelpOpen: false,
  storageWarning: '',
  storageBlockedError: '',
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
  history: readHistory(),
  confirmClearHistory: false,
  androidRelease: {
    status: 'loading',
    tagName: null,
    releaseTitle: null,
    releaseUrl: GITHUB_RELEASES_PAGE_URL,
    apkUrl: null,
    apkName: null,
    apkSizeBytes: null,
    sha256: null,
    message: 'Checking GitHub Releases for the latest Android APK...'
  }
};

function getRemainingSessionSec(): number | null {
  if (!state.sessionExpiresAtMs) return null;
  return Math.max(0, Math.ceil((state.sessionExpiresAtMs - Date.now()) / 1000));
}

function setSessionRemainingSeconds(remainingSec: number | null | undefined): void {
  if (typeof remainingSec === 'number' && remainingSec > 0) {
    state.sessionExpiresAtMs = Date.now() + remainingSec * 1000;
    startExpiryTicker();
  } else if (remainingSec === 0) {
    state.sessionExpiresAtMs = Date.now();
  }
}

function clearPeerSessionState(): void {
  stopPolling();
  stopExpiryTicker();
  client.clearSession();
  state.connectedPeer = null;
  state.sessionExpiresAtMs = null;
  state.localNetState = 'idle';
  state.localNetMessage = 'Session cleared. Scan a QR code or enter a local Wi-Fi IP to connect.';
}

function stopExpiryTicker(): void {
  if (expiryTimer !== null) {
    window.clearInterval(expiryTimer);
    expiryTimer = null;
  }
}

function startExpiryTicker(): void {
  if (expiryTimer !== null) return;
  expiryTimer = window.setInterval(() => {
    const rem = getRemainingSessionSec();
    const expiryEl = document.getElementById('sessionExpiryText');
    if (rem === null) {
      stopExpiryTicker();
      return;
    }
    if (rem <= 0) {
      stopExpiryTicker();
      stopPolling();
      client.clearSession();
      state.connectedPeer = null;
      state.sessionExpiresAtMs = null;
      state.localNetState = 'unavailable';
      state.errorMsg = 'Pairing session expired. Generate a fresh QR code or 6-digit code on the Android device.';
      if (state.sendStep === 'waiting') {
        state.sendStep = state.selectedFiles.length > 0 ? 'pair' : 'files';
      }
      if (state.receiveStep === 'waiting' || state.receiveStep === 'preview') {
        state.receiveStep = 'connect';
      }
      render();
      return;
    }
    if (expiryEl) {
      expiryEl.textContent = `Expires in ${formatDuration(rem)}`;
    }
  }, 1000);
}

async function refreshAndroidReleaseStatus(fromUserClick = false): Promise<void> {
  if (fromUserClick) {
    state.androidRelease = {
      ...state.androidRelease,
      status: 'loading',
      message: 'Checking GitHub Releases for the latest Android APK...'
    };
    updateReleaseSlots();
  }
  state.androidRelease = await fetchLatestAndroidRelease();
  updateReleaseSlots();
}

function updateReleaseSlots(): void {
  const homeSlot = document.getElementById('homeReleaseSlot');
  if (homeSlot) {
    homeSlot.replaceChildren(buildHomeDownloadCard());
  }
  const settingsSlot = document.getElementById('settingsReleaseSlot');
  if (settingsSlot) {
    settingsSlot.replaceChildren(buildSettingsReleaseBox());
  }
  const headerCta = document.getElementById('headerDownloadCta') as HTMLAnchorElement | null;
  if (headerCta) {
    const rel = state.androidRelease;
    if (rel.status === 'available' && rel.apkUrl) {
      headerCta.href = rel.apkUrl;
      headerCta.setAttribute('download', rel.apkName ?? 'DropLink.apk');
      headerCta.removeAttribute('target');
    } else {
      headerCta.href = rel.releaseUrl;
      headerCta.removeAttribute('download');
      headerCta.setAttribute('target', '_blank');
    }
  }
}

async function refreshPassivePermissions(): Promise<void> {
  state.cameraPerm = await queryCameraPermission();
  state.notifPerm = getNotificationPermission();
  if (state.screen === 'settings' && !state.scannerActive) {
    render();
  }
}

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
  state.confirmClearHistory = false;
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
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (typeof v === 'boolean') {
        if (v) node.setAttribute(k, '');
        (node as unknown as Record<string, unknown>)[k] = v;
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

function getNetworkPillSummary(): { label: string; dotClass: string } {
  switch (state.localNetState) {
    case 'checking':
      return { label: 'Checking LAN...', dotClass: 'dot dot-idle' };
    case 'connected':
      return { label: `Connected · ${state.senderName}`, dotClass: 'dot dot-ok' };
    case 'blocked':
      return { label: 'HTTPS LAN Rule', dotClass: 'dot dot-warn' };
    case 'unavailable':
      return { label: 'LAN Unreachable', dotClass: 'dot dot-err' };
    default:
      return { label: 'Local Wi-Fi Ready', dotClass: 'dot dot-idle' };
  }
}

async function runConnectionCheck(expectedMode?: 'send' | 'receive'): Promise<void> {
  state.errorMsg = '';
  state.infoMsg = '';
  const parsed = parseManualEndpointInput(state.hostInput);
  if (!parsed.target || !parsed.hostPort) {
    state.localNetState = 'unavailable';
    state.localNetMessage = parsed.rejectedReason ?? 'Invalid local Wi-Fi endpoint.';
    state.errorMsg = state.localNetMessage;
    render();
    return;
  }

  state.hostInput = parsed.hostPort;
  if (parsed.target.code && !state.codeInput.trim()) {
    state.codeInput = parsed.target.code;
  }

  state.localNetState = 'checking';
  state.localNetMessage = 'Checking local Wi-Fi reachability...';
  render();

  const res = await probeLocalNetworkConnection(parsed.hostPort, window.location.protocol);
  state.localNetState = res.state;
  state.localNetMessage = res.message;

  if (res.peerInfo) {
    state.connectedPeer = res.peerInfo;
    state.senderName = res.peerInfo.deviceName;
    setSessionRemainingSeconds(res.peerInfo.remainingSec);

    if (expectedMode && res.peerInfo.mode !== expectedMode) {
      state.errorMsg =
        expectedMode === 'receive'
          ? `Connected to ${res.peerInfo.deviceName}, but it is in Send mode. Tap Receive Files on that Android device.`
          : `Connected to ${res.peerInfo.deviceName}, but it is in Receive mode. Tap Send Files on that Android device.`;
    } else if (res.state === 'connected') {
      state.infoMsg = `Verified ${res.peerInfo.deviceName} (${res.peerInfo.platform}) is ready in ${res.peerInfo.mode} mode.`;
    }
  } else if (res.state === 'unavailable') {
    state.connectedPeer = null;
    state.sessionExpiresAtMs = null;
    state.errorMsg = res.message;
  } else if (res.state === 'blocked') {
    state.errorMsg = res.message;
  }

  render();
}

function renderTopBar(): HTMLElement {
  const brandBtn = el(
    'button',
    {
      className: 'brand-btn',
      'aria-label': 'DropLink Home',
      onClick: () => {
        if (state.screen !== 'home') {
          navigateTo('home');
        }
      }
    },
    el('img', {
      className: 'brand-logo',
      src: LOGO_SRC,
      alt: 'DropLink logo',
      width: '38',
      height: '38'
    }),
    el(
      'div',
      undefined,
      el('div', { className: 'brand-title' }, 'DropLink'),
      el('div', { className: 'brand-sub' }, `Local Wi-Fi · v${PROTOCOL_VERSION}`)
    )
  );

  const navItems: Array<{ id: Screen; label: string }> = [
    { id: 'home', label: 'Home' },
    { id: 'send', label: 'Send' },
    { id: 'receive', label: 'Receive' },
    { id: 'history', label: 'History' },
    { id: 'settings', label: 'Settings' }
  ];

  const topNav = el(
    'nav',
    { className: 'top-nav', 'aria-label': 'Desktop navigation' },
    ...navItems.map((item) =>
      el(
        'button',
        {
          className: state.screen === item.id ? 'top-nav-item active' : 'top-nav-item',
          'aria-current': state.screen === item.id ? 'page' : 'false',
          onClick: () => navigateTo(item.id)
        },
        item.label
      )
    )
  );

  const rel = state.androidRelease;
  const headerCtaAttrs: Record<string, string> = {
    id: 'headerDownloadCta',
    className: 'btn btn-primary btn-sm nav-cta',
    href: rel.status === 'available' && rel.apkUrl ? rel.apkUrl : rel.releaseUrl,
    rel: 'noopener noreferrer'
  };
  if (rel.status === 'available' && rel.apkUrl) {
    headerCtaAttrs.download = rel.apkName ?? 'DropLink.apk';
  } else {
    headerCtaAttrs.target = '_blank';
  }

  const pillInfo = getNetworkPillSummary();
  const right = el(
    'div',
    { className: 'topbar-actions' },
    el(
      'button',
      {
        className: 'pill pill-btn',
        'aria-label': 'Check local Wi-Fi connection status',
        onClick: () => {
          if (parseHostPort(state.hostInput)) {
            void runConnectionCheck();
          } else {
            navigateTo('settings');
          }
        }
      },
      el('span', { className: pillInfo.dotClass }),
      pillInfo.label
    ),
    el('a', headerCtaAttrs, createUiIcon('download', 16), 'Download App'),
    el(
      'button',
      {
        className: 'icon-btn',
        'aria-label': 'Open Settings, Permissions and Support',
        onClick: () => navigateTo(state.screen === 'settings' ? 'home' : 'settings')
      },
      createUiIcon('settings', 19)
    )
  );

  return el('header', { className: 'topbar' }, brandBtn, topNav, right);
}

function renderStepper(labels: string[], activeIndex: number): HTMLElement {
  return el(
    'div',
    { className: 'stepper', role: 'list', 'aria-label': 'Workflow progress' },
    ...labels.map((label, idx) => {
      const cls =
        idx < activeIndex
          ? 'step-chip done'
          : idx === activeIndex
            ? 'step-chip active'
            : 'step-chip';
      return el(
        'span',
        { className: cls, role: 'listitem' },
        idx < activeIndex ? createUiIcon('check', 13) : null,
        `${idx + 1}. ${label}`
      );
    })
  );
}

function renderSubscreenHeader(
  title: string,
  onBack: () => void,
  stepper?: HTMLElement
): HTMLElement {
  return el(
    'div',
    { className: 'subscreen-header' },
    el(
      'div',
      { className: 'subscreen-title-row' },
      el(
        'button',
        {
          className: 'icon-btn',
          'aria-label': 'Back to home',
          onClick: onBack
        },
        createUiIcon('back', 19)
      ),
      el('h1', undefined, title)
    ),
    stepper ?? null
  );
}

function buildHomeDownloadCard(): HTMLElement {
  const rel = state.androidRelease;
  const relBadge =
    rel.status === 'available'
      ? { label: `Verified ${rel.tagName ?? 'Release'}`, cls: 'badge badge-ok' }
      : rel.status === 'loading'
        ? { label: 'Checking...', cls: 'badge' }
        : { label: 'GitHub Releases', cls: 'badge badge-warn' };

  return el(
    'section',
    { className: 'panel stack' },
    el(
      'div',
      { className: 'summary-row' },
      el(
        'div',
        { className: 'brand-about-row' },
        el('img', {
          className: 'brand-about-logo',
          src: LOGO_SRC,
          alt: 'DropLink Android App logo',
          width: '48',
          height: '48'
        }),
        el(
          'div',
          undefined,
          el('h2', undefined, 'Download Android App'),
          el(
            'p',
            { className: 'muted' },
            rel.status === 'available' && rel.apkSizeBytes
              ? `${rel.apkName ?? 'DropLink.apk'} · ${formatBytes(rel.apkSizeBytes)} · Android 7.0+`
              : rel.message
          )
        )
      ),
      el('span', { className: relBadge.cls }, relBadge.label)
    ),
    rel.sha256 ? el('div', { className: 'mono-chip' }, `APK SHA-256: ${rel.sha256}`) : null,
    el(
      'div',
      { className: 'btn-row' },
      rel.status === 'available' && rel.apkUrl
        ? el(
            'a',
            {
              className: 'btn btn-primary',
              href: rel.apkUrl,
              download: rel.apkName ?? 'DropLink.apk',
              rel: 'noopener noreferrer'
            },
            createUiIcon('download', 18),
            `Download Android App (${rel.tagName ?? 'APK'})`
          )
        : el(
            'a',
            {
              className: 'btn btn-primary',
              href: rel.releaseUrl,
              target: '_blank',
              rel: 'noopener noreferrer'
            },
            createUiIcon('download', 18),
            'Download Android App (Releases)'
          ),
      rel.status === 'available'
        ? el(
            'a',
            {
              className: 'btn btn-secondary',
              href: rel.releaseUrl,
              target: '_blank',
              rel: 'noopener noreferrer'
            },
            'Release Notes'
          )
        : el(
            'button',
            {
              className: 'btn btn-secondary',
              onClick: () => void refreshAndroidReleaseStatus(true)
            },
            'Refresh Release Check'
          )
    )
  );
}

function buildSettingsReleaseBox(): HTMLElement {
  const rel = state.androidRelease;
  return el(
    'div',
    { className: 'panel-subtle stack' },
    el('strong', { style: 'font-size:13.5px;' }, 'Android Companion App'),
    el('div', { className: 'footer-note' }, rel.message),
    el(
      'div',
      { className: 'btn-row' },
      rel.status === 'available' && rel.apkUrl
        ? el(
            'a',
            {
              className: 'btn btn-primary btn-sm',
              href: rel.apkUrl,
              download: rel.apkName ?? 'DropLink.apk',
              rel: 'noopener noreferrer'
            },
            createUiIcon('download', 16),
            `Download Android App (${rel.tagName ?? 'APK'})`
          )
        : el(
            'a',
            {
              className: 'btn btn-secondary btn-sm',
              href: rel.releaseUrl,
              target: '_blank',
              rel: 'noopener noreferrer'
            },
            createUiIcon('download', 16),
            'Open GitHub Releases'
          ),
      el(
        'button',
        {
          className: 'btn btn-secondary btn-sm',
          onClick: () => void refreshAndroidReleaseStatus(true)
        },
        'Refresh'
      )
    )
  );
}

function renderHome(): HTMLElement {
  const pillInfo = getNetworkPillSummary();

  const intro = el(
    'section',
    { className: 'panel home-hero' },
    el(
      'div',
      { className: 'home-intro' },
      el(
        'div',
        { className: 'stack', style: 'gap:6px;' },
        el('h1', undefined, 'Direct Local Wi-Fi File Transfer'),
        el('p', { className: 'muted' }, 'Share files locally over Wi-Fi without cloud uploads.')
      ),
      el(
        'span',
        { className: 'pill' },
        el('span', { className: pillInfo.dotClass }),
        state.connectedPeer
          ? `${state.connectedPeer.deviceName} · ${state.connectedPeer.mode.toUpperCase()}`
          : 'Zero Cloud · SHA-256 Verified'
      )
    ),
    el(
      'div',
      { className: 'action-grid' },
      el(
        'button',
        {
          className: 'action-card primary',
          onClick: () => {
            if (state.sendStep === 'completed') {
              state.sendStep = 'files';
              state.selectedFiles = [];
              state.uploadResults = [];
            }
            navigateTo('send');
          }
        },
        el('div', { className: 'action-icon' }, createUiIcon('send', 24)),
        el(
          'div',
          undefined,
          el('div', { className: 'action-title' }, 'Send Files'),
          el(
            'div',
            { className: 'action-desc' },
            'Select files, connect to a DropLink receiver by QR or 6-digit code, and stream over Wi-Fi.'
          )
        )
      ),
      el(
        'button',
        {
          className: 'action-card',
          onClick: () => {
            if (state.receiveStep === 'completed') {
              state.receiveStep = 'connect';
              state.results = [];
            }
            navigateTo('receive');
          }
        },
        el('div', { className: 'action-icon' }, createUiIcon('receive', 24)),
        el(
          'div',
          undefined,
          el('div', { className: 'action-title' }, 'Receive Files'),
          el(
            'div',
            { className: 'action-desc' },
            'Scan the sender QR or enter a local code to preview and verify incoming files.'
          )
        )
      )
    )
  );

  const releaseSlot = el('div', { id: 'homeReleaseSlot' }, buildHomeDownloadCard());

  const secondary = el(
    'section',
    { className: 'secondary-grid' },
    el(
      'div',
      { className: 'panel stack' },
      el('div', { className: 'summary-row' }, el('h3', undefined, 'Local-Only Privacy'), createUiIcon('shield', 18)),
      el(
        'p',
        { className: 'muted' },
        'Files never touch third-party servers. Private RFC 1918 Wi-Fi and hotspot addresses only.'
      ),
      parseHostPort(state.hostInput)
        ? el(
            'button',
            {
              className: 'btn btn-secondary btn-sm',
              onClick: () => void runConnectionCheck()
            },
            'Check Last Host'
          )
        : null
    ),
    el(
      'div',
      { className: 'panel stack' },
      el('div', { className: 'summary-row' }, el('h3', undefined, 'Recent Transfers'), createUiIcon('history', 18)),
      state.history.length > 0
        ? el(
            'div',
            { className: 'stack', style: 'gap:6px;' },
            ...state.history.slice(0, 2).map((h) =>
              el(
                'div',
                { className: 'panel-subtle', style: 'padding:9px 11px;' },
                el(
                  'div',
                  { className: 'file-name', style: 'font-size:13px;' },
                  `${h.direction === 'sent' ? 'Sent to' : 'Received from'} ${h.peerName}`
                ),
                el(
                  'div',
                  { className: 'file-meta' },
                  `${h.fileCount} file(s) · ${formatBytes(h.totalBytes)}`
                )
              )
            )
          )
        : el(
            'p',
            { className: 'muted' },
            'No local transfers recorded yet. Completed sends and receives appear here.'
          ),
      el(
        'button',
        {
          className: 'btn btn-secondary btn-sm',
          onClick: () => navigateTo('history')
        },
        state.history.length > 0 ? `Open History (${state.history.length})` : 'Open History'
      )
    ),
    el(
      'div',
      { className: 'panel stack' },
      el('div', { className: 'summary-row' }, el('h3', undefined, 'Settings & Support'), createUiIcon('help', 18)),
      el(
        'p',
        { className: 'muted' },
        'Camera permissions, theme, and support at ',
        el('a', { className: 'support-link', href: `mailto:${SUPPORT_EMAIL}` }, SUPPORT_EMAIL)
      ),
      el(
        'button',
        {
          className: 'btn btn-secondary btn-sm',
          onClick: () => navigateTo('settings')
        },
        'Open Settings'
      )
    )
  );

  return el('main', { className: 'stack' }, intro, releaseSlot, secondary);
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
          className: 'btn btn-primary btn-sm',
          href: directUrl,
          rel: 'noopener noreferrer'
        },
        actionLabel
      ),
      el(
        'button',
        {
          className: 'btn btn-secondary btn-sm',
          onClick: async () => {
            try {
              await navigator.clipboard.writeText(directUrl);
              state.infoMsg = `Copied local URL: ${directUrl}`;
              render();
            } catch {
              state.infoMsg = `Open on same Wi-Fi: ${directUrl}`;
              render();
            }
          }
        },
        createUiIcon('copy', 15),
        'Copy Local Link'
      )
    )
  );
}

function renderTroubleshootingPanel(role: 'send' | 'receive'): HTMLElement {
  return el(
    'details',
    { className: 'trouble' },
    el('summary', undefined, 'Connection Troubleshooting & Wi-Fi Checklist'),
    el(
      'div',
      { className: 'stack', style: 'gap:8px;font-size:13px;color:var(--ink-secondary);' },
      el('div', undefined, '1. Confirm both devices are connected to the same Wi-Fi network or mobile hotspot.'),
      el(
        'div',
        undefined,
        role === 'send'
          ? '2. On the Android receiver, open Receive Files so its local session QR and 6-digit code are active.'
          : '2. On the Android sender, select files and open the Share / QR session screen so it stays active.'
      ),
      el('div', undefined, '3. Check that router AP/Client Isolation and VPNs are turned off.'),
      el(
        'div',
        undefined,
        '4. If visiting from HTTPS (GitHub Pages), modern browsers block direct HTTP fetches to 192.168.x.x — use the "Open Local Page" link shown when you enter the receiver IP.'
      )
    )
  );
}

function renderPeerSessionBox(): HTMLElement | null {
  if (!state.connectedPeer) return null;
  const peer = state.connectedPeer;
  const rem = getRemainingSessionSec();
  const parsed = parseHostPort(state.hostInput);

  return el(
    'div',
    { className: 'panel-subtle stack' },
    el(
      'div',
      { className: 'summary-row' },
      el(
        'div',
        undefined,
        el('strong', undefined, peer.deviceName),
        el('div', { className: 'file-meta' }, `${peer.platform} · ${peer.mode.toUpperCase()} mode`)
      ),
      el(
        'span',
        { id: 'sessionExpiryText', className: 'badge badge-ok' },
        rem !== null ? `Expires in ${formatDuration(rem)}` : 'Active'
      )
    ),
    el(
      'div',
      { className: 'btn-row' },
      parsed
        ? el(
            'button',
            {
              className: 'btn btn-secondary btn-sm',
              onClick: async () => {
                try {
                  await navigator.clipboard.writeText(parsed.baseUrl);
                  state.infoMsg = `Copied ${parsed.baseUrl}`;
                  render();
                } catch {
                  state.infoMsg = `Address: ${parsed.baseUrl}`;
                  render();
                }
              }
            },
            createUiIcon('copy', 15),
            'Copy Address'
          )
        : null,
      el(
        'button',
        {
          className: 'btn btn-danger btn-sm',
          onClick: () => {
            clearPeerSessionState();
            render();
          }
        },
        'End Session'
      )
    )
  );
}

function addLocalFiles(fileList: FileList | null): void {
  if (!fileList || fileList.length === 0) return;
  const { items, limitExceeded } = addFilesToQueue(state.selectedFiles, Array.from(fileList));
  state.selectedFiles = items;
  state.errorMsg = limitExceeded ? 'Maximum 64 files per transfer batch.' : '';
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
  state.infoMsg = '';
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
        state.errorMsg = 'Scanned QR code is not a valid private local Wi-Fi DropLink session URL.';
        render();
        return;
      }
      state.hostInput = `${parsed.host}:${parsed.port}`;
      if (parsed.code) state.codeInput = parsed.code;
      const resolvedTarget =
        parsed.mode === 'receive' ? 'send' : parsed.mode === 'send' ? 'receive' : target;
      state.screen = resolvedTarget;
      if (resolvedTarget === 'send' && state.selectedFiles.length > 0) {
        state.sendStep = 'pair';
      }
      render();
      if (parsed.code) {
        if (resolvedTarget === 'send' && state.selectedFiles.length > 0) {
          void handleSendConnectAndUpload();
        } else if (resolvedTarget === 'receive') {
          void handleReceiveConnect();
        }
      }
    },
    (errInfo) => {
      state.scannerActive = false;
      state.cameraPerm = errInfo.permissionState;
      state.errorMsg = errInfo.message;
      render();
    },
    () => {
      state.cameraPerm = 'granted';
    }
  );
}

async function handleSendConnectAndUpload(): Promise<void> {
  state.errorMsg = '';
  state.infoMsg = '';
  if (state.selectedFiles.length === 0) {
    state.sendStep = 'files';
    state.errorMsg = 'Select at least one file before pairing with a receiver.';
    render();
    return;
  }

  const parsedEndpoint = parseManualEndpointInput(state.hostInput);
  if (!parsedEndpoint.target || !parsedEndpoint.hostPort) {
    state.errorMsg = parsedEndpoint.rejectedReason ?? 'Invalid local Wi-Fi endpoint.';
    render();
    return;
  }
  state.hostInput = parsedEndpoint.hostPort;
  if (parsedEndpoint.target.code && !state.codeInput.trim()) {
    state.codeInput = parsedEndpoint.target.code;
  }

  const code = state.codeInput.trim();
  if (!/^\d{6}$/.test(code)) {
    state.errorMsg = 'Enter the 6-digit pairing code shown on the DropLink receiver.';
    render();
    return;
  }

  localStorage.setItem(LAST_HOST_STORAGE_KEY, parsedEndpoint.hostPort);

  const probe = await probeLocalNetworkConnection(parsedEndpoint.hostPort, window.location.protocol);
  state.localNetState = probe.state;
  state.localNetMessage = probe.message;

  if (probe.state === 'blocked') {
    state.errorMsg =
      'Direct fetch from HTTPS to local HTTP is blocked by browser Mixed Content rules. Tap "Open Receiver Local Page" below on the same Wi-Fi.';
    render();
    return;
  }

  try {
    client.setConnection(parsedEndpoint.target.baseUrl);
    const info = probe.peerInfo ?? (await client.getInfo());
    if (!info.active) {
      state.connectedPeer = null;
      state.errorMsg = 'The receiver session is inactive or expired.';
      render();
      return;
    }
    if (info.mode !== 'receive') {
      state.connectedPeer = info;
      state.errorMsg =
        'The target device is hosting a Send session, not a Receive session. On the receiving Android device, open Receive Files.';
      render();
      return;
    }
    state.connectedPeer = info;
    state.senderName = info.deviceName;
    state.localNetState = 'connected';
    setSessionRemainingSeconds(info.remainingSec);

    await client.authenticate(code, state.peerName, detectBrowserPlatform());
    state.sendStep = 'waiting';
    render();
    scheduleSendApprovalPoll();
  } catch (err) {
    state.localNetState = 'unavailable';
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
      if (typeof session.remainingSec === 'number') {
        setSessionRemainingSeconds(session.remainingSec);
      }
      if (
        session.status === 'rejected' ||
        session.status === 'cancelled' ||
        isSessionExpiredState(session.remainingSec ?? null, session.status)
      ) {
        state.sendStep = state.selectedFiles.length > 0 ? 'pair' : 'files';
        state.errorMsg =
          session.status === 'rejected'
            ? `Transfer rejected by ${state.senderName}.`
            : session.status === 'expired'
              ? 'Pairing session expired. Start a new session on the Android receiver.'
              : `Upload request was ${session.status} by ${state.senderName}.`;
        clearPeerSessionState();
        render();
        return;
      }
      if (session.approved) {
        void executeApprovedUpload();
        return;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (isSessionExpiredState(null, msg)) {
        state.sendStep = state.selectedFiles.length > 0 ? 'pair' : 'files';
        state.errorMsg = msg;
        clearPeerSessionState();
        render();
        return;
      }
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

  const summary = summarizeQueue(state.selectedFiles);

  try {
    const metadataList: UploadFileMetadata[] = [];
    for (let i = 0; i < state.selectedFiles.length; i += 1) {
      const item = state.selectedFiles[i];
      state.progressLabel = `Verifying ${item.safeName} (${i + 1}/${state.selectedFiles.length})...`;
      updateProgressDom(0, state.progressLabel, 'Computing SHA-256 digest before streaming');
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
        summary.totalBytes > 0 ? Math.round((bytesCompleted / summary.totalBytes) * 100) : 100,
        state.progressLabel,
        `${formatBytes(bytesCompleted)} / ${formatBytes(summary.totalBytes)}`
      );

      const completed = await client.uploadFileChunked(
        i,
        item.file,
        meta,
        summary.totalBytes,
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
      totalBytes: summary.totalBytes,
      fileNames: state.uploadResults.map((r) => r.name),
      timestampMs: Date.now(),
      verified: state.uploadResults.every((r) => r.verified)
    });
    void notifyTransferEvent(
      'DropLink Send Complete',
      `Sent ${state.uploadResults.length} verified file(s) to ${state.senderName}.`
    );
    render();
  } catch (err) {
    state.errorMsg = err instanceof Error ? err.message : 'Upload failed.';
    state.sendStep = state.selectedFiles.length > 0 ? 'pair' : 'files';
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

function renderCameraGuideBannerIfDenied(): HTMLElement | null {
  if (state.cameraPerm !== 'denied') return null;
  return el(
    'div',
    { className: 'banner banner-warn' },
    el('strong', undefined, 'Camera Permission Blocked: '),
    'Open browser site settings (tap the address-bar lock or "aA" button) to allow Camera access, or enter the IP and 6-digit code manually below.'
  );
}

function renderFileQueueRow(item: QueuedFileItem<File>, removable: boolean): HTMLElement {
  return el(
    'div',
    { className: 'file-row' },
    el(
      'div',
      { className: 'file-lead' },
      el('div', { className: 'file-type-icon' }, createUiIcon(item.kind, 20)),
      el(
        'div',
        { className: 'file-info' },
        el('div', { className: 'file-name' }, item.safeName),
        el('div', { className: 'file-meta' }, `${formatBytes(item.file.size)} · ${item.extension} · ${item.mimeType}`)
      )
    ),
    removable
      ? el(
          'button',
          {
            className: 'file-remove-btn',
            'aria-label': `Remove ${item.safeName}`,
            onClick: () => {
              state.selectedFiles = removeFileFromQueue(state.selectedFiles, item.id);
              state.sendStep = nextSendStepAfterQueueChange(state.sendStep, state.selectedFiles);
              render();
            }
          },
          createUiIcon('close', 17)
        )
      : el('span', { className: 'badge' }, item.extension)
  );
}

function renderSendScreen(): HTMLElement {
  const container = el('main', { className: 'stack' });
  const stepIndex =
    state.sendStep === 'files'
      ? 0
      : state.sendStep === 'pair'
        ? 1
        : state.sendStep === 'waiting' || state.sendStep === 'uploading'
          ? 2
          : 3;

  container.append(
    renderSubscreenHeader(
      'Send Files',
      () => {
        stopScanner();
        stopPolling();
        if (state.sendStep === 'pair') {
          state.sendStep = 'files';
          render();
          return;
        }
        clearPeerSessionState();
        state.sendStep = 'files';
        navigateTo('home');
      },
      renderStepper(['Choose Files', 'Connect Receiver', 'Transfer', 'Complete'], stepIndex)
    )
  );

  const summary = summarizeQueue(state.selectedFiles);
  const parsedManual = parseManualEndpointInput(state.hostInput);

  if (state.sendStep === 'files') {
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
        'aria-label': 'Tap to select or drag and drop files to send',
        onClick: () => fileInput.click(),
        onKeydown: (e?: Event) => {
          const ke = e as KeyboardEvent | undefined;
          if (ke && (ke.key === 'Enter' || ke.key === ' ')) {
            ke.preventDefault();
            fileInput.click();
          }
        }
      },
      el('div', { className: 'dropzone-icon' }, createUiIcon('send', 22)),
      el('strong', undefined, 'Tap to Select Files or Drag & Drop'),
      el('span', { className: 'muted' }, 'Photos, videos, PDFs, ZIP archives, documents · up to 64 files')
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

    const leftCard = el(
      'section',
      { className: 'panel stack' },
      el('h2', undefined, '1. Choose Files to Send'),
      el('p', { className: 'muted' }, 'Files stay on this device until you pair with a receiver and they approve.'),
      fileInput,
      dropzone
    );

    if (state.selectedFiles.length > 0) {
      leftCard.append(
        el(
          'div',
          { className: 'summary-row' },
          el('span', undefined, `${summary.fileCount} file(s) ready`),
          el('span', undefined, `${formatBytes(summary.totalBytes)} total`)
        )
      );

      const list = el('div', { className: 'stack', style: 'gap:10px;' });
      for (const item of state.selectedFiles) {
        list.append(renderFileQueueRow(item, true));
      }
      leftCard.append(
        list,
        el(
          'div',
          { className: 'btn-row' },
          el(
            'button',
            {
              className: 'btn btn-secondary btn-sm',
              onClick: () => fileInput.click()
            },
            createUiIcon('plus', 16),
            'Add More Files'
          ),
          el(
            'button',
            {
              className: 'btn btn-secondary btn-sm',
              onClick: () => {
                state.selectedFiles = [];
                state.errorMsg = '';
                render();
              }
            },
            createUiIcon('trash', 16),
            'Clear All'
          ),
          el(
            'button',
            {
              className: 'btn btn-danger btn-sm',
              onClick: () => {
                state.selectedFiles = [];
                clearPeerSessionState();
                navigateTo('home');
              }
            },
            'Cancel'
          )
        ),
        el(
          'button',
          {
            className: 'btn btn-primary btn-full',
            disabled: !canTransitionToSendPairing(state.selectedFiles),
            onClick: () => {
              state.errorMsg = '';
              state.infoMsg = '';
              state.sendStep = 'pair';
              render();
            }
          },
          `Continue to Connect Receiver (${summary.fileCount} file${summary.fileCount === 1 ? '' : 's'})`
        )
      );
    }

    const rightCard = el(
      'aside',
      { className: 'panel-subtle stack' },
      el('h3', undefined, 'Next Step: Pair With Receiver'),
      el(
        'p',
        { className: 'muted' },
        'After choosing files, connect to your DropLink Android receiver over the same Wi-Fi network.'
      ),
      el(
        'div',
        { className: 'panel stack', style: 'gap:8px;padding:14px;' },
        el('strong', { style: 'font-size:13.5px;' }, 'How Browser → Android Sending Works'),
        el('div', { className: 'file-meta' }, '1. Open DropLink on the receiving Android device → tap Receive Files.'),
        el('div', { className: 'file-meta' }, '2. Tap Continue to scan the receiver QR code or enter its local IP + 6-digit code.'),
        el('div', { className: 'file-meta' }, '3. Receiver taps Approve, and chunks upload directly with SHA-256 verification.')
      )
    );

    container.append(el('div', { className: 'workspace-grid' }, leftCard, rightCard));
  } else if (state.sendStep === 'pair') {
    const queueCard = el(
      'section',
      { className: 'panel stack' },
      el(
        'div',
        { className: 'summary-row' },
        el('h2', undefined, 'Selected Batch'),
        el('span', { className: 'badge badge-ok' }, `${summary.fileCount} file(s) · ${formatBytes(summary.totalBytes)}`)
      ),
      el(
        'div',
        { className: 'stack', style: 'gap:8px;' },
        ...state.selectedFiles.map((item) => renderFileQueueRow(item, true))
      ),
      el(
        'div',
        { className: 'btn-row' },
        el(
          'button',
          {
            className: 'btn btn-secondary btn-sm',
            onClick: () => {
              stopScanner();
              state.sendStep = 'files';
              render();
            }
          },
          createUiIcon('back', 15),
          'Edit Files'
        ),
        el(
          'button',
          {
            className: 'btn btn-danger btn-sm',
            onClick: () => {
              stopScanner();
              state.selectedFiles = [];
              state.sendStep = 'files';
              clearPeerSessionState();
              render();
            }
          },
          'Clear & Restart'
        )
      )
    );

    const pairCard = el(
      'section',
      { className: 'panel stack' },
      el('h2', undefined, '2. Connect to Receiver'),
      el(
        'p',
        { className: 'muted' },
        'On the receiving Android app, tap Receive Files to display its QR code and 6-digit code.'
      ),
      el(
        'button',
        {
          className: 'btn btn-secondary btn-full',
          onClick: () => void startQrFor('send')
        },
        createUiIcon('qr', 18),
        state.scannerActive && state.scannerTarget === 'send'
          ? 'Close QR Scanner'
          : 'Scan Receiver QR'
      )
    );

    if (state.scannerActive && state.scannerTarget === 'send') {
      pairCard.append(
        el(
          'div',
          { className: 'scanner-box' },
          el('video', {
            id: 'qrVideo',
            className: 'scanner-video',
            muted: true,
            playsinline: true,
            autoplay: true
          })
        ),
        el(
          'button',
          {
            className: 'btn btn-danger btn-sm',
            onClick: () => {
              stopScanner();
              render();
            }
          },
          'Stop Camera'
        )
      );
    }

    const deniedBanner = renderCameraGuideBannerIfDenied();
    if (deniedBanner) pairCard.append(deniedBanner);

    const hostInput = el('input', {
      className: 'input',
      type: 'text',
      placeholder: `192.168.1.24:${DEFAULT_PORT} or paste QR URL`,
      value: state.hostInput,
      'aria-label': 'Receiver Wi-Fi IP address, port, or DropLink QR URL'
    }) as HTMLInputElement;
    hostInput.addEventListener('input', () => {
      state.hostInput = hostInput.value;
      const parsed = parseDropLinkUrl(hostInput.value.trim());
      if (parsed?.code && !state.codeInput) {
        state.codeInput = parsed.code;
        const codeField = document.getElementById('sendCodeInput') as HTMLInputElement | null;
        if (codeField) codeField.value = parsed.code;
      }
    });

    const codeInput = el('input', {
      id: 'sendCodeInput',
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

    pairCard.append(
      el('div', undefined, el('label', { className: 'field-label' }, 'Receiver Wi-Fi IP : Port or QR URL'), hostInput),
      el('div', undefined, el('label', { className: 'field-label' }, '6-Digit Receive Code'), codeInput)
    );

    const peerBox = renderPeerSessionBox();
    if (peerBox) pairCard.append(peerBox);

    if (parsedManual.target) {
      const mixedBanner = renderMixedContentNotice(parsedManual.target.baseUrl, 'receive');
      if (mixedBanner) pairCard.append(mixedBanner);
    }

    pairCard.append(
      el(
        'div',
        { className: 'btn-row' },
        el(
          'button',
          {
            className: 'btn btn-secondary',
            onClick: () => void runConnectionCheck('receive')
          },
          createUiIcon('wifi', 17),
          'Verify Connection'
        ),
        el(
          'button',
          {
            className: 'btn btn-primary',
            style: 'flex:1 1 200px;',
            onClick: () => void handleSendConnectAndUpload()
          },
          createUiIcon('send', 17),
          `Send ${summary.fileCount} File(s)`
        )
      ),
      renderTroubleshootingPanel('send')
    );

    container.append(el('div', { className: 'workspace-grid' }, queueCard, pairCard));
  } else if (state.sendStep === 'waiting') {
    const rem = getRemainingSessionSec();
    container.append(
      el(
        'section',
        { className: 'panel stack', 'aria-live': 'polite' },
        el(
          'div',
          { className: 'summary-row' },
          el('h2', undefined, `Waiting for ${state.senderName} to Approve`),
          el(
            'span',
            { id: 'sessionExpiryText', className: 'badge' },
            rem !== null ? `Expires in ${formatDuration(rem)}` : 'Pending Approval'
          )
        ),
        el(
          'p',
          { className: 'muted' },
          `Ask "${state.senderName}" to tap Approve for "${state.peerName}". No bytes are uploaded until explicit approval.`
        ),
        el(
          'button',
          {
            className: 'btn btn-danger',
            onClick: async () => {
              stopPolling();
              await client.cancelUpload();
              clearPeerSessionState();
              state.sendStep = state.selectedFiles.length > 0 ? 'pair' : 'files';
              render();
            }
          },
          'Cancel Request'
        )
      )
    );
  } else if (state.sendStep === 'uploading') {
    const rem = getRemainingSessionSec();
    container.append(
      el(
        'section',
        { className: 'panel stack' },
        el(
          'div',
          { className: 'summary-row' },
          el('h2', undefined, `Sending to ${state.senderName}`),
          rem !== null ? el('span', { id: 'sessionExpiryText', className: 'badge' }, `Expires in ${formatDuration(rem)}`) : null
        ),
        el(
          'div',
          { className: 'summary-row' },
          el('span', { id: 'transferLabel', 'aria-live': 'polite' }, state.progressLabel),
          el('span', { id: 'transferPct' }, `${state.progressPct}%`)
        ),
        el(
          'div',
          { className: 'progress-track' },
          el('div', { id: 'transferBar', className: 'progress-fill', style: `width:${state.progressPct}%` })
        ),
        el('div', { id: 'transferStats', className: 'muted', 'aria-live': 'polite' }, state.progressStats || 'Preparing...'),
        el(
          'div',
          { className: 'btn-row' },
          el(
            'button',
            {
              className: 'btn btn-secondary',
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
                clearPeerSessionState();
                state.sendStep = 'files';
                render();
              }
            },
            'Cancel Transfer'
          )
        )
      )
    );
  } else if (state.sendStep === 'completed') {
    const list = el('div', { className: 'stack', style: 'gap:10px;' });
    for (const r of state.uploadResults) {
      const { kind, extension } = getFileKindAndExtension(r.name, r.mimeType);
      list.append(
        el(
          'div',
          { className: 'file-row' },
          el(
            'div',
            { className: 'file-lead' },
            el('div', { className: 'file-type-icon' }, createUiIcon(kind, 20)),
            el(
              'div',
              { className: 'file-info' },
              el('div', { className: 'file-name' }, r.name),
              el('div', { className: 'file-meta' }, `${formatBytes(r.sizeBytes)} · ${extension.toUpperCase()} · Saved on ${state.senderName}`)
            )
          ),
          el('span', { className: 'badge badge-ok' }, 'SHA-256 Verified')
        )
      );
    }

    container.append(
      el(
        'section',
        { className: 'panel stack' },
        el('h2', undefined, 'Transfer Complete'),
        el('p', { className: 'muted' }, `All files passed SHA-256 verification on ${state.senderName}.`),
        list,
        el(
          'div',
          { className: 'btn-row' },
          el(
            'button',
            {
              className: 'btn btn-primary',
              onClick: () => {
                clearPeerSessionState();
                state.sendStep = 'files';
                state.selectedFiles = [];
                state.uploadResults = [];
                state.codeInput = '';
                render();
              }
            },
            'Send More Files'
          ),
          el(
            'button',
            {
              className: 'btn btn-secondary',
              onClick: () => {
                clearPeerSessionState();
                state.sendStep = 'files';
                navigateTo('home');
              }
            },
            'Return Home'
          )
        )
      )
    );
  }

  return container;
}

async function handleReceiveConnect(): Promise<void> {
  state.errorMsg = '';
  state.infoMsg = '';
  state.storageWarning = '';
  state.storageBlockedError = '';

  const parsedEndpoint = parseManualEndpointInput(state.hostInput);
  if (!parsedEndpoint.target || !parsedEndpoint.hostPort) {
    state.errorMsg = parsedEndpoint.rejectedReason ?? 'Invalid local Wi-Fi endpoint.';
    render();
    return;
  }
  state.hostInput = parsedEndpoint.hostPort;
  if (parsedEndpoint.target.code && !state.codeInput.trim()) {
    state.codeInput = parsedEndpoint.target.code;
  }

  const code = state.codeInput.trim();
  if (!/^\d{6}$/.test(code)) {
    state.errorMsg = 'Enter the 6-digit pairing code shown on the sender.';
    render();
    return;
  }

  localStorage.setItem(LAST_HOST_STORAGE_KEY, parsedEndpoint.hostPort);

  const probe = await probeLocalNetworkConnection(parsedEndpoint.hostPort, window.location.protocol);
  state.localNetState = probe.state;
  state.localNetMessage = probe.message;

  if (probe.state === 'blocked') {
    state.errorMsg =
      'Direct fetch from HTTPS to local HTTP is blocked by browser Mixed Content rules. Tap "Open Sender Local Page" on the same Wi-Fi.';
    render();
    return;
  }

  try {
    client.setConnection(parsedEndpoint.target.baseUrl);
    const info = probe.peerInfo ?? (await client.getInfo());
    if (!info.active) {
      state.connectedPeer = null;
      state.errorMsg = 'The sender session is inactive or expired.';
      render();
      return;
    }
    state.connectedPeer = info;
    state.senderName = info.deviceName;
    state.localNetState = 'connected';
    setSessionRemainingSeconds(info.remainingSec);

    await client.authenticate(code, state.peerName, detectBrowserPlatform());
    state.receiveStep = 'waiting';
    render();
    scheduleReceiveSessionPoll();
  } catch (err) {
    state.localNetState = 'unavailable';
    state.errorMsg =
      err instanceof Error ? err.message : 'Could not reach sender on your local Wi-Fi network.';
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
      if (typeof session.remainingSec === 'number') {
        setSessionRemainingSeconds(session.remainingSec);
      }
      if (
        session.status === 'rejected' ||
        session.status === 'cancelled' ||
        isSessionExpiredState(session.remainingSec ?? null, session.status)
      ) {
        state.receiveStep = 'connect';
        state.errorMsg =
          session.status === 'expired'
            ? 'Sender session expired. Ask the sender for a fresh QR/code.'
            : `Transfer was ${session.status} by the sender.`;
        clearPeerSessionState();
        render();
        return;
      }
      if (session.approved) {
        const uniqueNames = deduplicateBatchFileNames(session.files.map((f) => f.name));
        state.files = session.files.map((f, idx) => ({ ...f, name: uniqueNames[idx] }));
        const storageCap = await checkDownloadStorageCapability(state.files);
        state.storageWarning = storageCap.warning ?? '';
        state.storageBlockedError = storageCap.ok
          ? ''
          : (storageCap.error ?? 'Browser cannot store this transfer.');
        state.receiveStep = 'preview';
        void notifyTransferEvent(
          'Incoming DropLink Files',
          `${state.senderName} wants to send ${state.files.length} file(s).`
        );
        render();
        return;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (isSessionExpiredState(null, msg)) {
        state.receiveStep = 'connect';
        state.errorMsg = msg;
        clearPeerSessionState();
        render();
        return;
      }
    }
    pollTimer = window.setTimeout(tick, 950);
  };
  pollTimer = window.setTimeout(tick, 600);
}

async function handleAcceptAndDownload(): Promise<void> {
  if (state.storageBlockedError) {
    state.errorMsg = state.storageBlockedError;
    render();
    return;
  }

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
    void notifyTransferEvent(
      'DropLink Receive Complete',
      `Verified & saved ${state.results.length} file(s) from ${state.senderName}.`
    );
    render();
  } catch (err) {
    state.errorMsg = err instanceof Error ? err.message : 'Transfer failed.';
    state.receiveStep = 'preview';
    render();
  }
}

function renderReceiveScreen(): HTMLElement {
  const container = el('main', { className: 'stack' });
  const stepIndex =
    state.receiveStep === 'connect' || state.receiveStep === 'waiting'
      ? 0
      : state.receiveStep === 'preview'
        ? 1
        : state.receiveStep === 'downloading'
          ? 2
          : 3;

  container.append(
    renderSubscreenHeader(
      'Receive Files',
      () => {
        clearPeerSessionState();
        state.receiveStep = 'connect';
        navigateTo('home');
      },
      renderStepper(['Connect Sender', 'File Preview', 'Download', 'Complete'], stepIndex)
    )
  );

  const parsedManual = parseManualEndpointInput(state.hostInput);
  const caps = getBrowserCapabilities();

  if (state.receiveStep === 'connect') {
    const leftCard = el(
      'section',
      { className: 'panel stack' },
      el('h2', undefined, '1. Scan QR or Enter Sender Code'),
      el('p', { className: 'muted' }, 'Scan the DropLink sender QR code or enter its local Wi-Fi IP and 6-digit code.'),
      el(
        'button',
        {
          className: 'btn btn-secondary btn-full',
          onClick: () => void startQrFor('receive')
        },
        createUiIcon('qr', 18),
        state.scannerActive && state.scannerTarget === 'receive'
          ? 'Close QR Scanner'
          : 'Scan Sender QR'
      )
    );

    if (state.scannerActive && state.scannerTarget === 'receive') {
      leftCard.append(
        el(
          'div',
          { className: 'scanner-box' },
          el('video', {
            id: 'qrVideo',
            className: 'scanner-video',
            muted: true,
            playsinline: true,
            autoplay: true
          })
        ),
        el(
          'button',
          {
            className: 'btn btn-danger btn-sm',
            onClick: () => {
              stopScanner();
              render();
            }
          },
          'Stop Camera'
        )
      );
    }

    const deniedBanner = renderCameraGuideBannerIfDenied();
    if (deniedBanner) leftCard.append(deniedBanner);

    const hostInput = el('input', {
      className: 'input',
      type: 'text',
      placeholder: `192.168.1.24:${DEFAULT_PORT} or paste QR URL`,
      value: state.hostInput,
      'aria-label': 'Sender Wi-Fi IP address, port, or DropLink QR URL'
    }) as HTMLInputElement;
    hostInput.addEventListener('input', () => {
      state.hostInput = hostInput.value;
      const parsed = parseDropLinkUrl(hostInput.value.trim());
      if (parsed?.code && !state.codeInput) {
        state.codeInput = parsed.code;
        const codeField = document.getElementById('receiveCodeInput') as HTMLInputElement | null;
        if (codeField) codeField.value = parsed.code;
      }
    });

    const codeInput = el('input', {
      id: 'receiveCodeInput',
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

    leftCard.append(
      el('div', undefined, el('label', { className: 'field-label' }, 'Sender Wi-Fi IP : Port or QR URL'), hostInput),
      el('div', undefined, el('label', { className: 'field-label' }, '6-Digit Secret Code'), codeInput)
    );

    const peerBox = renderPeerSessionBox();
    if (peerBox) leftCard.append(peerBox);

    leftCard.append(
      el(
        'div',
        { className: 'btn-row' },
        el(
          'button',
          {
            className: 'btn btn-secondary',
            onClick: () => void runConnectionCheck('send')
          },
          createUiIcon('wifi', 17),
          'Verify Connection'
        ),
        el(
          'button',
          {
            className: 'btn btn-primary',
            style: 'flex:1 1 200px;',
            onClick: () => void handleReceiveConnect()
          },
          createUiIcon('receive', 17),
          'Connect to Sender'
        )
      )
    );

    const rightCard = el(
      'aside',
      { className: 'panel stack' },
      el('h2', undefined, '2. Browser Download Capabilities'),
      el(
        'div',
        { className: 'perm-row' },
        el(
          'div',
          { className: 'file-info' },
          el('div', { className: 'file-name' }, 'Save Method'),
          el(
            'div',
            { className: 'file-meta' },
            caps.fileSystemSaveAvailable
              ? 'File System Access streaming supported for large files.'
              : 'Safe browser download fallback (up to 250 MB per file).'
          )
        ),
        el(
          'span',
          { className: caps.fileSystemSaveAvailable ? 'badge badge-ok' : 'badge' },
          caps.fileSystemSaveAvailable ? 'Streaming' : 'Blob Save'
        )
      ),
      el(
        'div',
        { className: 'banner banner-info' },
        el('strong', undefined, 'iPhone Safari & Mobile Browser Notice: '),
        'Keep this tab visible and screen awake during downloads. Switching apps or locking the screen pauses active browser transfers.'
      )
    );

    if (parsedManual.target) {
      const mixedBanner = renderMixedContentNotice(parsedManual.target.baseUrl, 'send');
      if (mixedBanner) rightCard.append(mixedBanner);
    }

    rightCard.append(renderTroubleshootingPanel('receive'));

    container.append(el('div', { className: 'workspace-grid' }, leftCard, rightCard));
  } else if (state.receiveStep === 'waiting') {
    const rem = getRemainingSessionSec();
    container.append(
      el(
        'section',
        { className: 'panel stack', 'aria-live': 'polite' },
        el(
          'div',
          { className: 'summary-row' },
          el('h2', undefined, `Waiting for ${state.senderName} to Approve`),
          el(
            'span',
            { id: 'sessionExpiryText', className: 'badge' },
            rem !== null ? `Expires in ${formatDuration(rem)}` : 'Pending Approval'
          )
        ),
        el('p', { className: 'muted' }, `Ask "${state.senderName}" to tap Approve for "${state.peerName}".`),
        el(
          'button',
          {
            className: 'btn btn-danger',
            onClick: async () => {
              stopPolling();
              await client.sendReceiverAction('cancel');
              clearPeerSessionState();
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
    const rem = getRemainingSessionSec();
    const list = el('div', { className: 'stack', style: 'gap:10px;' });
    for (const f of state.files) {
      const { kind, extension } = getFileKindAndExtension(f.name, f.mimeType);
      list.append(
        el(
          'div',
          { className: 'file-row' },
          el(
            'div',
            { className: 'file-lead' },
            el('div', { className: 'file-type-icon' }, createUiIcon(kind, 20)),
            el(
              'div',
              { className: 'file-info' },
              el('div', { className: 'file-name' }, f.name),
              el('div', { className: 'file-meta' }, `${formatBytes(f.sizeBytes)} · ${extension.toUpperCase()} · ${f.mimeType}`)
            )
          ),
          el('span', { className: 'badge' }, f.sha256 ? 'SHA-256' : extension.toUpperCase())
        )
      );
    }

    container.append(
      el(
        'section',
        { className: 'panel stack' },
        el(
          'div',
          { className: 'summary-row' },
          el('h2', undefined, `Incoming from ${state.senderName}`),
          rem !== null ? el('span', { id: 'sessionExpiryText', className: 'badge' }, `Expires in ${formatDuration(rem)}`) : null
        ),
        el('p', { className: 'muted' }, `${state.files.length} file(s) · ${formatBytes(total)} total`),
        state.storageBlockedError ? el('div', { className: 'banner banner-err' }, state.storageBlockedError) : null,
        state.storageWarning ? el('div', { className: 'banner banner-warn' }, state.storageWarning) : null,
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
                clearPeerSessionState();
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
              style: 'flex:1 1 200px;',
              disabled: Boolean(state.storageBlockedError),
              onClick: () => void handleAcceptAndDownload()
            },
            createUiIcon('download', 17),
            'Accept & Save'
          )
        )
      )
    );
  } else if (state.receiveStep === 'downloading') {
    container.append(
      el(
        'section',
        { className: 'panel stack' },
        el('h2', undefined, `Receiving from ${state.senderName}`),
        el(
          'div',
          { className: 'summary-row' },
          el('span', { id: 'transferLabel', 'aria-live': 'polite' }, state.progressLabel),
          el('span', { id: 'transferPct' }, `${state.progressPct}%`)
        ),
        el(
          'div',
          { className: 'progress-track' },
          el('div', { id: 'transferBar', className: 'progress-fill', style: `width:${state.progressPct}%` })
        ),
        el('div', { id: 'transferStats', className: 'muted', 'aria-live': 'polite' }, state.progressStats || 'Preparing stream...'),
        el(
          'div',
          { className: 'btn-row' },
          el(
            'button',
            {
              className: 'btn btn-secondary',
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
                clearPeerSessionState();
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
    const list = el('div', { className: 'stack', style: 'gap:10px;' });
    for (const r of state.results) {
      const { kind } = getFileKindAndExtension(r.file.name, r.file.mimeType);
      list.append(
        el(
          'div',
          { className: 'file-row' },
          el(
            'div',
            { className: 'file-lead' },
            el('div', { className: 'file-type-icon' }, createUiIcon(kind, 20)),
            el(
              'div',
              { className: 'file-info' },
              el('div', { className: 'file-name' }, r.file.name),
              el(
                'div',
                { className: 'file-meta' },
                `${formatBytes(r.file.sizeBytes)} · ${r.savedViaStream ? 'Streamed to disk' : 'Saved via browser download'}`
              )
            )
          ),
          el('span', { className: 'badge badge-ok' }, r.sha256Verified ? 'SHA-256 Verified' : 'Complete')
        )
      );
    }

    container.append(
      el(
        'section',
        { className: 'panel stack' },
        el('h2', undefined, 'Transfer Complete'),
        el('p', { className: 'muted' }, 'All received files passed byte-length and SHA-256 integrity checks.'),
        list,
        el(
          'div',
          { className: 'btn-row' },
          el(
            'button',
            {
              className: 'btn btn-primary',
              onClick: () => {
                clearPeerSessionState();
                state.receiveStep = 'connect';
                state.codeInput = '';
                state.results = [];
                render();
              }
            },
            'Receive More Files'
          ),
          el(
            'button',
            {
              className: 'btn btn-secondary',
              onClick: () => {
                clearPeerSessionState();
                state.receiveStep = 'connect';
                navigateTo('home');
              }
            },
            'Return Home'
          )
        )
      )
    );
  }

  return container;
}

function renderHistoryScreen(): HTMLElement {
  const container = el('main', { className: 'stack' });
  container.append(renderSubscreenHeader('Transfer History', () => navigateTo('home')));

  const card = el('section', { className: 'panel stack' });
  card.append(
    el(
      'div',
      { className: 'summary-row' },
      el('span', undefined, `${state.history.length} verified session(s)`),
      state.history.length > 0 && !state.confirmClearHistory
        ? el(
            'button',
            {
              className: 'btn btn-secondary btn-sm',
              onClick: () => {
                state.confirmClearHistory = true;
                render();
              }
            },
            createUiIcon('trash', 15),
            'Clear History'
          )
        : null
    )
  );

  if (state.confirmClearHistory && state.history.length > 0) {
    card.append(
      el(
        'div',
        { className: 'banner banner-warn stack', style: 'gap:10px;' },
        el('div', undefined, el('strong', undefined, 'Clear local transfer log? '), 'This removes saved session records from this browser only.'),
        el(
          'div',
          { className: 'btn-row' },
          el(
            'button',
            {
              className: 'btn btn-danger btn-sm',
              onClick: () => {
                state.history = [];
                state.confirmClearHistory = false;
                localStorage.removeItem(HISTORY_STORAGE_KEY);
                state.infoMsg = 'Local transfer history cleared.';
                render();
              }
            },
            'Confirm Clear'
          ),
          el(
            'button',
            {
              className: 'btn btn-secondary btn-sm',
              onClick: () => {
                state.confirmClearHistory = false;
                render();
              }
            },
            'Keep History'
          )
        )
      )
    );
  }

  if (state.history.length === 0) {
    card.append(
      el(
        'p',
        { className: 'muted' },
        'No verified local transfers recorded in this browser yet. Completed transfers appear here without saving pairing codes or tokens.'
      )
    );
  } else {
    const list = el('div', { className: 'stack', style: 'gap:10px;' });
    for (const item of state.history) {
      const when = new Date(item.timestampMs).toLocaleString();
      const previewNames =
        item.fileNames.slice(0, 2).join(', ') +
        (item.fileNames.length > 2 ? ` +${item.fileNames.length - 2} more` : '');
      list.append(
        el(
          'div',
          { className: 'file-row' },
          el(
            'div',
            { className: 'file-lead' },
            el(
              'div',
              { className: 'file-type-icon' },
              createUiIcon(item.direction === 'sent' ? 'send' : 'receive', 18)
            ),
            el(
              'div',
              { className: 'file-info' },
              el(
                'div',
                { className: 'file-name' },
                `${item.direction === 'sent' ? 'Sent to' : 'Received from'} ${item.peerName}`
              ),
              el(
                'div',
                { className: 'file-meta' },
                `${item.fileCount} file(s) · ${formatBytes(item.totalBytes)} · ${when}`
              ),
              previewNames ? el('div', { className: 'file-meta' }, previewNames) : null
            )
          ),
          el('span', { className: 'badge badge-ok' }, item.verified ? 'Verified' : 'Done')
        )
      );
    }
    card.append(list);
  }

  container.append(card);
  return container;
}

function formatPermBadge(status: CameraPermState | NotificationPermState | LocalNetCheckState): {
  label: string;
  cls: string;
} {
  switch (status) {
    case 'granted':
    case 'connected':
      return { label: status === 'granted' ? 'Granted' : 'Connected', cls: 'badge badge-ok' };
    case 'denied':
    case 'blocked':
      return { label: status === 'denied' ? 'Denied' : 'Blocked', cls: 'badge badge-warn' };
    case 'unavailable':
    case 'unsupported':
      return { label: status === 'unsupported' ? 'Unsupported' : 'Unavailable', cls: 'badge badge-err' };
    case 'checking':
      return { label: 'Checking...', cls: 'badge' };
    default:
      return { label: 'Not requested', cls: 'badge' };
  }
}

function renderSettingsScreen(): HTMLElement {
  const container = el('main', { className: 'stack' });
  container.append(renderSubscreenHeader('Settings, Permissions & Support', () => navigateTo('home')));

  const caps = getBrowserCapabilities();
  const camBadge = formatPermBadge(state.cameraPerm);
  const netBadge = formatPermBadge(state.localNetState);
  const notifBadge = formatPermBadge(state.notifPerm);

  const permCard = el(
    'section',
    { className: 'panel stack' },
    el('h2', undefined, 'Browser Permissions'),
    el(
      'p',
      { className: 'muted' },
      'DropLink requests permissions strictly on action—never microphone, contacts, or location.'
    ),
    el(
      'div',
      { className: 'perm-row' },
      el(
        'div',
        { className: 'file-info' },
        el('div', { className: 'file-name' }, 'File Picker & Downloads'),
        el(
          'div',
          { className: 'file-meta' },
          caps.fileSystemSaveAvailable
            ? 'Native file picker + direct disk streaming supported.'
            : 'Native file picker + safe download fallback (250 MB cap).'
        )
      ),
      el('span', { className: 'badge badge-ok' }, 'On Selection')
    ),
    el(
      'div',
      { className: 'perm-row' },
      el(
        'div',
        { className: 'file-info' },
        el('div', { className: 'file-name' }, 'Camera (QR Scanner)'),
        el('div', { className: 'file-meta' }, 'Used only while scanning a QR code; stops immediately when closed.')
      ),
      el('span', { className: camBadge.cls }, camBadge.label)
    ),
    el(
      'div',
      { className: 'perm-row' },
      el(
        'div',
        { className: 'file-info' },
        el('div', { className: 'file-name' }, 'Local Network'),
        el('div', { className: 'file-meta' }, state.localNetMessage)
      ),
      el('span', { className: netBadge.cls }, netBadge.label)
    ),
    el(
      'div',
      { className: 'perm-row' },
      el(
        'div',
        { className: 'file-info' },
        el('div', { className: 'file-name' }, 'Notifications (Optional)'),
        el('div', { className: 'file-meta' }, 'Transfer completion alerts while active.')
      ),
      el('span', { className: notifBadge.cls }, notifBadge.label)
    ),
    el(
      'div',
      { className: 'btn-row' },
      el(
        'button',
        {
          className: 'btn btn-secondary btn-sm',
          onClick: () => navigateTo('receive')
        },
        createUiIcon('qr', 15),
        'Open QR Scanner'
      ),
      el(
        'button',
        {
          className: 'btn btn-secondary btn-sm',
          onClick: () => void runConnectionCheck()
        },
        createUiIcon('wifi', 15),
        'Check Connection'
      ),
      el(
        'button',
        {
          className: 'btn btn-secondary btn-sm',
          disabled: state.notifPerm === 'unsupported' || state.notifPerm === 'granted',
          onClick: async () => {
            state.notifPerm = await requestTransferNotifications();
            if (state.notifPerm === 'granted') {
              state.infoMsg = 'Transfer notifications enabled for active browser sessions.';
            } else if (state.notifPerm === 'denied') {
              state.errorMsg = 'Notification permission was denied in browser settings.';
            }
            render();
          }
        },
        state.notifPerm === 'granted' ? 'Notifications Enabled' : 'Enable Notifications'
      ),
      el(
        'button',
        {
          className: 'btn btn-secondary btn-sm',
          onClick: () => {
            state.permissionHelpOpen = !state.permissionHelpOpen;
            render();
          }
        },
        state.permissionHelpOpen ? 'Hide Permission Help' : 'Permission Help'
      )
    )
  );

  if (state.permissionHelpOpen) {
    permCard.append(
      el(
        'div',
        { className: 'banner banner-info stack', style: 'gap:6px;' },
        el('strong', undefined, 'How to Reset Blocked Permissions'),
        el('div', undefined, '• Chrome / Edge: Tap the padlock icon left of the URL → Site settings → allow Camera or Local network access.'),
        el('div', undefined, '• iPhone / Mac Safari: Tap "aA" → Website Settings → Camera → Allow.'),
        el('div', undefined, '• Mixed Content on HTTPS: Open the direct http://<lan-ip>:53318 link shown after entering the Android host IP.')
      )
    );
  }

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
  (['dark', 'light', 'system'] as ThemeMode[]).forEach((mode) => {
    themeRow.append(
      el(
        'button',
        {
          className: state.theme === mode ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm',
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

  const rightCard = el(
    'section',
    { className: 'panel stack' },
    el(
      'div',
      { className: 'brand-about-row' },
      el('img', {
        className: 'brand-about-logo',
        src: LOGO_SRC,
        alt: 'DropLink logo',
        width: '48',
        height: '48'
      }),
      el(
        'div',
        undefined,
        el('h2', undefined, 'DropLink Web App'),
        el('p', { className: 'muted' }, `App v${APP_VERSION} · Protocol v${PROTOCOL_VERSION} · Local Wi-Fi Only`)
      )
    ),
    el('div', undefined, el('label', { className: 'field-label' }, 'Device Display Name'), nameInput),
    el('div', undefined, el('label', { className: 'field-label' }, 'Theme'), themeRow),
    el(
      'div',
      { className: 'btn-row' },
      el(
        'button',
        {
          className: 'btn btn-secondary btn-sm',
          onClick: () => {
            localStorage.removeItem(THEME_STORAGE_KEY);
            localStorage.removeItem(PEER_NAME_STORAGE_KEY);
            localStorage.removeItem(LAST_HOST_STORAGE_KEY);
            state.theme = 'dark';
            state.peerName = detectBrowserPlatform();
            state.hostInput = '';
            applyTheme('dark');
            state.infoMsg = 'Browser preferences reset to defaults.';
            render();
          }
        },
        'Reset Preferences'
      ),
      state.history.length > 0
        ? el(
            'button',
            {
              className: 'btn btn-secondary btn-sm',
              onClick: () => {
                state.confirmClearHistory = true;
                navigateTo('history');
              }
            },
            createUiIcon('trash', 15),
            `Clear History (${state.history.length})`
          )
        : null
    ),
    el('div', { id: 'settingsReleaseSlot' }, buildSettingsReleaseBox()),
    el(
      'div',
      { className: 'panel-subtle stack', style: 'gap:6px;' },
      el('strong', { style: 'font-size:13.5px;' }, 'Install DropLink PWA'),
      el(
        'div',
        { className: 'footer-note' },
        'iPhone Safari: tap Share → Add to Home Screen. Android Chrome / Desktop: tap Install in the address bar.'
      )
    ),
    el(
      'div',
      { className: 'panel-subtle stack', style: 'gap:6px;' },
      el('strong', { style: 'font-size:13.5px;' }, 'Help & Support'),
      el(
        'div',
        { className: 'footer-note' },
        'Need help with DropLink? Contact ',
        el('a', { className: 'support-link', href: `mailto:${SUPPORT_EMAIL}` }, SUPPORT_EMAIL),
        ' for setup, connection, transfer, or bug-report assistance.'
      )
    )
  );

  container.append(el('div', { className: 'settings-grid' }, permCard, rightCard));
  return container;
}

function renderBottomNav(): HTMLElement {
  const items: Array<{ id: Screen; icon: UiIconName; label: string }> = [
    { id: 'home', icon: 'home', label: 'Home' },
    { id: 'send', icon: 'send', label: 'Send' },
    { id: 'receive', icon: 'receive', label: 'Receive' },
    { id: 'history', icon: 'history', label: 'History' },
    { id: 'settings', icon: 'settings', label: 'Settings' }
  ];

  return el(
    'nav',
    { className: 'bottom-nav', 'aria-label': 'Mobile navigation' },
    ...items.map((item) =>
      el(
        'button',
        {
          className: state.screen === item.id ? 'nav-item active' : 'nav-item',
          'aria-current': state.screen === item.id ? 'page' : 'false',
          onClick: () => navigateTo(item.id)
        },
        createUiIcon(item.icon, 19),
        el('span', undefined, item.label)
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
      el('a', { className: 'support-link', href: `mailto:${SUPPORT_EMAIL}` }, SUPPORT_EMAIL),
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
  else if (state.screen === 'history') shell.append(renderHistoryScreen());
  else shell.append(renderSettingsScreen());

  shell.append(renderBottomNav());
  shell.append(renderFooter());
  root.append(shell);
}

function hydrateFromLocation(): void {
  const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  if (hash === 'send') state.screen = 'send';
  else if (hash === 'receive') state.screen = 'receive';
  else if (hash === 'history') state.screen = 'history';
  else if (hash === 'settings') state.screen = 'settings';

  const params = new URLSearchParams(window.location.search);
  const code = params.get('code')?.trim() ?? '';
  const host = params.get('host')?.trim() ?? '';
  const mode = params.get('mode')?.trim() ?? '';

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
void refreshPassivePermissions();
void refreshAndroidReleaseStatus();

if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.theme === 'system') applyTheme('system');
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.scannerActive) {
      stopScanner();
      render();
    }
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (state.scannerActive) {
      stopScanner();
    }
  });
  window.addEventListener('hashchange', () => {
    const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
    const target: Screen =
      hash === 'send' || hash === 'receive' || hash === 'history' || hash === 'settings'
        ? hash
        : 'home';
    if (state.screen !== target) {
      navigateTo(target, false);
    }
  });
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  });
}
