// OBS connection and screenshot settings in event preparation.
(() => {
  const $ = id => document.getElementById(id);
  const hostEl = $('op-host') || $('op-obs-host');
  const portEl = $('op-port') || $('op-obs-port');
  const passEl = $('op-password') || $('op-obs-password');
  const testBtn = $('op-test-conn') || $('op-test');
  const saveBtn = $('op-save-settings') || $('op-save');

  const intervalEl = $('op-interval') || $('op-shot-interval');
  const qualityEl = $('op-quality') || $('op-shot-quality');
  const resEl = $('op-resolution') || $('op-shot-resolution');
  const previewOnlyEl = $('op-preview-only-studio');
  const autoRefreshEl = $('op-auto-refresh');

  const hintEl = $('op-conn-hint');

  async function apiGet(url) {
    const r = await EventContext.fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  }

  async function apiPost(url, body) {
    const r = await EventContext.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    if (!r.ok) {
      let msg = `HTTP ${r.status}`;
      try {
        const j = await r.json();
        if (j && j.error) msg = j.error;
      } catch {}
      throw new Error(msg);
    }
    return await r.json();
  }

  function currentSettingsFromForm() {
    const resolution = (resEl && resEl.value) ? resEl.value : '1280x720';
    let width = 1280;
    let height = 720;
    if (resolution && resolution.includes('x') && resolution !== 'custom') {
      const [w, h] = resolution.split('x').map(x => parseInt(x, 10));
      if (Number.isFinite(w) && Number.isFinite(h)) {
        width = w; height = h;
      }
    }

    return {
      obsHost: hostEl ? hostEl.value.trim() : 'localhost',
      obsPort: portEl ? Number(portEl.value) : 4455,
      obsPassword: passEl ? passEl.value : '',
      screenshotIntervalSec: intervalEl ? Number(intervalEl.value) : 1,
      screenshotQuality: qualityEl ? Number(qualityEl.value) : 70,
      screenshotWidth: width,
      screenshotHeight: height,
      previewOnlyIfStudioMode: previewOnlyEl ? Boolean(previewOnlyEl.checked) : true,
      autoRefreshScreenshots: autoRefreshEl ? Boolean(autoRefreshEl.checked) : true
    };
  }

  function applySettingsToForm(s) {
    if (!s) return;
    if (hostEl) hostEl.value = s.obsHost || 'localhost';
    if (portEl) portEl.value = String(s.obsPort ?? 4455);
    if (passEl) passEl.value = s.obsPassword || '';

    if (intervalEl) intervalEl.value = String(s.screenshotIntervalSec ?? 1);
    if (qualityEl) qualityEl.value = String(s.screenshotQuality ?? 70);

    const res = `${s.screenshotWidth ?? 1280}x${s.screenshotHeight ?? 720}`;
    if (resEl) {
      const opts = Array.from(resEl.options).map(o => o.value);
      if (opts.includes(res)) resEl.value = res;
      else resEl.value = opts[0] || '1280x720';
    }

    if (previewOnlyEl) previewOnlyEl.checked = Boolean(s.previewOnlyIfStudioMode);
    if (autoRefreshEl) autoRefreshEl.checked = Boolean(s.autoRefreshScreenshots);
  }

  async function submit(endpoint, status) {
    const buttons = [saveBtn, testBtn, $('op-save-screens')];
    buttons.forEach(button => { button.disabled = true; });
    status.textContent = 'Выполняется…';
    try {
      const result = await apiPost('/api/operator/' + endpoint, currentSettingsFromForm());
      status.textContent = endpoint === 'settings' ? 'Настройки сохранены.' :
        `OBS доступен. Studio Mode ${result.studioModeEnabled ? 'включён' : 'выключен'}.`;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  saveBtn.addEventListener('click', () => submit('settings', hintEl));
  $('op-save-screens').addEventListener('click', () => submit('settings', $('op-screens-hint')));
  testBtn.addEventListener('click', () => submit('test-connection', hintEl));
  apiGet('/api/operator/settings').then(applySettingsToForm).catch(() => {
    hintEl.textContent = 'Не удалось загрузить настройки OBS.';
  });
})();
