// =========================================================================
// Jadwal Harian v1.1 — Vanilla JS + Firestore v10 CDN + Capacitor 8 + OTA
// =========================================================================
// SDK dibundel lokal (npm run vendor): tidak ada kode remote, app tetap jalan offline.
import {
  initializeApp,
  initializeAuth,
  indexedDBLocalPersistence,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  getFirestore,
  collection,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  query,
  orderBy,
  onSnapshot,
  Timestamp,
  serverTimestamp,
} from './vendor/firebase.js';

// -------------------------------------------------------------------------
// 1. KONFIGURASI FIREBASE & OTA UPDATE
// -------------------------------------------------------------------------
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyA3eHStI86gnyOFfHxlw9YKsoJ7ZWgOYXg',
  authDomain: 'jadwal-harian-aceff.firebaseapp.com',
  projectId: 'jadwal-harian-aceff',
  storageBucket: 'jadwal-harian-aceff.firebasestorage.app',
  messagingSenderId: '527097511112',
  appId: '1:527097511112:web:3e246862d34de9a914b9fd',
};

const CURRENT_VERSION = '1.2.3';
const VERSION_CHECK_URL =
  'https://raw.githubusercontent.com/fazstudio/jadwal-harian/main/version.json';

const COLLECTION_NAME = 'schedules';
const CHANNEL_ID = 'jadwal-harian-reminder-v2';
const ACTION_TYPE_ID = 'JADWAL_ESCALATION';
const ESCALATION_COUNT = 5; // +0j, +1j, +2j, +3j, +4j
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_INT32 = 2147483647;

// Storage keys
const STORAGE_CACHE_KEY = 'jadwal_harian_cache_v2';
const STORAGE_OUTBOX_KEY = 'jadwal_harian_outbox_v2';
const STORAGE_LAST_UPDATE_CHECK_KEY = 'jadwal_harian_last_update_check_v1';

// Metadata kategori, prioritas, dan pengulangan
const CATEGORY_META = {
  sekolah: { label: 'Sekolah/TKJ', cls: 'cat-sekolah' },
  multimedia: { label: 'Multimedia/Event', cls: 'cat-multimedia' },
  project: { label: 'Project/Coding', cls: 'cat-project' },
  pribadi: { label: 'Pribadi', cls: 'cat-pribadi' },
};

const PRIORITY_META = {
  high: { label: 'Tinggi', cls: 'prio-high', rank: 0 },
  medium: { label: 'Sedang', cls: 'prio-medium', rank: 1 },
  low: { label: 'Rendah', cls: 'prio-low', rank: 2 },
};

const RECURRENCE_META = {
  none: { label: 'Sekali' },
  daily: { label: 'Harian' },
  weekly: { label: 'Mingguan' },
};

// -------------------------------------------------------------------------
// 2. AKSES PLUGIN NATIVE CAPACITOR (Tanpa bundler)
// -------------------------------------------------------------------------
const CapacitorBridge = window.Capacitor || null;
const LocalNotifications = CapacitorBridge?.Plugins?.LocalNotifications || null;
const CapacitorUpdater = CapacitorBridge?.Plugins?.CapacitorUpdater || null;
const isNativePlatform = Boolean(CapacitorBridge?.isNativePlatform?.());
const hasLocalNotifPlugin = Boolean(isNativePlatform && LocalNotifications);
const hasUpdaterPlugin = Boolean(isNativePlatform && CapacitorUpdater);

// -------------------------------------------------------------------------
// 3. STATE APLIKASI
// -------------------------------------------------------------------------
let db = null;
let unsubscribeSnapshot = null;
let schedules = [];
let outbox = [];
let isResyncingPendingNotifications = false;
let pendingNotificationResyncRequested = false;

let activeView = 'home'; // 'home' | 'calendar' | 'settings'
let activeTabFilter = 'today'; // 'today' | 'upcoming' | 'pending' | 'done'
let activeCategoryFilter = 'all';
let searchQuery = '';

let editingScheduleId = null;
let draftCategory = 'sekolah';
let draftPriority = 'medium';
let draftRecurrence = 'none';
let draftSubtasks = [];

let pendingDeleteId = null;
let pendingSnoozeId = null;
let pendingUpdateInfo = null;
let isUpdatingNow = false;
let isSyncingOutbox = false;

let isFirebaseReady = false;
let isFirestoreConnected = false;
let localNotificationsReady = false;
let notifPermissionState = 'unknown';
let exactAlarmState = 'unknown';

// Calendar state
const nowInit = new Date();
let calViewYear = nowInit.getFullYear();
let calViewMonth = nowInit.getMonth();
let selectedCalDateKey = toDateKey(nowInit);

let toastTimer = null;

// -------------------------------------------------------------------------
// 4. REFERENSI DOM
// -------------------------------------------------------------------------
const el = {
  headerTitle: document.getElementById('headerTitle'),
  currentDateText: document.getElementById('currentDateText'),
  connStatusChip: document.getElementById('connStatusChip'),
  connStatusDot: document.getElementById('connStatusDot'),
  connStatusLabel: document.getElementById('connStatusLabel'),

  configBanner: document.getElementById('configBanner'),
  offlineBanner: document.getElementById('offlineBanner'),
  offlineBannerDesc: document.getElementById('offlineBannerDesc'),
  notifBanner: document.getElementById('notifBanner'),
  exactAlarmBanner: document.getElementById('exactAlarmBanner'),
  grantNotifBtn: document.getElementById('grantNotifBtn'),
  grantExactAlarmBtn: document.getElementById('grantExactAlarmBtn'),

  // Views
  viewHome: document.getElementById('viewHome'),
  viewCalendar: document.getElementById('viewCalendar'),
  viewSettings: document.getElementById('viewSettings'),
  navItems: document.querySelectorAll('.bottom-nav .nav-item'),
  fabAddBtn: document.getElementById('fabAddBtn'),

  // Home stats & spotlight
  statToday: document.getElementById('statToday'),
  statTodaySub: document.getElementById('statTodaySub'),
  statPending: document.getElementById('statPending'),
  statPendingSub: document.getElementById('statPendingSub'),
  statDone: document.getElementById('statDone'),
  statCards: document.querySelectorAll('[data-stat-tab]'),
  nextUpCard: document.getElementById('nextUpCard'),

  // Search & filters
  searchInput: document.getElementById('searchInput'),
  searchClearBtn: document.getElementById('searchClearBtn'),
  catFilterChips: document.querySelectorAll('[data-cat-filter]'),
  filterTabs: document.querySelectorAll('.filter-tab'),
  countToday: document.getElementById('countToday'),
  countUpcoming: document.getElementById('countUpcoming'),
  countPending: document.getElementById('countPending'),
  countDone: document.getElementById('countDone'),
  listSectionTitle: document.getElementById('listSectionTitle'),
  scheduleList: document.getElementById('scheduleList'),

  // Calendar
  calPrevBtn: document.getElementById('calPrevBtn'),
  calNextBtn: document.getElementById('calNextBtn'),
  calTodayBtn: document.getElementById('calTodayBtn'),
  calMonthLabel: document.getElementById('calMonthLabel'),
  calendarGrid: document.getElementById('calendarGrid'),
  calSelectedDateTitle: document.getElementById('calSelectedDateTitle'),
  calAddForDateBtn: document.getElementById('calAddForDateBtn'),
  calendarScheduleList: document.getElementById('calendarScheduleList'),

  // Settings
  settingsAppVersion: document.getElementById('settingsAppVersion'),
  settingsRuntimeMode: document.getElementById('settingsRuntimeMode'),
  settingsUpdateStatus: document.getElementById('settingsUpdateStatus'),
  manualCheckUpdateBtn: document.getElementById('manualCheckUpdateBtn'),
  settingsNotifStatus: document.getElementById('settingsNotifStatus'),
  settingsAlarmStatus: document.getElementById('settingsAlarmStatus'),
  settingsNotifBtn: document.getElementById('settingsNotifBtn'),
  settingsAlarmBtn: document.getElementById('settingsAlarmBtn'),
  testNotifBtn: document.getElementById('testNotifBtn'),
  settingsCacheCount: document.getElementById('settingsCacheCount'),
  settingsOutboxCount: document.getElementById('settingsOutboxCount'),
  settingsNetworkState: document.getElementById('settingsNetworkState'),
  forceSyncBtn: document.getElementById('forceSyncBtn'),

  // Schedule bottom sheet modal
  scheduleModal: document.getElementById('scheduleModal'),
  scheduleModalTitle: document.getElementById('scheduleModalTitle'),
  closeScheduleModalBtn: document.getElementById('closeScheduleModalBtn'),
  cancelScheduleBtn: document.getElementById('cancelScheduleBtn'),
  scheduleForm: document.getElementById('scheduleForm'),
  titleInput: document.getElementById('titleInput'),
  scheduledAtInput: document.getElementById('scheduledAtInput'),
  presetBtns: document.querySelectorAll('[data-preset]'),
  categoryPicker: document.getElementById('categoryPicker'),
  priorityPicker: document.getElementById('priorityPicker'),
  recurrencePicker: document.getElementById('recurrencePicker'),
  subtaskInput: document.getElementById('subtaskInput'),
  addSubtaskBtn: document.getElementById('addSubtaskBtn'),
  draftSubtaskList: document.getElementById('draftSubtaskList'),
  notesInput: document.getElementById('notesInput'),
  submitBtn: document.getElementById('submitBtn'),

  // Snooze modal
  snoozeModal: document.getElementById('snoozeModal'),
  snoozeModalTitle: document.getElementById('snoozeModalTitle'),
  snoozeChoiceBtns: document.querySelectorAll('[data-snooze-min]'),
  cancelSnoozeBtn: document.getElementById('cancelSnoozeBtn'),

  // Delete modal
  deleteModal: document.getElementById('deleteModal'),
  deleteModalTitle: document.getElementById('deleteModalTitle'),
  deleteModalDesc: document.getElementById('deleteModalDesc'),
  cancelDeleteBtn: document.getElementById('cancelDeleteBtn'),
  confirmDeleteBtn: document.getElementById('confirmDeleteBtn'),

  // OTA Update modal
  updateModal: document.getElementById('updateModal'),
  updateModalTitle: document.getElementById('updateModalTitle'),
  updateCurrentVer: document.getElementById('updateCurrentVer'),
  updateNewVer: document.getElementById('updateNewVer'),
  updateNotesText: document.getElementById('updateNotesText'),
  updateProgressWrap: document.getElementById('updateProgressWrap'),
  updateProgressLabel: document.getElementById('updateProgressLabel'),
  updateProgressPercent: document.getElementById('updateProgressPercent'),
  updateProgressFill: document.getElementById('updateProgressFill'),
  updateErrorBox: document.getElementById('updateErrorBox'),
  updateModalActions: document.getElementById('updateModalActions'),
  laterUpdateBtn: document.getElementById('laterUpdateBtn'),
  confirmUpdateBtn: document.getElementById('confirmUpdateBtn'),

  toast: document.getElementById('toast'),

  loginModal: document.getElementById('loginModal'),
  loginForm: document.getElementById('loginForm'),
  loginEmail: document.getElementById('loginEmail'),
  loginPassword: document.getElementById('loginPassword'),
  loginError: document.getElementById('loginError'),
};

// -------------------------------------------------------------------------
// 5. UTILITAS UMUM, KEAMANAN XSS, & FORMATTER TANGGAL
// -------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isFirebaseConfigured() {
  const { apiKey, projectId, appId } = FIREBASE_CONFIG;
  if (!apiKey || !projectId || !appId) return false;
  return (
    !apiKey.startsWith('YOUR_') &&
    !projectId.startsWith('YOUR_') &&
    !appId.startsWith('YOUR_')
  );
}

// Object.hasOwn: nilai seperti "constructor" tidak boleh lolos lewat prototype.
function normalizeCategory(value) {
  return Object.hasOwn(CATEGORY_META, value) ? value : 'pribadi';
}

function normalizePriority(value) {
  return Object.hasOwn(PRIORITY_META, value) ? value : 'medium';
}

function normalizeRecurrence(value) {
  return Object.hasOwn(RECURRENCE_META, value) ? value : 'none';
}

function normalizeSubtasks(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((item, idx) => {
      if (typeof item === 'string') {
        return { id: `st_${idx}_${Date.now()}`, text: item.trim(), done: false };
      }
      const text = String(item?.text || '').trim();
      if (!text) return null;
      return {
        id: String(item?.id || `st_${idx}_${Math.random().toString(36).slice(2, 7)}`),
        text: text.slice(0, 100),
        done: Boolean(item?.done),
      };
    })
    .filter(Boolean)
    .slice(0, 30);
}

function getScheduleDate(item) {
  if (!item?.scheduledAt) return null;
  if (item.scheduledAt instanceof Date) return item.scheduledAt;
  if (typeof item.scheduledAt.toDate === 'function') {
    return item.scheduledAt.toDate();
  }
  const parsed = new Date(item.scheduledAt);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function toDateKey(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function isSameDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function isTodayDate(date) {
  return date ? isSameDay(date, new Date()) : false;
}

function startOfDay(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function toDatetimeLocalValue(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDateHeader(date = new Date()) {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(date);
  } catch {
    return date.toLocaleDateString();
  }
}

function formatMonthYear(year, month) {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      month: 'long',
      year: 'numeric',
    }).format(new Date(year, month, 1));
  } catch {
    return `${month + 1}/${year}`;
  }
}

function formatSelectedDateTitle(dateKey) {
  const parts = dateKey.split('-').map(Number);
  if (parts.length !== 3) return dateKey;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  if (isTodayDate(d)) {
    return `Hari Ini • ${d.getDate()} ${new Intl.DateTimeFormat('id-ID', { month: 'short' }).format(d)}`;
  }
  try {
    return new Intl.DateTimeFormat('id-ID', {
      weekday: 'short',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(d);
  } catch {
    return dateKey;
  }
}

function formatScheduleDateTime(date) {
  if (!date) return 'Waktu tidak valid';
  try {
    const datePart = isTodayDate(date)
      ? 'Hari ini'
      : new Intl.DateTimeFormat('id-ID', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
        }).format(date);
    const timePart = new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
    return `${datePart} • ${timePart}`;
  } catch {
    return date.toLocaleString();
  }
}

function formatRelativeTime(date, isAck) {
  if (!date) return { label: '-', cls: '' };
  if (isAck) return { label: 'Selesai', cls: '' };

  const diffMs = date.getTime() - Date.now();
  const absMin = Math.round(Math.abs(diffMs) / 60000);

  if (absMin < 1) return { label: 'Sekarang', cls: 'overdue' };
  if (diffMs > 0) {
    if (absMin < 60) return { label: `${absMin}m lagi`, cls: 'upcoming' };
    const hours = Math.floor(absMin / 60);
    const mins = absMin % 60;
    if (hours < 24) {
      return {
        label: mins > 0 ? `${hours}j ${mins}m lagi` : `${hours} jam lagi`,
        cls: 'upcoming',
      };
    }
    return { label: `${Math.floor(hours / 24)} hari lagi`, cls: '' };
  }
  if (absMin < 60) return { label: `Terlewat ${absMin}m`, cls: 'overdue' };
  const hours = Math.floor(absMin / 60);
  if (hours < 24) return { label: `Terlewat ${hours}j`, cls: 'overdue' };
  return { label: `Terlewat ${Math.floor(hours / 24)}h`, cls: 'overdue' };
}

function generateNotifIds(count = ESCALATION_COUNT) {
  const used = new Set();
  for (const item of schedules) {
    if (Array.isArray(item.notifIds)) {
      for (const id of item.notifIds) used.add(Number(id));
    }
  }
  const ids = [];
  const randomBuf = new Uint32Array(1);
  while (ids.length < count) {
    crypto.getRandomValues(randomBuf);
    const candidate = (randomBuf[0] % (MAX_INT32 - 1000)) + 1000;
    if (!used.has(candidate)) {
      used.add(candidate);
      ids.push(candidate);
    }
  }
  return ids;
}

function compareSemver(remote, local) {
  const parse = (v) =>
    String(v || '0.0.0')
      .replace(/^v/i, '')
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const a = parse(remote);
  const b = parse(local);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function showToast(message, type = 'default') {
  if (!el.toast) return;
  clearTimeout(toastTimer);
  el.toast.textContent = message;
  el.toast.className = 'toast';
  if (type === 'success') el.toast.classList.add('is-success');
  if (type === 'error') el.toast.classList.add('is-error');
  toastTimer = setTimeout(() => {
    el.toast.classList.add('hidden');
  }, 3200);
}

function setConnectionStatus(label, dotState = '') {
  el.connStatusLabel.textContent = label;
  el.connStatusDot.className = 'status-dot';
  if (dotState) el.connStatusDot.classList.add(dotState);
}

function sortSchedulesList(list) {
  return [...list].sort((a, b) => {
    const aAck = a.status === 'ACK';
    const bAck = b.status === 'ACK';
    if (aAck !== bAck) return aAck ? 1 : -1;

    const aTime = getScheduleDate(a)?.getTime() ?? 0;
    const bTime = getScheduleDate(b)?.getTime() ?? 0;
    if (aTime !== bTime) return aAck ? bTime - aTime : aTime - bTime;

    const aPrio = PRIORITY_META[normalizePriority(a.priority)].rank;
    const bPrio = PRIORITY_META[normalizePriority(b.priority)].rank;
    return aPrio - bPrio;
  });
}

// -------------------------------------------------------------------------
// 6. CACHE OFFLINE (localStorage) & ANTREAN SINKRONISASI (OUTBOX)
// -------------------------------------------------------------------------

function serializeScheduleForCache(item) {
  const d = getScheduleDate(item);
  return {
    id: item.id,
    title: String(item.title || ''),
    scheduledAt: d ? d.toISOString() : null,
    status: item.status === 'ACK' ? 'ACK' : 'PENDING',
    notifIds: Array.isArray(item.notifIds) ? item.notifIds : [],
    category: normalizeCategory(item.category),
    priority: normalizePriority(item.priority),
    recurrence: normalizeRecurrence(item.recurrence),
    subtasks: normalizeSubtasks(item.subtasks),
    notes: String(item.notes || ''),
    snoozeCount: Number(item.snoozeCount || 0),
    pendingSync: Boolean(item.pendingSync),
    isLocalOnly: Boolean(item.isLocalOnly),
    parentId: item.parentId ? String(item.parentId) : null,
    createdAt: item.createdAt && typeof item.createdAt === 'string'
      ? item.createdAt
      : new Date().toISOString(),
  };
}

function saveCache() {
  try {
    const payload = schedules.map(serializeScheduleForCache);
    localStorage.setItem(STORAGE_CACHE_KEY, JSON.stringify(payload));
  } catch (err) {
    console.warn('Gagal menyimpan cache lokal:', err);
  }
  updateSettingsInfo();
}

function loadCache() {
  try {
    const raw = localStorage.getItem(STORAGE_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => ({
      ...item,
      scheduledAt: item.scheduledAt ? new Date(item.scheduledAt) : null,
      category: normalizeCategory(item.category),
      priority: normalizePriority(item.priority),
      recurrence: normalizeRecurrence(item.recurrence),
      subtasks: normalizeSubtasks(item.subtasks),
    }));
  } catch {
    return [];
  }
}

function loadOutbox() {
  try {
    const raw = localStorage.getItem(STORAGE_OUTBOX_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveOutbox() {
  try {
    localStorage.setItem(STORAGE_OUTBOX_KEY, JSON.stringify(outbox));
  } catch (err) {
    console.warn('Gagal menyimpan outbox offline:', err);
  }
  updateOfflineBanner();
  updateSettingsInfo();
}

function enqueueOutbox(action) {
  outbox.push({
    ...action,
    queuedAt: Date.now(),
  });
  saveOutbox();
}

function updateOfflineBanner() {
  const isOffline = !navigator.onLine;
  const shouldShow = isOffline || outbox.length > 0;
  el.offlineBanner.classList.toggle('hidden', !shouldShow);

  if (isOffline) {
    el.offlineBannerDesc.textContent =
      outbox.length > 0
        ? `Anda sedang offline. ${outbox.length} perubahan menunggu sinkronisasi otomatis saat sinyal kembali.`
        : 'Menampilkan data cache lokal. Jadwal tetap bisa dibaca & diubah tanpa internet.';
  } else if (outbox.length > 0) {
    el.offlineBannerDesc.textContent =
      `Menyinkronkan ${outbox.length} perubahan offline ke Firestore...`;
  }
}

async function flushOutbox() {
  if (isSyncingOutbox || !isFirebaseReady || !db || !navigator.onLine || outbox.length === 0) {
    return;
  }

  isSyncingOutbox = true;
  const idMap = new Map(); // temp local ID -> Firestore doc ID
  const remaining = [];
  let syncedCount = 0;

  const batchSize = outbox.length;
  for (let i = 0; i < batchSize; i++) {
    const job = outbox[i];
    const resolvedId = idMap.get(job.id) || job.id;

    try {
      if (job.type === 'create') {
        const data = job.payload;
        const docRef = await addDoc(collection(db, COLLECTION_NAME), {
          title: data.title,
          scheduledAt: Timestamp.fromDate(new Date(data.scheduledAt)),
          status: 'PENDING',
          notifIds: data.notifIds || [],
          category: normalizeCategory(data.category),
          priority: normalizePriority(data.priority),
          recurrence: normalizeRecurrence(data.recurrence),
          subtasks: normalizeSubtasks(data.subtasks),
          notes: String(data.notes || ''),
          snoozeCount: Number(data.snoozeCount || 0),
          ...(data.parentId ? { parentId: idMap.get(data.parentId) || data.parentId } : {}),
          createdAt: serverTimestamp(),
        });
        if (job.tempId) {
          idMap.set(job.tempId, docRef.id);
        }
        syncedCount++;
      } else if (job.type === 'update') {
        if (String(resolvedId).startsWith('local_')) {
          remaining.push(job);
          continue;
        }
        const patch = { ...job.payload, updatedAt: serverTimestamp() };
        if (patch.scheduledAt) {
          patch.scheduledAt = Timestamp.fromDate(new Date(patch.scheduledAt));
        }
        if (patch.ackedAt === '__SERVER_TIME__') {
          patch.ackedAt = serverTimestamp();
        }
        if (patch.snoozedAt === '__SERVER_TIME__') {
          patch.snoozedAt = serverTimestamp();
        }
        await updateDoc(doc(db, COLLECTION_NAME, resolvedId), patch);
        syncedCount++;
      } else if (job.type === 'delete') {
        if (!String(resolvedId).startsWith('local_')) {
          await deleteDoc(doc(db, COLLECTION_NAME, resolvedId));
        }
        syncedCount++;
      }
    } catch (err) {
      console.warn('Gagal memproses antrean outbox:', job.type, err);
      // not-found / invalid-argument tidak akan pernah berhasil: jangan diulang.
      if (err?.code !== 'not-found' && err?.code !== 'invalid-argument') {
        remaining.push(job);
      }
    }
  }

  outbox = [...remaining, ...outbox.slice(batchSize)];
  saveOutbox();
  isSyncingOutbox = false;

  if (syncedCount > 0) {
    showToast(`${syncedCount} perubahan offline berhasil disinkronkan.`, 'success');
  }
}

// -------------------------------------------------------------------------
// 7. SISTEM OTA LIVE UPDATE (@capgo/capacitor-updater)
// -------------------------------------------------------------------------

const BUNDLE_URL_RULES = {
  'raw.githubusercontent.com': '/fazstudio/jadwal-harian/',
  'github.com': '/fazstudio/jadwal-harian/',
  'objects.githubusercontent.com': '/',
};

function isAllowedBundleUrl(value) {
  try {
    const u = new URL(value); // menormalkan "../"
    const prefix = Object.hasOwn(BUNDLE_URL_RULES, u.hostname)
      ? BUNDLE_URL_RULES[u.hostname]
      : null;
    return (
      u.protocol === 'https:' &&
      prefix !== null &&
      u.port === '' &&
      u.username === '' &&
      u.password === '' &&
      !u.pathname.includes('%') &&
      u.pathname.startsWith(prefix) &&
      (u.pathname.endsWith('.zip.enc') || u.pathname.endsWith('_encrypted.zip'))
    );
  } catch {
    return false;
  }
}

// Mengembalikan objek bersih, atau melempar error bila manifest tidak layak.
function parseUpdateManifest(remote) {
  const version = String(remote?.version || '').trim();
  const url = String(remote?.url || '').trim();
  const checksum = String(remote?.checksum || '').trim();
  const sessionKey = String(remote?.sessionKey || '').trim();
  if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)) {
    throw new Error(`Versi tidak valid: ${version}`);
  }
  if (!isAllowedBundleUrl(url)) {
    throw new Error(`URL bundle di luar repo resmi: ${url}`);
  }
  if (
    !/^[A-Fa-f0-9]{64}$/.test(checksum) &&
    !/^[A-Za-z0-9+/=]{44,2048}$/.test(checksum)
  ) {
    throw new Error('Checksum tidak valid (wajib SHA-256 64 hex atau >=44 base64)');
  }
  if (!sessionKey || sessionKey.length > 2048) {
    throw new Error('sessionKey tidak valid');
  }
  return { version, url, checksum, sessionKey, notes: String(remote?.notes || '').slice(0, 1000) };
}

function setUpdateStatusText(text) {
  if (el.settingsUpdateStatus) {
    el.settingsUpdateStatus.textContent = text;
  }
}

function notifyUpdaterReady() {
  if (!hasUpdaterPlugin || typeof CapacitorUpdater.notifyAppReady !== 'function') {
    return;
  }
  try {
    CapacitorUpdater.notifyAppReady();
  } catch (err) {
    console.warn('CapacitorUpdater.notifyAppReady gagal:', err);
  }
}

/**
 * Mengecek pembaruan dari file version.json dengan cache-busting ?t=Date.now().
 * Jika HP offline, langsung dilewati dengan aman tanpa error/crash.
 */
async function checkForAppUpdate({ manual = false } = {}) {
  if (!navigator.onLine) {
    setUpdateStatusText('Offline (dilewati)');
    if (manual) {
      showToast('Tidak ada koneksi internet untuk mengecek pembaruan.', 'error');
    }
    return;
  }

  const fetchUrl = `${VERSION_CHECK_URL}?t=${Date.now()}`;

  if (manual) {
    el.manualCheckUpdateBtn.disabled = true;
    setUpdateStatusText('Mengecek...');
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(fetchUrl, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const update = parseUpdateManifest(await response.json());
    const remoteVersion = update.version;

    const timeLabel = new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date());
    localStorage.setItem(STORAGE_LAST_UPDATE_CHECK_KEY, `${timeLabel} • v${remoteVersion}`);

    if (compareSemver(remoteVersion, CURRENT_VERSION) > 0) {
      setUpdateStatusText(`Tersedia v${remoteVersion}`);
      openUpdateModal({
        ...update,
        notes: update.notes || `Versi v${remoteVersion} siap diunduh.`,
      });
    } else {
      setUpdateStatusText(`Terbaru (${timeLabel})`);
      if (manual) {
        showToast(`Aplikasi sudah di versi terbaru (v${CURRENT_VERSION}).`, 'success');
      }
    }
  } catch (err) {
    console.warn('Cek update OTA dilewati:', err?.message || err);
    setUpdateStatusText(manual ? 'Gagal mengecek' : 'Dilewati (jaringan)');
    if (manual) {
      showToast(`Gagal mengecek update: ${err?.message || 'jaringan'}`, 'error');
    }
  } finally {
    clearTimeout(timeoutId);
    if (manual) {
      el.manualCheckUpdateBtn.disabled = false;
    }
  }
}

function openUpdateModal(info) {
  pendingUpdateInfo = info;
  isUpdatingNow = false;
  el.updateCurrentVer.textContent = `v${CURRENT_VERSION}`;
  el.updateNewVer.textContent = `v${info.version}`;
  el.updateNotesText.textContent = info.notes || '';
  el.updateProgressWrap.classList.add('hidden');
  el.updateProgressFill.style.width = '0%';
  el.updateProgressPercent.textContent = '0%';
  el.updateProgressLabel.textContent = 'Mengunduh pembaruan...';
  el.updateErrorBox.classList.add('hidden');
  el.updateErrorBox.textContent = '';
  el.updateModalActions.classList.remove('hidden');
  el.laterUpdateBtn.disabled = false;
  el.confirmUpdateBtn.disabled = false;
  el.confirmUpdateBtn.textContent = 'OK, Update Sekarang';
  el.updateModal.classList.remove('hidden');
}

function closeUpdateModal() {
  if (isUpdatingNow) return;
  el.updateModal.classList.add('hidden');
}

async function performOtaUpdate() {
  if (!pendingUpdateInfo || isUpdatingNow) return;

  isUpdatingNow = true;
  el.laterUpdateBtn.disabled = true;
  el.confirmUpdateBtn.disabled = true;
  el.updateErrorBox.classList.add('hidden');
  el.updateProgressWrap.classList.remove('hidden');
  el.updateProgressLabel.textContent = 'Menyiapkan unduhan...';
  el.updateProgressPercent.textContent = '0%';
  el.updateProgressFill.style.width = '4%';

  let progressListener = null;

  try {
    if (!hasUpdaterPlugin) {
      // Fallback informatif jika dibuka di browser biasa (non-APK)
      el.updateProgressLabel.textContent = 'Mode Web Preview (simulasi)...';
      for (let pct = 20; pct <= 100; pct += 20) {
        await new Promise((r) => setTimeout(r, 180));
        el.updateProgressPercent.textContent = `${pct}%`;
        el.updateProgressFill.style.width = `${pct}%`;
      }
      isUpdatingNow = false;
      el.updateModal.classList.add('hidden');
      showToast('OTA Live Update aktif penuh di APK Android.', 'default');
      return;
    }

    if (typeof CapacitorUpdater.addListener === 'function') {
      progressListener = await CapacitorUpdater.addListener('download', (info) => {
        const pct = Math.max(0, Math.min(100, Math.round(Number(info?.percent || 0))));
        el.updateProgressLabel.textContent = 'Mengunduh paket pembaruan...';
        el.updateProgressPercent.textContent = `${pct}%`;
        el.updateProgressFill.style.width = `${pct}%`;
      });
    }

    const bundle = await CapacitorUpdater.download({
      url: pendingUpdateInfo.url,
      version: pendingUpdateInfo.version,
      // Diverifikasi di native; file korup/diubah ditolak sebelum bisa di-set().
      checksum: pendingUpdateInfo.checksum,
      sessionKey: pendingUpdateInfo.sessionKey,
    });
    if (!bundle?.id || bundle.status === 'error') {
      throw new Error(`Bundle gagal diverifikasi (status: ${bundle?.status || 'no-id'})`);
    }

    el.updateProgressLabel.textContent = 'Menerapkan & memuat ulang...';
    el.updateProgressPercent.textContent = '100%';
    el.updateProgressFill.style.width = '100%';

    await CapacitorUpdater.set({ id: bundle.id });

  } catch (err) {
    console.error('OTA update gagal:', err);
    isUpdatingNow = false;
    el.laterUpdateBtn.disabled = false;
    el.confirmUpdateBtn.disabled = false;
    el.confirmUpdateBtn.textContent = 'Coba Lagi';
    el.updateErrorBox.textContent = `Gagal mengunduh/menerapkan pembaruan: ${err?.message || 'periksa koneksi & file .zip.enc'}`;
    el.updateErrorBox.classList.remove('hidden');
  } finally {
    if (progressListener && typeof progressListener.remove === 'function') {
      try {
        await progressListener.remove();
      } catch {
        // Abaikan error cleanup listener
      }
    }
  }
}

// -------------------------------------------------------------------------
// 8. NOTIFIKASI LOKAL ANDROID (Eskalasi 5x + Snooze Action)
// -------------------------------------------------------------------------

async function setupLocalNotifications() {
  if (!hasLocalNotifPlugin) {
    el.notifBanner.classList.add('hidden');
    el.exactAlarmBanner.classList.add('hidden');
    updatePermissionUI();
    return;
  }

  try {
    await LocalNotifications.createChannel({
      id: CHANNEL_ID,
      name: 'Pengingat Jadwal Harian',
      description: 'Notifikasi eskalasi tiap 1 jam (maks 5x) dan snooze cepat.',
      importance: 5,
      visibility: 1,
      vibration: true,
    });
  } catch (err) {
    console.warn('Gagal membuat channel notifikasi:', err);
  }

  try {
    await LocalNotifications.registerActionTypes({
      types: [
        {
          id: ACTION_TYPE_ID,
          actions: [
            { id: 'ack', title: 'OK (Selesai)' },
            { id: 'snooze_15', title: '+15 Menit' },
            { id: 'snooze_30', title: '+30 Menit' },
          ],
        },
      ],
    });
  } catch (err) {
    console.warn('Gagal mendaftarkan action type:', err);
  }

  try {
    await LocalNotifications.addListener(
      'localNotificationActionPerformed',
      async (event) => {
        const extra = event?.notification?.extra || {};
        if (!extra.scheduleId) return;
        if (event.actionId === 'ack') {
          await acknowledgeSchedule(extra.scheduleId, extra.notifIds);
        } else if (event.actionId === 'snooze_15') {
          await snoozeSchedule(extra.scheduleId, 15, extra.notifIds);
        } else if (event.actionId === 'snooze_30') {
          await snoozeSchedule(extra.scheduleId, 30, extra.notifIds);
        }
      }
    );
  } catch (err) {
    console.warn('Gagal mendaftarkan listener aksi notifikasi:', err);
  }

  await requestNotificationPermission();
  await checkExactAlarmPermission();
  localNotificationsReady = true;
}

async function requestNotificationPermission() {
  if (!hasLocalNotifPlugin) {
    showToast('Izin notifikasi native hanya aktif di APK Android.', 'default');
    return;
  }
  try {
    const res = await LocalNotifications.requestPermissions();
    notifPermissionState = res?.display || 'denied';
    el.notifBanner.classList.toggle('hidden', notifPermissionState === 'granted');
    if (notifPermissionState === 'granted') {
      await checkExactAlarmPermission();
    }
  } catch (err) {
    console.error('Error meminta izin notifikasi:', err);
    el.notifBanner.classList.remove('hidden');
  }
  updatePermissionUI();
}

async function checkExactAlarmPermission() {
  if (
    !hasLocalNotifPlugin ||
    typeof LocalNotifications.checkExactNotificationSetting !== 'function'
  ) {
    el.exactAlarmBanner.classList.add('hidden');
    exactAlarmState = hasLocalNotifPlugin ? 'unknown' : 'web';
    updatePermissionUI();
    return;
  }
  try {
    const status = await LocalNotifications.checkExactNotificationSetting();
    exactAlarmState = status?.exact_alarm || 'denied';
    el.exactAlarmBanner.classList.toggle('hidden', exactAlarmState === 'granted');
  } catch {
    el.exactAlarmBanner.classList.add('hidden');
  }
  updatePermissionUI();
}

async function openExactAlarmSettings() {
  if (
    !hasLocalNotifPlugin ||
    typeof LocalNotifications.changeExactNotificationSetting !== 'function'
  ) {
    showToast('Pengaturan exact alarm hanya tersedia di APK Android 12+.', 'default');
    return;
  }
  try {
    const status = await LocalNotifications.changeExactNotificationSetting();
    exactAlarmState = status?.exact_alarm || 'denied';
    el.exactAlarmBanner.classList.toggle('hidden', exactAlarmState === 'granted');
    if (exactAlarmState === 'granted') {
      showToast('Izin alarm tepat waktu aktif.', 'success');
    }
  } catch {
    showToast('Buka Pengaturan Aplikasi > Alarm & pengingat secara manual.', 'error');
  }
  updatePermissionUI();
}

function updatePermissionUI() {
  if (!hasLocalNotifPlugin) {
    el.settingsNotifStatus.textContent = 'Web Preview';
    el.settingsNotifStatus.className = 'pill-status info';
    el.settingsAlarmStatus.textContent = 'Khusus Android 12+';
    el.settingsAlarmStatus.className = 'pill-status info';
    return;
  }

  if (notifPermissionState === 'granted') {
    el.settingsNotifStatus.textContent = 'Aktif';
    el.settingsNotifStatus.className = 'pill-status ok';
  } else {
    el.settingsNotifStatus.textContent = 'Belum Aktif';
    el.settingsNotifStatus.className = 'pill-status warn';
  }

  if (exactAlarmState === 'granted') {
    el.settingsAlarmStatus.textContent = 'Aktif';
    el.settingsAlarmStatus.className = 'pill-status ok';
  } else {
    el.settingsAlarmStatus.textContent = 'Nonaktif';
    el.settingsAlarmStatus.className = 'pill-status warn';
  }
}

async function scheduleEscalationNotifications({ scheduleId, title, baseDate, notifIds }) {
  if (!hasLocalNotifPlugin) return { scheduledCount: 0, mode: 'web' };

  const now = Date.now();
  const notifications = [];

  for (let i = 0; i < ESCALATION_COUNT; i++) {
    let fireTime = baseDate.getTime() + i * HOUR_MS;
    if (i === 0 && fireTime <= now && fireTime >= now - 60 * 1000) {
      fireTime = now + 5000;
    }
    if (fireTime <= now) continue;

    const attempt = i + 1;
    const bodyText =
      i === 0
        ? `Saatnya kegiatan: ${title}. Tekan OK jika selesai atau Snooze untuk tunda.`
        : `Pengingat ke-${attempt}/${ESCALATION_COUNT} (+${i} jam): ${title}.`;

    notifications.push({
      id: notifIds[i],
      title: i === 0 ? `Jadwal: ${title}` : `Pengingat #${attempt}: ${title}`,
      body: bodyText,
      channelId: CHANNEL_ID,
      actionTypeId: ACTION_TYPE_ID,
      schedule: { at: new Date(fireTime), allowWhileIdle: true },
      extra: { scheduleId, notifIds, attempt },
    });
  }

  if (notifications.length === 0 && baseDate.getTime() <= now) {
    notifications.push({
      id: notifIds[0],
      title: `Jadwal terlewat: ${title}`,
      body: `Jadwal ${title} sudah terlewat. Segera periksa kembali.`,
      channelId: CHANNEL_ID,
      actionTypeId: ACTION_TYPE_ID,
      schedule: { at: new Date(now + 10_000), allowWhileIdle: true },
      extra: { scheduleId, notifIds, attempt: ESCALATION_COUNT, overdue: true },
    });
  }

  if (notifications.length === 0) return { scheduledCount: 0, mode: 'native' };
  const perm = await LocalNotifications.checkPermissions();
  if (perm?.display !== 'granted') {
    throw new Error(`Izin notifikasi belum diberikan (status: ${perm?.display || 'unknown'}).`);
  }
  await LocalNotifications.schedule({ notifications });
  return { scheduledCount: notifications.length, mode: 'native' };
}

async function scheduleTestNotification() {
  if (!hasLocalNotifPlugin) {
    throw new Error('Tes notifikasi lokal hanya tersedia di APK Android.');
  }

  const perm = await LocalNotifications.checkPermissions();
  if (perm?.display !== 'granted') {
    throw new Error(`Izin notifikasi belum diberikan (status: ${perm?.display || 'unknown'}).`);
  }

  await LocalNotifications.schedule({
    notifications: [
      {
        id: generateNotifIds(1)[0],
        title: 'Tes Notifikasi',
        body: 'Ini notifikasi uji coba dari Jadwal Harian.',
        channelId: CHANNEL_ID,
        schedule: { at: new Date(Date.now() + 5000), allowWhileIdle: true },
      },
    ],
  });
}

async function resyncPendingNotifications() {
  if (!isNativePlatform || !hasLocalNotifPlugin) return;
  if (isResyncingPendingNotifications) {
    pendingNotificationResyncRequested = true;
    return;
  }

  isResyncingPendingNotifications = true;
  try {
    do {
      pendingNotificationResyncRequested = false;
      const pendingSchedules = schedules.filter((item) => item.status === 'PENDING');
      for (const item of pendingSchedules) {
        try {
          const baseDate = getScheduleDate(item);
          if (!baseDate) {
            throw new Error('Waktu jadwal tidak valid.');
          }

          let notifIds = item.notifIds;
          if (
            !Array.isArray(notifIds) ||
            notifIds.length !== ESCALATION_COUNT ||
            !notifIds.every((id) => Number.isInteger(Number(id)) && Number(id) > 0)
          ) {
            notifIds = generateNotifIds(ESCALATION_COUNT);
            item.notifIds = notifIds;
            saveCache();
          }

          await cancelScheduleNotifications(notifIds);
          await scheduleEscalationNotifications({
            scheduleId: item.id,
            title: item.title,
            baseDate,
            notifIds,
          });
        } catch (err) {
          console.error(`Gagal memulihkan notifikasi jadwal ${item.id}:`, err);
        }
      }
    } while (pendingNotificationResyncRequested);
  } finally {
    isResyncingPendingNotifications = false;
  }
}

async function cancelScheduleNotifications(notifIds) {
  if (!hasLocalNotifPlugin || !Array.isArray(notifIds) || notifIds.length === 0) return;
  const valid = notifIds
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0 && id <= MAX_INT32)
    .map((id) => ({ id }));
  if (valid.length === 0) return;
  try {
    await LocalNotifications.cancel({ notifications: valid });
  } catch (err) {
    console.warn('Sebagian notifikasi gagal dibatalkan:', err);
  }
}

// -------------------------------------------------------------------------
// 9. FIRESTORE + FALLBACK OFFLINE
// -------------------------------------------------------------------------

function initFirebase() {
  if (!isFirebaseConfigured()) {
    el.configBanner.classList.remove('hidden');
    setConnectionStatus('Mode Lokal', 'warn');
    renderAll();
    return;
  }

  try {
    const app = initializeApp(FIREBASE_CONFIG);
    db = getFirestore(app);
    const auth = initializeAuth(app, { persistence: indexedDBLocalPersistence });
    bindLoginForm(auth);
    el.configBanner.classList.add('hidden');
    setConnectionStatus(navigator.onLine ? 'Menyambung' : 'Offline • Cache', 'warn');
    onAuthStateChanged(auth, (user) => {
      el.loginModal.classList.toggle('hidden', Boolean(user));
      // Semua tulis online & flushOutbox bergantung pada flag ini.
      isFirebaseReady = Boolean(user);
      if (user) {
        subscribeToSchedules();
        flushOutbox();
      } else if (unsubscribeSnapshot) {
        unsubscribeSnapshot();
        unsubscribeSnapshot = null;
      }
    });
  } catch (err) {
    console.error('Gagal inisialisasi Firebase:', err);
    setConnectionStatus('Offline • Cache', 'warn');
    renderAll();
  }
}

function bindLoginForm(auth) {
  el.loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    el.loginError.textContent = '';
    try {
      await signInWithEmailAndPassword(auth, el.loginEmail.value.trim(), el.loginPassword.value);
      el.loginPassword.value = '';
    } catch {
      el.loginError.textContent = 'Gagal masuk. Periksa email, password, dan koneksi.';
    }
  });
}

function subscribeToSchedules() {
  if (!db || !isFirebaseReady) return;
  if (unsubscribeSnapshot) unsubscribeSnapshot();

  const q = query(collection(db, COLLECTION_NAME), orderBy('scheduledAt', 'asc'));

  unsubscribeSnapshot = onSnapshot(
    q,
    (snapshot) => {
      isFirestoreConnected = true;
      const remoteDocs = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          id: docSnap.id,
          ...data,
          category: normalizeCategory(data.category),
          priority: normalizePriority(data.priority),
          recurrence: normalizeRecurrence(data.recurrence),
          subtasks: normalizeSubtasks(data.subtasks),
          notes: String(data.notes || ''),
          snoozeCount: Number(data.snoozeCount || 0),
          pendingSync: false,
          isLocalOnly: false,
        };
      });

      // Pertahankan item lokal sementara yang belum tersinkronisasi di outbox
      const pendingLocalItems = schedules.filter(
        (s) => s.isLocalOnly && String(s.id).startsWith('local_')
      );
      schedules = sortSchedulesList([...remoteDocs, ...pendingLocalItems]);
      saveCache();
      if (isNativePlatform && localNotificationsReady) {
        void resyncPendingNotifications();
      }

      setConnectionStatus(
        navigator.onLine
          ? isNativePlatform
            ? 'Realtime • Android'
            : 'Realtime • Online'
          : 'Offline • Cache',
        navigator.onLine ? 'online' : 'warn'
      );
      renderAll();
    },
    (err) => {
      console.warn('Firestore onSnapshot error, pakai cache lokal:', err?.message);
      isFirestoreConnected = false;
      setConnectionStatus('Offline • Cache', 'warn');
      renderAll();
    }
  );
}

// -------------------------------------------------------------------------
// 10. OPERASI CRUD JADWAL (Create, Edit, ACK+Recurring, Snooze, Subtask, Delete)
// -------------------------------------------------------------------------

async function saveScheduleFromForm(event) {
  event.preventDefault();

  const title = el.titleInput.value.trim();
  const rawDate = el.scheduledAtInput.value;
  const notes = el.notesInput.value.trim().slice(0, 500);

  if (!title) {
    showToast('Judul kegiatan wajib diisi.', 'error');
    el.titleInput.focus();
    return;
  }
  if (!rawDate) {
    showToast('Waktu mulai wajib dipilih.', 'error');
    el.scheduledAtInput.focus();
    return;
  }

  const baseDate = new Date(rawDate);
  if (Number.isNaN(baseDate.getTime())) {
    showToast('Format tanggal/waktu tidak valid.', 'error');
    return;
  }

  el.submitBtn.disabled = true;

  try {
    if (editingScheduleId) {
      await updateExistingSchedule(editingScheduleId, {
        title,
        baseDate,
        category: draftCategory,
        priority: draftPriority,
        recurrence: draftRecurrence,
        subtasks: normalizeSubtasks(draftSubtasks),
        notes,
      });
    } else {
      await createNewSchedule({
        title,
        baseDate,
        category: draftCategory,
        priority: draftPriority,
        recurrence: draftRecurrence,
        subtasks: normalizeSubtasks(draftSubtasks),
        notes,
      });
    }
    closeScheduleModal();
  } finally {
    el.submitBtn.disabled = false;
  }
}

async function createNewSchedule({
  title,
  baseDate,
  category,
  priority,
  recurrence,
  subtasks,
  notes,
  parentId = null,
}) {
  const notifIds = generateNotifIds(ESCALATION_COUNT);
  const canWriteOnline = isFirebaseReady && db && navigator.onLine;

  let finalId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  let synced = false;

  if (canWriteOnline) {
    try {
      const payload = {
        title,
        scheduledAt: Timestamp.fromDate(baseDate),
        status: 'PENDING',
        notifIds,
        category: normalizeCategory(category),
        priority: normalizePriority(priority),
        recurrence: normalizeRecurrence(recurrence),
        subtasks: normalizeSubtasks(subtasks),
        notes: String(notes || ''),
        snoozeCount: 0,
        createdAt: serverTimestamp(),
      };
      if (parentId) payload.parentId = parentId;
      const docRef = await addDoc(collection(db, COLLECTION_NAME), payload);
      finalId = docRef.id;
      synced = true;
    } catch (err) {
      console.warn('Firestore create gagal, simpan offline:', err);
    }
  }

  const localItem = {
    id: finalId,
    title,
    scheduledAt: baseDate,
    status: 'PENDING',
    notifIds,
    category: normalizeCategory(category),
    priority: normalizePriority(priority),
    recurrence: normalizeRecurrence(recurrence),
    subtasks: normalizeSubtasks(subtasks),
    notes: String(notes || ''),
    snoozeCount: 0,
    parentId,
    pendingSync: !synced,
    isLocalOnly: !synced,
    createdAt: new Date().toISOString(),
  };

  if (!synced) {
    enqueueOutbox({
      type: 'create',
      tempId: finalId,
      payload: {
        title,
        scheduledAt: baseDate.toISOString(),
        notifIds,
        category: localItem.category,
        priority: localItem.priority,
        recurrence: localItem.recurrence,
        subtasks: localItem.subtasks,
        notes: localItem.notes,
        snoozeCount: 0,
        parentId,
      },
    });
    schedules = sortSchedulesList([...schedules, localItem]);
    saveCache();
    renderAll();
  }

  // Jadwalkan notifikasi lokal
  let notifMsg = '';
  let notifError = '';
  try {
    const { scheduledCount, mode } = await scheduleEscalationNotifications({
      scheduleId: finalId,
      title,
      baseDate,
      notifIds,
    });
    if (mode === 'native') {
      notifMsg = scheduledCount > 0 ? `${scheduledCount} pengingat dijadwalkan` : 'Waktu sudah lewat';
    } else {
      notifMsg = synced ? 'Tersimpan di Firestore' : 'Disimpan ke cache offline';
    }
  } catch (err) {
    console.error('Gagal menjadwalkan notifikasi:', err);
    notifError = err?.message || String(err);
    notifMsg = `notifikasi gagal dijadwalkan: ${notifError}`;
  }

  showToast(`Jadwal ditambahkan • ${notifMsg}`, notifError ? 'error' : 'success');
  return localItem;
}

async function updateExistingSchedule(scheduleId, fields) {
  const item = schedules.find((s) => s.id === scheduleId);
  if (!item) return;

  const isPending = item.status !== 'ACK';
  let notifIds = Array.isArray(item.notifIds) ? item.notifIds : [];

  let notificationError = '';
  if (isPending) {
    await cancelScheduleNotifications(notifIds);
    notifIds = generateNotifIds(ESCALATION_COUNT);
  }

  const patch = {
    title: fields.title,
    scheduledAt: fields.baseDate,
    category: normalizeCategory(fields.category),
    priority: normalizePriority(fields.priority),
    recurrence: normalizeRecurrence(fields.recurrence),
    subtasks: normalizeSubtasks(fields.subtasks),
    notes: String(fields.notes || ''),
    notifIds,
  };

  // Update lokal segera (optimistik)
  schedules = sortSchedulesList(
    schedules.map((s) =>
      s.id === scheduleId ? { ...s, ...patch, pendingSync: !navigator.onLine } : s
    )
  );
  saveCache();
  renderAll();

  if (isPending) {
    try {
      await scheduleEscalationNotifications({
        scheduleId,
        title: patch.title,
        baseDate: patch.scheduledAt,
        notifIds,
      });
    } catch (err) {
      console.error('Gagal menjadwalkan ulang notifikasi:', err);
      notificationError = err?.message || String(err);
    }
  }

  const canWriteOnline =
    isFirebaseReady && db && navigator.onLine && !String(scheduleId).startsWith('local_');
  if (canWriteOnline) {
    try {
      await updateDoc(doc(db, COLLECTION_NAME, scheduleId), {
        title: patch.title,
        scheduledAt: Timestamp.fromDate(patch.scheduledAt),
        category: patch.category,
        priority: patch.priority,
        recurrence: patch.recurrence,
        subtasks: patch.subtasks,
        notes: patch.notes,
        notifIds: patch.notifIds,
        updatedAt: serverTimestamp(),
      });
      showToast(
        notificationError
          ? `Jadwal diperbarui, tetapi notifikasi gagal dijadwalkan: ${notificationError}`
          : 'Jadwal berhasil diperbarui.',
        notificationError ? 'error' : 'success'
      );
      return;
    } catch (err) {
      console.warn('Gagal update online, antrekan offline:', err);
    }
  }

  enqueueOutbox({
    type: 'update',
    id: scheduleId,
    payload: {
      title: patch.title,
      scheduledAt: patch.scheduledAt.toISOString(),
      category: patch.category,
      priority: patch.priority,
      recurrence: patch.recurrence,
      subtasks: patch.subtasks,
      notes: patch.notes,
      notifIds: patch.notifIds,
    },
  });
  showToast(
    notificationError
      ? `Perubahan disimpan offline, tetapi notifikasi gagal dijadwalkan: ${notificationError}`
      : 'Perubahan disimpan offline (akan disinkronkan).',
    notificationError ? 'error' : 'success'
  );
}

async function acknowledgeSchedule(scheduleId, fallbackNotifIds = null) {
  const item = schedules.find((s) => s.id === scheduleId);
  const notifIds = item?.notifIds || fallbackNotifIds || [];
  await cancelScheduleNotifications(notifIds);

  // Optimistic update
  schedules = sortSchedulesList(
    schedules.map((s) =>
      s.id === scheduleId
        ? { ...s, status: 'ACK', pendingSync: !navigator.onLine }
        : s
    )
  );
  saveCache();
  renderAll();

  const canWriteOnline =
    isFirebaseReady && db && navigator.onLine && !String(scheduleId).startsWith('local_');
  if (canWriteOnline) {
    try {
      await updateDoc(doc(db, COLLECTION_NAME, scheduleId), {
        status: 'ACK',
        ackedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      console.warn('Gagal ACK online, antrekan offline:', err);
      enqueueOutbox({
        type: 'update',
        id: scheduleId,
        payload: { status: 'ACK', ackedAt: '__SERVER_TIME__' },
      });
    }
  } else {
    enqueueOutbox({
      type: 'update',
      id: scheduleId,
      payload: { status: 'ACK', ackedAt: '__SERVER_TIME__' },
    });
  }

  // Jika jadwal berulang (Harian / Mingguan), buat otomatis jadwal berikutnya!
  const rec = normalizeRecurrence(item?.recurrence);
  if (item && rec !== 'none') {
    const base = getScheduleDate(item) || new Date();
    const nextDate = new Date(base.getTime());
    const stepDays = rec === 'weekly' ? 7 : 1;
    do {
      nextDate.setDate(nextDate.getDate() + stepDays);
    } while (nextDate.getTime() < Date.now() - HOUR_MS);

    const resetSubtasks = normalizeSubtasks(item.subtasks).map((st) => ({
      ...st,
      done: false,
    }));

    await createNewSchedule({
      title: item.title,
      baseDate: nextDate,
      category: item.category,
      priority: item.priority,
      recurrence: rec,
      subtasks: resetSubtasks,
      notes: item.notes || '',
      parentId: item.id,
    });
    showToast(`Selesai • Jadwal ${RECURRENCE_META[rec].label} berikutnya dibuat.`, 'success');
    return;
  }

  showToast('Dikonfirmasi OK • Sisa notifikasi dihentikan.', 'success');
}

async function snoozeSchedule(scheduleId, minutes, fallbackNotifIds = null) {
  const item = schedules.find((s) => s.id === scheduleId);
  const oldNotifIds = item?.notifIds || fallbackNotifIds || [];
  await cancelScheduleNotifications(oldNotifIds);

  const newDate = new Date(Date.now() + minutes * 60 * 1000);
  newDate.setSeconds(0, 0);
  const newNotifIds = generateNotifIds(ESCALATION_COUNT);
  const newSnoozeCount = Math.min(100, Number(item?.snoozeCount || 0) + 1);
  const title = item?.title || 'Jadwal';

  // Optimistic update
  schedules = sortSchedulesList(
    schedules.map((s) =>
      s.id === scheduleId
        ? {
            ...s,
            status: 'PENDING',
            scheduledAt: newDate,
            notifIds: newNotifIds,
            snoozeCount: newSnoozeCount,
            pendingSync: !navigator.onLine,
          }
        : s
    )
  );
  saveCache();
  renderAll();

  let notificationError = '';
  try {
    await scheduleEscalationNotifications({
      scheduleId,
      title,
      baseDate: newDate,
      notifIds: newNotifIds,
    });
  } catch (err) {
    console.error('Gagal menjadwalkan ulang snooze:', err);
    notificationError = err?.message || String(err);
  }

  const canWriteOnline =
    isFirebaseReady && db && navigator.onLine && !String(scheduleId).startsWith('local_');
  if (canWriteOnline) {
    try {
      await updateDoc(doc(db, COLLECTION_NAME, scheduleId), {
        scheduledAt: Timestamp.fromDate(newDate),
        notifIds: newNotifIds,
        snoozedAt: serverTimestamp(),
        snoozeCount: newSnoozeCount,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      console.warn('Gagal snooze online, antrekan offline:', err);
      enqueueOutbox({
        type: 'update',
        id: scheduleId,
        payload: {
          scheduledAt: newDate.toISOString(),
          notifIds: newNotifIds,
          snoozedAt: '__SERVER_TIME__',
          snoozeCount: newSnoozeCount,
        },
      });
    }
  } else {
    enqueueOutbox({
      type: 'update',
      id: scheduleId,
      payload: {
        scheduledAt: newDate.toISOString(),
        notifIds: newNotifIds,
        snoozedAt: '__SERVER_TIME__',
        snoozeCount: newSnoozeCount,
      },
    });
  }

  closeSnoozeModal();
  showToast(
    notificationError
      ? `Ditunda +${minutes} menit, tetapi notifikasi gagal dijadwalkan: ${notificationError}`
      : `Ditunda +${minutes} menit • Pengingat disesuaikan.`,
    notificationError ? 'error' : 'success'
  );
}

async function toggleSubtask(scheduleId, subtaskId) {
  const item = schedules.find((s) => s.id === scheduleId);
  if (!item) return;

  const updatedSubtasks = normalizeSubtasks(item.subtasks).map((st) =>
    st.id === subtaskId ? { ...st, done: !st.done } : st
  );

  // Optimistic update
  schedules = schedules.map((s) =>
    s.id === scheduleId
      ? { ...s, subtasks: updatedSubtasks, pendingSync: !navigator.onLine }
      : s
  );
  saveCache();
  renderAll();

  const canWriteOnline =
    isFirebaseReady && db && navigator.onLine && !String(scheduleId).startsWith('local_');
  if (canWriteOnline) {
    try {
      await updateDoc(doc(db, COLLECTION_NAME, scheduleId), {
        subtasks: updatedSubtasks,
        updatedAt: serverTimestamp(),
      });
      return;
    } catch (err) {
      console.warn('Gagal sync sub-task online:', err);
    }
  }

  enqueueOutbox({
    type: 'update',
    id: scheduleId,
    payload: { subtasks: updatedSubtasks },
  });
}

async function deleteSchedule(scheduleId) {
  const item = schedules.find((s) => s.id === scheduleId);
  const notifIds = item?.notifIds || [];
  el.confirmDeleteBtn.disabled = true;

  try {
    await cancelScheduleNotifications(notifIds);

    schedules = schedules.filter((s) => s.id !== scheduleId);
    saveCache();
    renderAll();

    const canWriteOnline =
      isFirebaseReady && db && navigator.onLine && !String(scheduleId).startsWith('local_');
    if (canWriteOnline) {
      try {
        await deleteDoc(doc(db, COLLECTION_NAME, scheduleId));
      } catch (err) {
        console.warn('Gagal hapus online, antrekan offline:', err);
        enqueueOutbox({ type: 'delete', id: scheduleId });
      }
    } else if (!String(scheduleId).startsWith('local_')) {
      enqueueOutbox({ type: 'delete', id: scheduleId });
    } else {
      // Hapus create outbox yang belum sempat terkirim
      outbox = outbox.filter((job) => job.tempId !== scheduleId && job.id !== scheduleId);
      saveOutbox();
    }

    closeDeleteModal();
    showToast('Jadwal dihapus & notifikasi dibatalkan.', 'success');
  } finally {
    el.confirmDeleteBtn.disabled = false;
  }
}

// -------------------------------------------------------------------------
// 11. RENDER UI: STATS, SPOTLIGHT, KARTU, KALENDER, & PENGATURAN
// -------------------------------------------------------------------------

function getFilteredSchedulesForHome() {
  const todayStart = startOfDay(new Date()).getTime();
  const tomorrowStart = todayStart + DAY_MS;
  const q = searchQuery.trim().toLowerCase();

  return schedules.filter((item) => {
    const isAck = item.status === 'ACK';
    const d = getScheduleDate(item);
    const ms = d ? d.getTime() : 0;

    // Filter tab
    if (activeTabFilter === 'today') {
      const isDueToday = d && ms >= todayStart && ms < tomorrowStart;
      const isOverduePending = !isAck && d && ms < todayStart;
      if (!isDueToday && !isOverduePending) return false;
    } else if (activeTabFilter === 'upcoming') {
      if (isAck || !d || ms < tomorrowStart) return false;
    } else if (activeTabFilter === 'pending') {
      if (isAck) return false;
    } else if (activeTabFilter === 'done') {
      if (!isAck) return false;
    }

    // Filter kategori
    if (activeCategoryFilter !== 'all') {
      if (normalizeCategory(item.category) !== activeCategoryFilter) return false;
    }

    // Search filter
    if (q) {
      const catLabel = CATEGORY_META[normalizeCategory(item.category)].label.toLowerCase();
      const prioLabel = PRIORITY_META[normalizePriority(item.priority)].label.toLowerCase();
      const subText = normalizeSubtasks(item.subtasks)
        .map((st) => st.text.toLowerCase())
        .join(' ');
      const haystack = `${item.title || ''} ${item.notes || ''} ${catLabel} ${prioLabel} ${subText}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });
}

function updateStatsAndCounts() {
  const todayStart = startOfDay(new Date()).getTime();
  const tomorrowStart = todayStart + DAY_MS;

  let todayTotal = 0;
  let todayDone = 0;
  let upcomingCount = 0;
  let pendingCount = 0;
  let doneCount = 0;
  let overdueCount = 0;
  const nowMs = Date.now();

  for (const item of schedules) {
    const isAck = item.status === 'ACK';
    const d = getScheduleDate(item);
    const ms = d ? d.getTime() : 0;

    if (isAck) doneCount++;
    else {
      pendingCount++;
      if (d && ms < nowMs) overdueCount++;
      if (d && ms >= tomorrowStart) upcomingCount++;
    }

    if ((d && ms >= todayStart && ms < tomorrowStart) || (!isAck && d && ms < todayStart)) {
      todayTotal++;
      if (isAck) todayDone++;
    }
  }

  el.statToday.textContent = String(todayTotal);
  el.statTodaySub.textContent = todayTotal > 0 ? `${todayDone}/${todayTotal} selesai` : 'Belum ada';
  el.statPending.textContent = String(pendingCount);
  el.statPendingSub.textContent = overdueCount > 0 ? `${overdueCount} terlewat` : 'Menunggu OK';
  el.statDone.textContent = String(doneCount);

  el.countToday.textContent = String(todayTotal);
  el.countUpcoming.textContent = String(upcomingCount);
  el.countPending.textContent = String(pendingCount);
  el.countDone.textContent = String(doneCount);
}

function renderNextUpSpotlight() {
  const pendingItems = schedules
    .filter((s) => s.status !== 'ACK' && getScheduleDate(s))
    .sort((a, b) => getScheduleDate(a).getTime() - getScheduleDate(b).getTime());

  if (pendingItems.length === 0) {
    el.nextUpCard.classList.add('hidden');
    return;
  }

  const next = pendingItems[0];
  const d = getScheduleDate(next);
  const isOverdue = d.getTime() <= Date.now();
  const rel = formatRelativeTime(d, false);

  el.nextUpCard.className = `next-up-card${isOverdue ? ' is-overdue' : ''}`;
  el.nextUpCard.innerHTML = `
    <div class="next-up-info">
      <span class="next-up-kicker">
        ${isOverdue ? 'Perlu Segera Di-OK' : 'Jadwal Terdekat'} • ${escapeHtml(rel.label)}
      </span>
      <div class="next-up-title">${escapeHtml(next.title || 'Tanpa judul')}</div>
      <div class="next-up-time">${escapeHtml(formatScheduleDateTime(d))}</div>
    </div>
    <button type="button" class="next-up-btn" data-spotlight-action="ack" data-id="${escapeHtml(next.id)}">
      ${isOverdue ? 'OK Sekarang' : 'Tandai OK'}
    </button>
  `;
}

function buildEscalationPillsHtml(baseDate, isAck) {
  const now = Date.now();
  const baseMs = baseDate ? baseDate.getTime() : 0;
  let pills = '';
  let remaining = 0;

  for (let i = 0; i < ESCALATION_COUNT; i++) {
    const slotMs = baseMs + i * HOUR_MS;
    let cls = 'cancelled';
    if (!isAck && baseDate) {
      if (slotMs > now) {
        cls = 'scheduled';
        remaining++;
      } else {
        cls = 'passed';
      }
    }
    pills += `<span class="esc-pill ${cls}">+${i}j</span>`;
  }

  const summary = isAck
    ? 'Dihentikan'
    : remaining > 0
      ? `${remaining}/${ESCALATION_COUNT} tersisa`
      : '5/5 telah lewat';

  return `
    <div class="escalation-row">
      <div class="escalation-pills" aria-label="Status eskalasi notifikasi">${pills}</div>
      <span class="esc-summary">${escapeHtml(summary)}</span>
    </div>
  `;
}

function buildSubtasksHtml(scheduleId, subtasks) {
  const list = normalizeSubtasks(subtasks);
  if (list.length === 0) return '';

  const doneCount = list.filter((st) => st.done).length;
  const pct = Math.round((doneCount / list.length) * 100);
  const completeCls = doneCount === list.length ? ' is-complete' : '';

  const rowsHtml = list
    .map(
      (st) => `
      <label class="subtask-row ${st.done ? 'is-done' : ''}">
        <input
          type="checkbox"
          data-subtask-toggle="true"
          data-id="${escapeHtml(scheduleId)}"
          data-subtask-id="${escapeHtml(st.id)}"
          ${st.done ? 'checked' : ''}
        />
        <span class="subtask-text">${escapeHtml(st.text)}</span>
      </label>
    `
    )
    .join('');

  return `
    <div class="subtasks-box">
      <div class="subtasks-head">
        <span>Checklist Sub-task</span>
        <span>${doneCount}/${list.length} selesai (${pct}%)</span>
      </div>
      <div class="mini-progress-track">
        <div class="mini-progress-fill${completeCls}" style="width:${pct}%"></div>
      </div>
      <div class="subtask-items">${rowsHtml}</div>
    </div>
  `;
}

function buildScheduleCardHtml(item) {
  const id = escapeHtml(item.id);
  const title = escapeHtml(item.title || 'Tanpa judul');
  const isAck = item.status === 'ACK';
  const baseDate = getScheduleDate(item);
  const rel = formatRelativeTime(baseDate, isAck);
  const isOverdue = !isAck && baseDate && baseDate.getTime() <= Date.now();

  const catKey = normalizeCategory(item.category);
  const catMeta = CATEGORY_META[catKey];
  const prioKey = normalizePriority(item.priority);
  const prioMeta = PRIORITY_META[prioKey];
  const recKey = normalizeRecurrence(item.recurrence);
  const recBadge =
    recKey !== 'none'
      ? `<span class="meta-badge recur-badge">↻ ${escapeHtml(RECURRENCE_META[recKey].label)}</span>`
      : '';
  const syncBadge = item.pendingSync
    ? '<span class="meta-badge sync-badge">Belum sync</span>'
    : '';
  const notesHtml = item.notes
    ? `<div class="card-notes">${escapeHtml(item.notes)}</div>`
    : '';

  const cardClasses = [
    'schedule-card',
    prioMeta.cls,
    isAck ? 'is-ack' : '',
    isOverdue ? 'is-overdue' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const statusBadge = isAck
    ? '<span class="badge badge-ack">OK</span>'
    : '<span class="badge badge-pending">PENDING</span>';

  const leftActions = isAck
    ? `<span class="ack-note">
         <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
           <polyline points="20 6 9 17 4 12" />
         </svg>
         Selesai
       </span>`
    : `<button type="button" class="btn btn-ack" data-action="ack" data-id="${id}">
         <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
           <polyline points="20 6 9 17 4 12" />
         </svg>
         OK
       </button>
       <button type="button" class="btn btn-snooze" data-action="snooze" data-id="${id}">
         <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
           <circle cx="12" cy="12" r="10" />
           <polyline points="12 6 12 12 16 14" />
         </svg>
         Snooze
       </button>`;

  return `
    <div class="swipe-wrapper" data-swipe-id="${id}" data-is-ack="${isAck}">
      <div class="swipe-bg" aria-hidden="true">
        <span class="swipe-bg-left">✓ Tandai OK</span>
        <span class="swipe-bg-right">Hapus ✕</span>
      </div>
      <article class="${cardClasses}" data-schedule-id="${id}">
        <div class="card-badges-row">
          <span class="meta-badge ${catMeta.cls}">${escapeHtml(catMeta.label)}</span>
          <span class="meta-badge ${prioMeta.cls}">● ${escapeHtml(prioMeta.label)}</span>
          ${recBadge}
          ${syncBadge}
        </div>

        <div class="card-top">
          <div class="card-title-wrap">
            <h3 class="card-title">${title}</h3>
            <div class="card-time-row">
              <span class="time-main">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
                ${escapeHtml(formatScheduleDateTime(baseDate))}
              </span>
              <span class="time-rel ${escapeHtml(rel.cls)}">${escapeHtml(rel.label)}</span>
            </div>
          </div>
          ${statusBadge}
        </div>

        ${notesHtml}
        ${buildSubtasksHtml(item.id, item.subtasks)}
        ${buildEscalationPillsHtml(baseDate, isAck)}

        <div class="card-actions">
          <div class="card-actions-left">${leftActions}</div>
          <div class="card-actions-right">
            <button type="button" class="btn-icon-action" data-action="edit" data-id="${id}" aria-label="Edit jadwal ${title}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
              </svg>
            </button>
            <button type="button" class="btn-icon-action is-delete" data-action="delete" data-id="${id}" aria-label="Hapus jadwal ${title}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11v6" />
                <path d="M14 11v6" />
              </svg>
            </button>
          </div>
        </div>
      </article>
    </div>
  `;
}

function buildEmptyStateHtml(title, desc) {
  return `
    <div class="state-card">
      <div class="state-icon" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="4" width="18" height="18" rx="3" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      </div>
      <strong>${escapeHtml(title)}</strong>
      <p>${escapeHtml(desc)}</p>
    </div>
  `;
}

function renderHomeSchedules() {
  const tabTitles = {
    today: 'Jadwal Hari Ini',
    upcoming: 'Jadwal Mendatang',
    pending: 'Semua Pending',
    done: 'Jadwal Selesai (OK)',
  };
  el.listSectionTitle.textContent = tabTitles[activeTabFilter] || 'Daftar Jadwal';

  const filtered = getFilteredSchedulesForHome();
  if (filtered.length === 0) {
    const msg = searchQuery.trim()
      ? {
          title: 'Tidak ditemukan',
          desc: `Tidak ada jadwal yang cocok dengan pencarian "${searchQuery.trim()}".`,
        }
      : schedules.length === 0
        ? {
            title: 'Belum ada jadwal',
            desc: 'Tekan tombol + di kanan bawah untuk menambahkan kegiatan pertama Anda.',
          }
        : {
            title: 'Tidak ada jadwal di filter ini',
            desc: 'Pilih tab atau kategori lain untuk melihat jadwal yang tersedia.',
          };
    el.scheduleList.innerHTML = buildEmptyStateHtml(msg.title, msg.desc);
    return;
  }

  el.scheduleList.innerHTML = filtered.map(buildScheduleCardHtml).join('');
}

function renderCalendar() {
  el.calMonthLabel.textContent = formatMonthYear(calViewYear, calViewMonth);

  // Kumpulkan metadata jadwal per tanggal (YYYY-MM-DD)
  const dayMap = new Map();
  for (const item of schedules) {
    const d = getScheduleDate(item);
    if (!d) continue;
    const key = toDateKey(d);
    if (!dayMap.has(key)) {
      dayMap.set(key, { hasPending: false, hasHigh: false, hasAck: false });
    }
    const info = dayMap.get(key);
    if (item.status === 'ACK') info.hasAck = true;
    else {
      info.hasPending = true;
      if (normalizePriority(item.priority) === 'high') info.hasHigh = true;
    }
  }

  const firstDay = new Date(calViewYear, calViewMonth, 1);
  // Senin = 0 .. Minggu = 6
  const startOffset = (firstDay.getDay() + 6) % 7;
  const gridStart = new Date(calViewYear, calViewMonth, 1 - startOffset);
  const todayKey = toDateKey(new Date());

  let html = '';
  for (let i = 0; i < 42; i++) {
    const cellDate = new Date(gridStart);
    cellDate.setDate(gridStart.getDate() + i);
    const key = toDateKey(cellDate);
    const isOtherMonth = cellDate.getMonth() !== calViewMonth;
    const isToday = key === todayKey;
    const isSelected = key === selectedCalDateKey;
    const info = dayMap.get(key);

    let dotsHtml = '';
    if (info) {
      if (info.hasHigh) dotsHtml += '<span class="cal-dot dot-high"></span>';
      if (info.hasPending) dotsHtml += '<span class="cal-dot dot-pending"></span>';
      if (info.hasAck) dotsHtml += '<span class="cal-dot dot-ack"></span>';
    }

    const classes = [
      'cal-cell',
      isOtherMonth ? 'is-other-month' : '',
      isToday ? 'is-today' : '',
      isSelected ? 'is-selected' : '',
    ]
      .filter(Boolean)
      .join(' ');

    html += `
      <button type="button" class="${classes}" data-cal-date="${key}" aria-label="${key}">
        <span>${cellDate.getDate()}</span>
        <span class="cal-dots">${dotsHtml}</span>
      </button>
    `;
  }
  el.calendarGrid.innerHTML = html;

  // Render jadwal untuk tanggal yang dipilih
  el.calSelectedDateTitle.textContent = formatSelectedDateTitle(selectedCalDateKey);
  const daySchedules = schedules.filter((item) => {
    const d = getScheduleDate(item);
    return d && toDateKey(d) === selectedCalDateKey;
  });

  if (daySchedules.length === 0) {
    el.calendarScheduleList.innerHTML = buildEmptyStateHtml(
      'Tidak ada jadwal di tanggal ini',
      'Ketuk "+ Tambah" untuk menjadwalkan kegiatan pada tanggal yang dipilih.'
    );
  } else {
    el.calendarScheduleList.innerHTML = daySchedules.map(buildScheduleCardHtml).join('');
  }
}

function updateSettingsInfo() {
  el.settingsAppVersion.textContent = `v${CURRENT_VERSION}`;
  el.settingsRuntimeMode.textContent = isNativePlatform ? 'Android Native (APK)' : 'Web Preview';
  el.settingsCacheCount.textContent = `${schedules.length} item`;
  el.settingsOutboxCount.textContent = `${outbox.length} aksi`;
  el.settingsNetworkState.textContent = navigator.onLine ? 'Online' : 'Offline';
  el.settingsNetworkState.style.color = navigator.onLine ? 'var(--ack)' : 'var(--pending)';

  updatePermissionUI();
}

function renderAll() {
  updateStatsAndCounts();
  renderNextUpSpotlight();
  renderHomeSchedules();
  renderCalendar();
  updateSettingsInfo();
  updateOfflineBanner();
}

// -------------------------------------------------------------------------
// 12. NAVIGASI BOTTOM BAR & MODAL BOTTOM SHEET
// -------------------------------------------------------------------------

function switchView(viewName) {
  activeView = viewName;
  el.viewHome.classList.toggle('hidden', viewName !== 'home');
  el.viewCalendar.classList.toggle('hidden', viewName !== 'calendar');
  el.viewSettings.classList.toggle('hidden', viewName !== 'settings');
  el.fabAddBtn.classList.toggle('is-hidden', viewName === 'settings');

  const titles = {
    home: 'Jadwal Harian',
    calendar: 'Kalender Jadwal',
    settings: 'Pengaturan',
  };
  el.headerTitle.textContent = titles[viewName] || 'Jadwal Harian';

  el.navItems.forEach((item) => {
    const active = item.dataset.view === viewName;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });

  if (viewName === 'calendar') renderCalendar();
  if (viewName === 'settings') updateSettingsInfo();
}

function setActiveTabFilter(tab) {
  activeTabFilter = tab;
  el.filterTabs.forEach((t) => {
    const active = t.dataset.filter === tab;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
  });
  renderHomeSchedules();
}

function setPickerActive(container, attrName, value) {
  container.querySelectorAll(`[${attrName}]`).forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute(attrName) === value);
  });
}

function renderDraftSubtasks() {
  if (draftSubtasks.length === 0) {
    el.draftSubtaskList.innerHTML = '';
    return;
  }
  el.draftSubtaskList.innerHTML = draftSubtasks
    .map(
      (st) => `
      <li class="draft-subtask-item">
        <span>${escapeHtml(st.text)}</span>
        <button type="button" class="draft-subtask-remove" data-remove-subtask="${escapeHtml(st.id)}" aria-label="Hapus sub-task">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </li>
    `
    )
    .join('');
}

function openAddScheduleModal(presetDateKey = null) {
  editingScheduleId = null;
  el.scheduleModalTitle.textContent = 'Tambah Jadwal';
  el.submitBtn.textContent = 'Simpan Jadwal';
  el.titleInput.value = '';
  el.notesInput.value = '';
  el.subtaskInput.value = '';
  draftCategory = 'sekolah';
  draftPriority = 'medium';
  draftRecurrence = 'none';
  draftSubtasks = [];

  let target = new Date(Date.now() + 15 * 60 * 1000);
  if (presetDateKey) {
    const [y, m, d] = presetDateKey.split('-').map(Number);
    if (y && m && d) {
      target = new Date(y, m - 1, d, 9, 0, 0, 0);
    }
  }
  target.setSeconds(0, 0);
  el.scheduledAtInput.value = toDatetimeLocalValue(target);

  setPickerActive(el.categoryPicker, 'data-cat-value', draftCategory);
  setPickerActive(el.priorityPicker, 'data-prio-value', draftPriority);
  setPickerActive(el.recurrencePicker, 'data-rec-value', draftRecurrence);
  renderDraftSubtasks();

  el.scheduleModal.classList.remove('hidden');
  setTimeout(() => el.titleInput.focus(), 120);
}

function openEditScheduleModal(scheduleId) {
  const item = schedules.find((s) => s.id === scheduleId);
  if (!item) return;

  editingScheduleId = scheduleId;
  el.scheduleModalTitle.textContent = 'Edit Jadwal';
  el.submitBtn.textContent = 'Simpan Perubahan';
  el.titleInput.value = item.title || '';
  el.notesInput.value = item.notes || '';
  el.subtaskInput.value = '';

  const d = getScheduleDate(item) || new Date(Date.now() + 15 * 60 * 1000);
  el.scheduledAtInput.value = toDatetimeLocalValue(d);

  draftCategory = normalizeCategory(item.category);
  draftPriority = normalizePriority(item.priority);
  draftRecurrence = normalizeRecurrence(item.recurrence);
  draftSubtasks = normalizeSubtasks(item.subtasks).map((st) => ({ ...st }));

  setPickerActive(el.categoryPicker, 'data-cat-value', draftCategory);
  setPickerActive(el.priorityPicker, 'data-prio-value', draftPriority);
  setPickerActive(el.recurrencePicker, 'data-rec-value', draftRecurrence);
  renderDraftSubtasks();

  el.scheduleModal.classList.remove('hidden');
}

function closeScheduleModal() {
  editingScheduleId = null;
  el.scheduleModal.classList.add('hidden');
}

function openSnoozeModal(scheduleId) {
  const item = schedules.find((s) => s.id === scheduleId);
  if (!item) return;
  pendingSnoozeId = scheduleId;
  el.snoozeModalTitle.textContent = `Tunda "${item.title || 'jadwal'}"`;
  el.snoozeModal.classList.remove('hidden');
}

function closeSnoozeModal() {
  pendingSnoozeId = null;
  el.snoozeModal.classList.add('hidden');
}

function openDeleteModal(scheduleId) {
  const item = schedules.find((s) => s.id === scheduleId);
  if (!item) return;
  pendingDeleteId = scheduleId;
  el.deleteModalTitle.textContent = `Hapus "${item.title || 'jadwal'}"?`;
  el.deleteModalDesc.textContent =
    'Jadwal akan dihapus dan seluruh sisa notifikasi lokal akan dibatalkan.';
  el.deleteModal.classList.remove('hidden');
}

function closeDeleteModal() {
  pendingDeleteId = null;
  el.deleteModal.classList.add('hidden');
}

// -------------------------------------------------------------------------
// 13. SWIPE GESTURE HANDLER (Geser kanan = OK, geser kiri = Hapus)
// -------------------------------------------------------------------------

function attachSwipeHandlers(containerEl) {
  let startX = 0;
  let startY = 0;
  let currentX = 0;
  let activeCard = null;
  let activeWrapper = null;
  let isHorizontalSwipe = false;

  containerEl.addEventListener(
    'touchstart',
    (e) => {
      if (e.target.closest('button, input, label, a')) return;
      const wrapper = e.target.closest('.swipe-wrapper');
      if (!wrapper) return;
      const card = wrapper.querySelector('.schedule-card');
      if (!card) return;

      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      currentX = 0;
      activeWrapper = wrapper;
      activeCard = card;
      isHorizontalSwipe = false;
    },
    { passive: true }
  );

  containerEl.addEventListener(
    'touchmove',
    (e) => {
      if (!activeCard || !activeWrapper) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!isHorizontalSwipe) {
        if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 10) {
          activeCard = null;
          activeWrapper = null;
          return;
        }
        if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy)) {
          isHorizontalSwipe = true;
          activeCard.classList.add('is-dragging');
        }
      }

      if (isHorizontalSwipe) {
        currentX = Math.max(-110, Math.min(110, dx));
        const isAck = activeWrapper.dataset.isAck === 'true';
        if (currentX > 0 && isAck) currentX = 0;

        activeCard.style.transform = `translateX(${currentX}px)`;
        activeWrapper.classList.toggle('swiping-right', currentX > 26);
        activeWrapper.classList.toggle('swiping-left', currentX < -26);
      }
    },
    { passive: true }
  );

  const finishSwipe = () => {
    if (!activeCard || !activeWrapper) return;
    const id = activeWrapper.dataset.swipeId;
    const isAck = activeWrapper.dataset.isAck === 'true';
    const card = activeCard;
    const wrapper = activeWrapper;

    card.classList.remove('is-dragging');
    card.style.transform = '';
    wrapper.classList.remove('swiping-right', 'swiping-left');

    if (isHorizontalSwipe && id) {
      if (currentX > 76 && !isAck) {
        acknowledgeSchedule(id);
      } else if (currentX < -76) {
        openDeleteModal(id);
      }
    }

    activeCard = null;
    activeWrapper = null;
    isHorizontalSwipe = false;
    currentX = 0;
  };

  containerEl.addEventListener('touchend', finishSwipe, { passive: true });
  containerEl.addEventListener('touchcancel', finishSwipe, { passive: true });
}

// -------------------------------------------------------------------------
// 14. EVENT BINDING & BOOTSTRAP
// -------------------------------------------------------------------------

function handleListDelegation(event) {
  // Toggle sub-task checkbox
  const checkbox = event.target.closest('input[data-subtask-toggle]');
  if (checkbox) {
    const { id, subtaskId } = checkbox.dataset;
    if (id && subtaskId) toggleSubtask(id, subtaskId);
    return;
  }

  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  if (!id) return;

  if (action === 'ack') {
    button.disabled = true;
    acknowledgeSchedule(id).finally(() => {
      button.disabled = false;
    });
  } else if (action === 'snooze') {
    openSnoozeModal(id);
  } else if (action === 'edit') {
    openEditScheduleModal(id);
  } else if (action === 'delete') {
    openDeleteModal(id);
  }
}

function bindEvents() {
  // Bottom Nav
  el.navItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.view) switchView(btn.dataset.view);
    });
  });

  // FAB Add
  el.fabAddBtn.addEventListener('click', () => {
    openAddScheduleModal(activeView === 'calendar' ? selectedCalDateKey : null);
  });

  // Status chip
  el.connStatusChip.addEventListener('click', () => {
    if (!navigator.onLine) {
      showToast('Mode Offline • Data dibaca dari cache lokal.', 'default');
    } else if (!isFirebaseConfigured()) {
      showToast('Isi FIREBASE_CONFIG di public/app.js untuk sinkronisasi cloud.', 'default');
    } else {
      showToast(
        `${isNativePlatform ? 'Android Native' : 'Web'} • Versi v${CURRENT_VERSION}`,
        'success'
      );
    }
  });

  // Permission banners
  el.grantNotifBtn.addEventListener('click', requestNotificationPermission);
  el.grantExactAlarmBtn.addEventListener('click', openExactAlarmSettings);

  // Dashboard stat cards -> jump to tab
  el.statCards.forEach((card) => {
    card.addEventListener('click', () => {
      if (card.dataset.statTab) setActiveTabFilter(card.dataset.statTab);
    });
  });

  // Spotlight Next Up ACK
  el.nextUpCard.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-spotlight-action="ack"]');
    if (btn && btn.dataset.id) {
      btn.disabled = true;
      acknowledgeSchedule(btn.dataset.id);
    }
  });

  // Search realtime
  el.searchInput.addEventListener('input', () => {
    searchQuery = el.searchInput.value;
    el.searchClearBtn.classList.toggle('hidden', !searchQuery);
    renderHomeSchedules();
  });
  el.searchClearBtn.addEventListener('click', () => {
    searchQuery = '';
    el.searchInput.value = '';
    el.searchClearBtn.classList.add('hidden');
    el.searchInput.focus();
    renderHomeSchedules();
  });

  // Category quick filters
  el.catFilterChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      activeCategoryFilter = chip.dataset.catFilter || 'all';
      el.catFilterChips.forEach((c) => c.classList.toggle('active', c === chip));
      renderHomeSchedules();
    });
  });

  // Tab filter
  el.filterTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      if (tab.dataset.filter) setActiveTabFilter(tab.dataset.filter);
    });
  });

  // Schedule list & calendar list actions + swipe
  el.scheduleList.addEventListener('click', handleListDelegation);
  el.calendarScheduleList.addEventListener('click', handleListDelegation);
  attachSwipeHandlers(el.scheduleList);
  attachSwipeHandlers(el.calendarScheduleList);

  // Calendar controls
  el.calPrevBtn.addEventListener('click', () => {
    calViewMonth--;
    if (calViewMonth < 0) {
      calViewMonth = 11;
      calViewYear--;
    }
    renderCalendar();
  });
  el.calNextBtn.addEventListener('click', () => {
    calViewMonth++;
    if (calViewMonth > 11) {
      calViewMonth = 0;
      calViewYear++;
    }
    renderCalendar();
  });
  el.calTodayBtn.addEventListener('click', () => {
    const today = new Date();
    calViewYear = today.getFullYear();
    calViewMonth = today.getMonth();
    selectedCalDateKey = toDateKey(today);
    renderCalendar();
  });
  el.calendarGrid.addEventListener('click', (e) => {
    const cell = e.target.closest('button[data-cal-date]');
    if (!cell) return;
    selectedCalDateKey = cell.dataset.calDate;
    const [y, m] = selectedCalDateKey.split('-').map(Number);
    if (y && m) {
      calViewYear = y;
      calViewMonth = m - 1;
    }
    renderCalendar();
  });
  el.calAddForDateBtn.addEventListener('click', () => {
    openAddScheduleModal(selectedCalDateKey);
  });

  // Settings view actions
  el.manualCheckUpdateBtn.addEventListener('click', () => {
    checkForAppUpdate({ manual: true });
  });
  el.settingsNotifBtn.addEventListener('click', requestNotificationPermission);
  el.settingsAlarmBtn.addEventListener('click', openExactAlarmSettings);
  el.testNotifBtn.addEventListener('click', async () => {
    el.testNotifBtn.disabled = true;
    try {
      await scheduleTestNotification();
      showToast('Notifikasi uji coba dijadwalkan untuk 5 detik lagi.', 'success');
    } catch (err) {
      console.error('Gagal menjadwalkan notifikasi uji coba:', err);
      showToast(`Tes notifikasi gagal: ${err?.message || String(err)}`, 'error');
    } finally {
      el.testNotifBtn.disabled = false;
    }
  });
  el.forceSyncBtn.addEventListener('click', async () => {
    if (!navigator.onLine) {
      showToast('HP sedang offline. Hubungkan internet terlebih dahulu.', 'error');
      return;
    }
    if (!isFirebaseReady) {
      showToast('Konfigurasi Firebase belum aktif.', 'error');
      return;
    }
    await flushOutbox();
    subscribeToSchedules();
    showToast('Sinkronisasi Firestore diperbarui.', 'success');
  });

  // Schedule form modal
  el.closeScheduleModalBtn.addEventListener('click', closeScheduleModal);
  el.cancelScheduleBtn.addEventListener('click', closeScheduleModal);
  el.scheduleModal.addEventListener('click', (e) => {
    if (e.target === el.scheduleModal) closeScheduleModal();
  });
  el.scheduleForm.addEventListener('submit', saveScheduleFromForm);

  // Preset waktu cepat
  el.presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const d = new Date();
      if (btn.dataset.preset === '15m') d.setMinutes(d.getMinutes() + 15);
      else if (btn.dataset.preset === '1h') d.setHours(d.getHours() + 1);
      else if (btn.dataset.preset === '3h') d.setHours(d.getHours() + 3);
      else if (btn.dataset.preset === 'tomorrow8') {
        d.setDate(d.getDate() + 1);
        d.setHours(8, 0, 0, 0);
      }
      d.setSeconds(0, 0);
      el.scheduledAtInput.value = toDatetimeLocalValue(d);
    });
  });

  // Option pickers
  el.categoryPicker.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-cat-value]');
    if (!btn) return;
    draftCategory = btn.dataset.catValue;
    setPickerActive(el.categoryPicker, 'data-cat-value', draftCategory);
  });
  el.priorityPicker.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-prio-value]');
    if (!btn) return;
    draftPriority = btn.dataset.prioValue;
    setPickerActive(el.priorityPicker, 'data-prio-value', draftPriority);
  });
  el.recurrencePicker.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-rec-value]');
    if (!btn) return;
    draftRecurrence = btn.dataset.recValue;
    setPickerActive(el.recurrencePicker, 'data-rec-value', draftRecurrence);
  });

  // Sub-task builder inside modal
  const addDraftSubtask = () => {
    const text = el.subtaskInput.value.trim();
    if (!text) return;
    if (draftSubtasks.length >= 30) {
      showToast('Maksimal 30 sub-task per jadwal.', 'error');
      return;
    }
    draftSubtasks.push({
      id: `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      text: text.slice(0, 100),
      done: false,
    });
    el.subtaskInput.value = '';
    renderDraftSubtasks();
    el.subtaskInput.focus();
  };
  el.addSubtaskBtn.addEventListener('click', addDraftSubtask);
  el.subtaskInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addDraftSubtask();
    }
  });
  el.draftSubtaskList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-remove-subtask]');
    if (!btn) return;
    const rid = btn.dataset.removeSubtask;
    draftSubtasks = draftSubtasks.filter((st) => st.id !== rid);
    renderDraftSubtasks();
  });

  // Snooze modal
  el.snoozeChoiceBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mins = Number(btn.dataset.snoozeMin || 15);
      if (pendingSnoozeId) snoozeSchedule(pendingSnoozeId, mins);
    });
  });
  el.cancelSnoozeBtn.addEventListener('click', closeSnoozeModal);
  el.snoozeModal.addEventListener('click', (e) => {
    if (e.target === el.snoozeModal) closeSnoozeModal();
  });

  // Delete modal
  el.cancelDeleteBtn.addEventListener('click', closeDeleteModal);
  el.confirmDeleteBtn.addEventListener('click', () => {
    if (pendingDeleteId) deleteSchedule(pendingDeleteId);
  });
  el.deleteModal.addEventListener('click', (e) => {
    if (e.target === el.deleteModal) closeDeleteModal();
  });

  // OTA Update modal
  el.laterUpdateBtn.addEventListener('click', closeUpdateModal);
  el.confirmUpdateBtn.addEventListener('click', performOtaUpdate);
  el.updateModal.addEventListener('click', (e) => {
    if (e.target === el.updateModal && !isUpdatingNow) closeUpdateModal();
  });

  // Online / Offline events (auto-sync outbox!)
  window.addEventListener('online', async () => {
    updateOfflineBanner();
    setConnectionStatus(isFirestoreConnected ? 'Menyinkronkan...' : 'Online', 'online');
    await flushOutbox();
    if (isFirebaseReady && !isFirestoreConnected) subscribeToSchedules();
    updateSettingsInfo();
  });
  window.addEventListener('offline', () => {
    setConnectionStatus('Offline • Cache', 'warn');
    updateOfflineBanner();
    updateSettingsInfo();
  });

  // Visibility change: refresh permissions & relative labels
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      el.currentDateText.textContent = formatDateHeader(new Date());
      if (hasLocalNotifPlugin) {
        LocalNotifications.checkPermissions()
          .then((res) => {
            notifPermissionState = res?.display || 'denied';
            el.notifBanner.classList.toggle('hidden', notifPermissionState === 'granted');
            updatePermissionUI();
          })
          .catch(() => {});
        checkExactAlarmPermission();
      }
      if (navigator.onLine && outbox.length > 0) flushOutbox();
      renderAll();
    }
  });
}

async function bootstrap() {
  localStorage.removeItem('jadwal_harian_update_url_v1'); // buang override URL lama

  el.currentDateText.textContent = formatDateHeader(new Date());
  const lastCheck = localStorage.getItem(STORAGE_LAST_UPDATE_CHECK_KEY);
  if (lastCheck) setUpdateStatusText(lastCheck);

  // 2. Muat cache lokal & outbox agar app langsung tampil instan bahkan saat offline
  schedules = sortSchedulesList(loadCache());
  outbox = loadOutbox();

  bindEvents();
  renderAll();

  // Baru tandai sehat setelah UI berhasil render; bundle rusak akan di-rollback.
  notifyUpdaterReady();

  // 3. Hubungkan Firebase Firestore & flush antrean offline jika online
  initFirebase();

  // 4. Setup notifikasi lokal & cek izin
  await setupLocalNotifications();
  if (isNativePlatform) {
    await resyncPendingNotifications();
  }

  // 5. Cek OTA update di background tanpa menghambat pembukaan app
  setTimeout(() => {
    checkForAppUpdate({ manual: false });
  }, 1500);

  // 6. Perbarui label waktu relatif setiap 30 detik (hemat kuota, 0 query Firestore)
  setInterval(() => {
    if (schedules.length > 0) {
      updateStatsAndCounts();
      renderNextUpSpotlight();
      if (activeView === 'home') renderHomeSchedules();
    }
  }, 30000);
}

bootstrap();
