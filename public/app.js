// -------------------------------------------------------------------------
// 7. SISTEM OTA LIVE UPDATE (@capgo/capacitor-updater)
// -------------------------------------------------------------------------

const BUNDLE_URL_RULES = {
  'raw.githubusercontent.com': '/fazstudio/jadwal-harian/',
  'github.com': '/fazstudio/jadwal-harian/',
  'objects.githubusercontent.com': '/', // antisipasi redirect GitHub Releases
};

function isAllowedBundleUrl(value) {
  try {
    const u = new URL(value);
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
      u.pathname.endsWith('.zip')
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
  // Terima SHA-256 hex (64 char) ATAU Base64 (44+ char)
  if (
    !/^[A-Fa-f0-9]{64}$/.test(checksum) &&
    !/^[A-Za-z0-9+/=]{44,2048}$/.test(checksum)
  ) {
    throw new Error('Checksum tidak valid (wajib SHA-256 64 hex atau >=44 base64)');
  }
  if (sessionKey.length > 2048) {
    throw new Error('sessionKey tidak valid');
  }

  return {
    version,
    url,
    checksum,
    sessionKey,
    notes: String(remote?.notes || '').slice(0, 1000),
  };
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

    const downloadOpts = {
      url: pendingUpdateInfo.url,
      version: pendingUpdateInfo.version,
      checksum: pendingUpdateInfo.checksum,
    };
    if (pendingUpdateInfo.sessionKey) {
      downloadOpts.sessionKey = pendingUpdateInfo.sessionKey;
    }

    const bundle = await CapacitorUpdater.download(downloadOpts);
    if (!bundle?.id || bundle.status === 'error') {
      throw new Error(`Bundle gagal diverifikasi (status: ${bundle?.status || 'no-id'})`);
    }

    el.updateProgressLabel.textContent = 'Menerapkan & memuat ulang...';
    el.updateProgressPercent.textContent = '100%';
    el.updateProgressFill.style.width = '100%';

    // Kirim { id } eksplisit agar bridge native Android tidak error parsing
    await CapacitorUpdater.set({ id: bundle.id });
  } catch (err) {
    console.error('OTA update gagal:', err);
    isUpdatingNow = false;
    el.laterUpdateBtn.disabled = false;
    el.confirmUpdateBtn.disabled = false;
    el.confirmUpdateBtn.textContent = 'Coba Lagi';
    el.updateErrorBox.textContent = `Gagal mengunduh/menerapkan pembaruan: ${err?.message || 'periksa koneksi & file dist.zip'}`;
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