// Operator Mode (Stages 2-5)
// - Standalone page: /operator
// - OBS WebSocket status + Program/Preview screenshots via server APIs
// - Finals-only quick dancer pick
// - History Undo/Redo
// - Apply leader/follower separately (animations handled by Browser Overlay)

(function () {
  const $ = (id) => document.getElementById(id);

  // Subtabs
  const subtabBtns = document.querySelectorAll('.operator-tab-btn');
  const subtabs = document.querySelectorAll('.operator-subtab');
  subtabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const sub = btn.dataset.subtab;
      subtabBtns.forEach(b => b.classList.remove('active'));
      subtabs.forEach(s => s.classList.remove('active'));
      btn.classList.add('active');
      const el = document.getElementById('operator-subtab-' + sub);
      if (el) el.classList.add('active');
    });
  });

  // Elements
  const obsStateEl = $('op-obs-state');
  const obsPillEl = $('op-obs-pill');

  const programBox = $('op-program-preview');
  const previewBox = $('op-preview-preview');
  const programSceneEl = $('op-program-scene');
  const previewSceneEl = $('op-preview-scene');
  const programUpdatedEl = $('op-program-updated');
  const previewUpdatedEl = $('op-preview-updated');
  const sceneHotkeysEl = $('op-scene-hotkeys');
  const transitionBtnEl = $('op-transition');
  const previewCardEl = $('op-preview-card');
  const previewTitleEl = $('op-preview-title');
  const previewMetaEl = $('op-preview-meta');
  const scenesMetaEl = $('op-scenes-meta');

  const hostEl = $('op-host') || $('op-obs-host');
  const portEl = $('op-port') || $('op-obs-port');
  const passEl = $('op-password') || $('op-obs-password');
  const testBtn = $('op-test-conn') || $('op-test');
  const saveBtn = $('op-save-settings') || $('op-save');
  const reconnectBtn = $('op-reconnect');

  const intervalEl = $('op-interval') || $('op-shot-interval');
  const qualityEl = $('op-quality') || $('op-shot-quality');
  const resEl = $('op-resolution') || $('op-shot-resolution');
  const previewOnlyEl = $('op-preview-only-studio');
  const autoRefreshEl = $('op-auto-refresh');

  const hintEl = $('op-conn-hint');

  // Operator controls
  const btnUndo = $('op-prev');
  const btnRedo = $('op-next');
  const btnClear = $('op-clear');
  const btnHide = $('op-hide');
  const cancelBtn = $('op-modal-cancel');
  const btnApplyTitle = $('op-apply-title');
  const commandStatus = $('op-command-status');
  const commands = OverlayCommands.createRunner(() => document.querySelectorAll(
    '.operator-controls-card button, .operator-dancers-card button, .operator-dancers-card select, .operator-dancers-card input'
  ));

  // Draft controls
  const divisionSelect = $('op-division-select');
  const withoutPairEl = $('op-without-pair');
  const leaderListEl = $('op-leader-list');
  const followerListEl = $('op-follower-list');
  const selectedPairEl = $('op-selected-pair');
  const btnSwap = $('op-swap');
  const btnCleanPair = $('op-clean-pair');
  const btnApplyLeader = $('op-apply-leader');
  const btnApplyFollower = $('op-apply-follower');
  const btnApplyBoth = $('op-apply-both');

  const currentTitleEl = $('op-current-title');

  // Always show overlay text as plain captions (useful even when screenshots are small)
  const programCaptionTitleEl = $('op-program-caption-title');
  const programCaptionPairEl = $('op-program-caption-pair');

  const historyEl = $('op-history');

  // State
  let settings = null;
  let timer = null;
  let programObjUrl = null;
  let previewObjUrl = null;

  let finals = []; // [{id,name,leaders,followers}]
  let selected = {
    divisionId: '',
    withoutPair: false,
    leaderNumber: null,
    followerNumber: null,
    leaderName: '',
    followerName: ''
  };

  let lastOverlayState = null;
  let overlayRequest = 0;

  // OBS scenes hotkeys
  let scenes = [];
  let studioModeEnabled = false;
  // Default layout until we get real status from OBS.
  document.body.classList.add('studio-off');
  let currentProgramSceneName = '';
  let currentPreviewSceneName = '';

  function isTypingInField(e) {
    const t = e.target;
    if (!t) return false;
    const tag = String(t.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (t.isContentEditable) return true;
    return false;
  }

  async function loadScenes() {
    try {
      const r = await apiGet('/api/operator/scenes');
      if (!r || !r.ok) return;
      scenes = Array.isArray(r.scenes) ? r.scenes : [];
      studioModeEnabled = Boolean(r.studioModeEnabled);
      currentProgramSceneName = r.currentProgramSceneName || '';
      currentPreviewSceneName = r.currentPreviewSceneName || '';
      renderSceneHotkeys();
    } catch {
      // ignore
    }
  }

  async function switchSceneByIndex(index) {
    try {
      // Studio ON: switch Preview scenes (then Transition)
      // Studio OFF: switch Program directly
      const target = studioModeEnabled ? 'preview' : 'program';
      await apiPost('/api/operator/switch-scene', { index, target });
      // refresh state for highlighting
      setTimeout(loadScenes, 150);
    } catch (e) {
      // optional: show in hint
      if (hintEl) hintEl.textContent = String(e?.message || e || 'Failed to switch scene');
    }
  }

  async function triggerTransition() {
    try {
      await apiPost('/api/operator/transition', {});
      // refresh state for highlighting
      setTimeout(loadScenes, 150);
    } catch (e) {
      if (hintEl) hintEl.textContent = String(e?.message || e || 'Failed to transition');
    }
  }

  if (transitionBtnEl) {
    transitionBtnEl.addEventListener('click', triggerTransition);
  }

  function renderSceneHotkeys() {
    if (!sceneHotkeysEl) return;
    // Variant 3 UI:
    // - Scene buttons are ALWAYS visible (if scenes exist) in the right column.
    // - Studio ON: show PREVIEW + scenes + Transition.
    // - Studio OFF: hide PREVIEW, show only scenes (no Transition).

    const hasScenes = scenes.length > 0;
    sceneHotkeysEl.style.display = hasScenes ? '' : 'none';
    sceneHotkeysEl.innerHTML = '';

    // Toggle PREVIEW card based on Studio Mode.
    if (previewCardEl) previewCardEl.style.display = studioModeEnabled ? '' : 'none';

    // Layout: collapse grid when Studio Mode is OFF.
    document.body.classList.toggle('studio-on', studioModeEnabled);
    document.body.classList.toggle('studio-off', !studioModeEnabled);

    // Update small labels to reduce confusion.
    if (scenesMetaEl) scenesMetaEl.textContent = studioModeEnabled ? 'Target: Preview' : 'Target: Program';
    if (previewTitleEl) previewTitleEl.textContent = 'PREVIEW';
    if (previewMetaEl) previewMetaEl.style.display = studioModeEnabled ? '' : 'none';

    // Transition button is only meaningful in Studio Mode.
    if (transitionBtnEl) {
      transitionBtnEl.style.display = studioModeEnabled ? '' : 'none';
    }

    if (!hasScenes) return;

    const max = Math.min(10, scenes.length);
    const activeName = studioModeEnabled ? currentPreviewSceneName : currentProgramSceneName;
    for (let i = 0; i < max; i++) {
      const name = scenes[i].sceneName || '';
      const btn = document.createElement('button');
      const isActive = name && name === activeName;
      const isOnAir = name && name === currentProgramSceneName;
      btn.className = 'operator-scene-hotkey'
        + (isActive ? ' active' : '')
        + (isOnAir ? ' onair' : '');
      btn.type = 'button';
      btn.innerHTML = `<div class="k">${i + 1}</div><div class="n">${escapeHtml(name)}</div>`;
      btn.addEventListener('click', () => switchSceneByIndex(i));
      sceneHotkeysEl.appendChild(btn);
    }
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function setObsPill(stateText, kind) {
    if (obsStateEl) obsStateEl.textContent = stateText;
    if (!obsPillEl) return;
    obsPillEl.classList.remove('ok', 'warn', 'bad');
    if (kind) obsPillEl.classList.add(kind);
  }

  async function apiGet(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  }

  async function apiPost(url, body) {
    const r = await fetch(url, {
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

  function ensurePreviewImg(containerEl, id) {
    if (!containerEl) return null;
    let img = containerEl.querySelector('img');
    if (!img) {
      containerEl.innerHTML = '';
      img = document.createElement('img');
      img.id = id;
      img.alt = id;
      img.style.width = '100%';
      img.style.height = '100%';
      // IMPORTANT: use 'contain' so the whole frame is visible.
      // With 'cover' the bottom-left overlay (division/pair) gets cropped.
      img.style.objectFit = 'contain';
      img.style.background = '#000';
      containerEl.appendChild(img);
    }
    return img;
  }

  async function fetchAndShowImage(url, kind) {
    if (kind === 'preview' && !studioModeEnabled) {
      // Variant #3: when Studio Mode is OFF we don't show Preview at all.
      return;
    }
    const box = kind === 'program' ? programBox : previewBox;
    const sceneEl = kind === 'program' ? programSceneEl : previewSceneEl;
    const updEl = kind === 'program' ? programUpdatedEl : previewUpdatedEl;

    if (!box) return;

    const r = await fetch(url, { cache: 'no-store' });
    if (r.status === 204) {
      // Preview endpoint returns 204 when Studio Mode is OFF.
      // Program should ideally never be 204, but handle defensively.
      const msg = (kind === 'preview') ? 'Studio Mode is OFF' : 'Program unavailable';
      box.innerHTML = `<div class="operator-preview-placeholder">${msg}</div>`;
      box.style.removeProperty('--shot-bg');
      if (sceneEl) sceneEl.textContent = '—';
      if (updEl) updEl.textContent = '—';
      return;
    }
    if (!r.ok) {
      box.innerHTML = `<div class="operator-preview-placeholder">${kind.toUpperCase()} unavailable</div>`;
      box.style.removeProperty('--shot-bg');
      if (sceneEl) sceneEl.textContent = '—';
      if (updEl) updEl.textContent = '—';
      return;
    }

    const sceneHeader = r.headers.get('x-obs-scene');
    const sceneName = sceneHeader ? decodeURIComponent(sceneHeader) : '—';
    const blob = await r.blob();

    const img = ensurePreviewImg(box, kind === 'program' ? 'op-program-img' : 'op-preview-img');
    if (!img) return;

    const objUrl = URL.createObjectURL(blob);
    if (kind === 'program') {
      if (programObjUrl) URL.revokeObjectURL(programObjUrl);
      programObjUrl = objUrl;
    } else {
      if (previewObjUrl) URL.revokeObjectURL(previewObjUrl);
      previewObjUrl = objUrl;
    }
    img.src = objUrl;
    // Provide blurred background fill to avoid black side bars on contain.
    box.style.setProperty('--shot-bg', `url("${objUrl}")`);

    if (sceneEl) sceneEl.textContent = sceneName || '—';
    if (updEl) updEl.textContent = new Date().toLocaleTimeString();
  }

  async function refreshStatus() {
    try {
      const st = await apiGet('/api/operator/obs-status');
      if (!st.obsAvailable) {
        setObsPill('server missing obs-websocket-js', 'bad');
        return;
      }
      if (!st.connected) {
        const msg = st.lastErrorMessage ? `disconnected (${st.lastErrorMessage})` : 'disconnected';
        setObsPill(msg, 'bad');
        return;
      }
      if (st.stale) setObsPill('connected (stale)', 'warn');
      else setObsPill('connected', 'ok');
    } catch {
      setObsPill('status error', 'bad');
    }
  }

  function restartScreenshotLoop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    const intervalSec = Math.max(0.25, Number(settings?.screenshotIntervalSec || 1));
    const auto = Boolean(settings?.autoRefreshScreenshots);
    if (!auto) return;

    fetchAndShowImage('/api/operator/program.jpg', 'program').catch(() => {});
    fetchAndShowImage('/api/operator/preview.jpg', 'preview').catch(() => {});

    timer = setInterval(() => {
      fetchAndShowImage('/api/operator/program.jpg', 'program').catch(() => {});
      fetchAndShowImage('/api/operator/preview.jpg', 'preview').catch(() => {});
    }, Math.round(intervalSec * 1000));
  }

  async function loadSettings() {
    try {
      const s = await apiGet('/api/operator/settings');
      settings = s;
      applySettingsToForm(settings);
      restartScreenshotLoop();
    } catch {}
  }

  async function saveSettings() {
    const s = currentSettingsFromForm();
    try {
      await apiPost('/api/operator/settings', s);
      settings = s;
      if (hintEl) hintEl.textContent = 'Saved';
      restartScreenshotLoop();
    } catch (e) {
      if (hintEl) hintEl.textContent = String(e.message || e);
    }
  }

  async function testConnection() {
    const s = currentSettingsFromForm();
    try {
      const r = await apiPost('/api/operator/test-connection', s);
      if (hintEl) hintEl.textContent = r.studioModeEnabled ? 'OK (Studio Mode ON)' : 'OK (Studio Mode OFF)';
      await refreshStatus();
    } catch (e) {
      if (hintEl) hintEl.textContent = String(e.message || e);
      await refreshStatus();
    }
  }

  async function doReconnect() {
    try { await apiPost('/api/operator/reconnect', {}); } catch {}
    await refreshStatus();
  }

  function renderHistory(items, index) {
    if (!historyEl) return;
    if (!Array.isArray(items) || items.length === 0) {
      historyEl.innerHTML = '<div class="operator-history-item">—</div>';
      return;
    }
    const visible = items.slice(Math.max(0, items.length - 25));
    const start = items.length - visible.length;
    const html = visible
      .slice()
      .reverse()
      .map((it, j) => {
        const i = start + (visible.length - 1 - j);
        const active = i === index;
        const t = (it.hidden ? '[HIDDEN] ' : '') + (it.title || '(no title)');
        const p = it.withoutPair ? (it.leader || it.follower || '') : ((it.leader && it.follower) ? `${it.leader} — ${it.follower}` : (it.leader || it.follower || ''));
        return `<div class="operator-history-item ${active ? 'active' : ''}"><div class="h-title">${escapeHtml(t)}</div><div class="h-pair">${escapeHtml(p)}</div></div>`;
      })
      .join('');
    historyEl.innerHTML = html;
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function refreshHistory() {
    try {
      const h = await apiGet('/api/operator/history');
      renderHistory(h.items, h.index);
    } catch {}
  }

  async function refreshOverlayState() {
    const requestId = ++overlayRequest;
    let state = null;
    try {
      state = await OverlayCommands.request('/api/overlay-state');
    } catch {}
    if (requestId !== overlayRequest) return false;
    lastOverlayState = state;
    btnHide.textContent = state?.hidden ? 'Show' : 'Hide';
    currentTitleEl.textContent = OverlayCommands.currentText(state);
    programCaptionTitleEl.textContent = state ? (state.hidden ? 'Скрыт' : state.title || 'Пусто') : 'Состояние недоступно';
    programCaptionPairEl.textContent = !state || state.hidden ? '' : (
      state.withoutPair ? (state.leader || state.follower) : [state.leader, state.follower].filter(Boolean).join(' — ')
    );
    return Boolean(state);
  }

  function overlayCommand(command, success, { payload, onSuccess } = {}) {
    return commands.run('/api/operator/' + command, {
      payload, onSuccess, success, status: commandStatus,
      refresh: async () => {
        const refreshed = await refreshOverlayState();
        refreshHistory();
        return refreshed;
      }
    });
  }

  function resetPick() {
    selected.withoutPair = false;
    selected.leaderNumber = null;
    selected.followerNumber = null;
    selected.leaderName = '';
    selected.followerName = '';
    withoutPairEl.checked = false;
    renderLists();
  }

  function actionHideToggle() {
    if (!lastOverlayState) {
      commandStatus.textContent = 'Состояние недоступно. Дождитесь обновления.';
      return;
    }
    const show = lastOverlayState.hidden;
    overlayCommand(show ? 'show' : 'hide', show ? 'Титр показан.' : 'Титр скрыт.');
  }

  function applySelection(action) {
    if (!selected.divisionId) {
      commandStatus.textContent = 'Выберите финал.';
      return;
    }
    const { divisionId, withoutPair, leaderNumber, followerNumber } = selected;
    if (action === 'setBoth' && !withoutPair && (leaderNumber === null || followerNumber === null)) {
      commandStatus.textContent = 'Выберите обоих участников или примените одно имя.';
      return;
    }
    overlayCommand('set', 'Current опубликован.', {
      payload: { action, divisionId, withoutPair, leaderNumber, followerNumber }
    });
  }

  async function loadFinals() {
    try {
      const r = await apiGet('/api/operator/finals');
      finals = Array.isArray(r.finals) ? r.finals : [];

      if (divisionSelect) {
        if (finals.length === 0) {
          divisionSelect.innerHTML = '<option value="" disabled>(no finals)</option>';
          divisionSelect.value = '';
          divisionSelect.disabled = true;
          selected.divisionId = '';
        } else {
          divisionSelect.disabled = false;
          divisionSelect.replaceChildren(new Option('Select a final', ''), ...finals.map(f => new Option(f.name, f.id)));

          // keep selection if still present
          if (!selected.divisionId || !finals.some(f => f.id === selected.divisionId)) {
            selected.divisionId = finals[0].id;
          }
          divisionSelect.value = selected.divisionId;
        }
      }

      renderLists();
    } catch (e) {
      finals = [];
      selected.divisionId = '';
      if (divisionSelect) {
        divisionSelect.innerHTML = '<option value="" disabled>(failed to load finals)</option>';
        divisionSelect.value = '';
        divisionSelect.disabled = true;
      }
      if (leaderListEl) leaderListEl.innerHTML = '<div class="operator-list-empty">Ошибка загрузки финалов</div>';
      if (followerListEl) followerListEl.innerHTML = '<div class="operator-list-empty">Ошибка загрузки финалов</div>';
      updateSelectedText();
    }
  }

  function getCurrentFinal() {
    return finals.find(f => f.id === selected.divisionId) || null;
  }

  function renderLists() {
    const f = getCurrentFinal();
    const leaders = (f?.leaders || []);
    const followers = (f?.followers || []);

    // Two-column pick lists (no search). Operator should see full configured lists.
    if (leaderListEl) leaderListEl.innerHTML = renderPickList(leaders, 'leader');
    if (followerListEl) followerListEl.innerHTML = renderPickList(followers, 'follower');

    bindPickHandlers();
    updateSelectedText();
  }

  function renderPickList(items, kind) {
    if (!Array.isArray(items) || items.length === 0) {
      return '<div class="operator-list-empty">(no dancers configured)</div>';
    }
    return items.map(p => {
      const active = (kind === 'leader')
        ? (selected.leaderNumber === p.number)
        : (selected.followerNumber === p.number);
      return `<button class="operator-list-item ${active ? 'active' : ''}" data-kind="${kind}" data-number="${p.number}" data-name="${escapeHtml(p.fullName)}">${escapeHtml(p.number)}. ${escapeHtml(p.fullName)}</button>`;
    }).join('');
  }

  function bindPickHandlers() {
    const btns = document.querySelectorAll('.operator-list-item');
    btns.forEach(b => {
      b.addEventListener('click', () => {
        const kind = b.dataset.kind;
        const num = Number(b.dataset.number);
        const name = b.dataset.name ? decodeHtmlEntities(b.dataset.name) : '';
        if (kind === 'leader') {
          selected.leaderNumber = num;
          selected.leaderName = name;
        } else {
          selected.followerNumber = num;
          selected.followerName = name;
        }
        renderLists();
      });
    });
  }

  function decodeHtmlEntities(str) {
    const txt = document.createElement('textarea');
    txt.innerHTML = str;
    return txt.value;
  }

  function updateSelectedText() {
    selected.withoutPair = Boolean(withoutPairEl?.checked);
    const title = getCurrentFinal()?.name || '';
    const l = selected.leaderName || '';
    const f = selected.followerName || '';

    let pairText = '';
    if (selected.withoutPair) pairText = l || f;
    else pairText = (l && f) ? `${l} — ${f}` : (l || f);

    if (selectedPairEl) {
      selectedPairEl.textContent = title ? `${title}: ${pairText || '—'}` : (pairText || '—');
    }

    btnApplyBoth.textContent = selected.withoutPair ? 'Apply solo' : 'Apply pair';
  }

  function swap() {
    const ln = selected.leaderNumber;
    const fn = selected.followerNumber;
    const lname = selected.leaderName;
    const fname = selected.followerName;
    selected.leaderNumber = fn;
    selected.followerNumber = ln;
    selected.leaderName = fname;
    selected.followerName = lname;
    renderLists();
  }

  // Draft changes are local. Only the explicit command buttons publish.
  divisionSelect.addEventListener('change', () => {
    selected.divisionId = divisionSelect.value;
    resetPick();
  });
  withoutPairEl.addEventListener('change', updateSelectedText);
  btnSwap.addEventListener('click', swap);
  cancelBtn.addEventListener('click', () => {
    selected.divisionId = '';
    divisionSelect.value = '';
    resetPick();
    commandStatus.textContent = 'Черновик сброшен.';
  });

  btnCleanPair.addEventListener('click', () => overlayCommand('reset-all', 'Current очищен.'));
  btnApplyLeader.addEventListener('click', () => applySelection('setLeader'));
  btnApplyFollower.addEventListener('click', () => applySelection('setFollower'));
  btnApplyBoth.addEventListener('click', () => applySelection('setBoth'));
  btnApplyTitle.addEventListener('click', () => applySelection('setTitle'));

  btnUndo.addEventListener('click', () => overlayCommand('undo', 'Изменение отменено.'));
  btnRedo.addEventListener('click', () => overlayCommand('redo', 'Изменение повторено.'));
  btnClear.addEventListener('click', () => {
    const clearDraft = selected.divisionId === lastOverlayState?.divisionId;
    overlayCommand('clear', 'Пара очищена.', { onSuccess: clearDraft ? resetPick : undefined });
  });
  btnHide.addEventListener('click', actionHideToggle);

  if (testBtn) testBtn.addEventListener('click', testConnection);
  if (saveBtn) saveBtn.addEventListener('click', saveSettings);
  if (reconnectBtn) reconnectBtn.addEventListener('click', doReconnect);

  // init
  loadSettings().finally(() => {
    // Load the list of finals for the draft controls.
    loadFinals();
    refreshStatus();
    setInterval(refreshStatus, 2000);
    refreshHistory();
    refreshOverlayState();
    setInterval(refreshHistory, 1500);
    setInterval(() => { if (!commands.pending) refreshOverlayState(); }, 1500);

    // Scenes hotkeys (only visible in Studio Mode)
    loadScenes();
    setInterval(loadScenes, 3000);

    document.addEventListener('keydown', (e) => {
      if (!studioModeEnabled) return;
      if (isTypingInField(e)) return;
      const k = String(e.key || '');
      if (k === 't' || k === 'T') {
        e.preventDefault();
        triggerTransition();
        return;
      }
      if (!/^[1-5]$/.test(k)) return;
      const idx = parseInt(k, 10) - 1;
      if (!Number.isFinite(idx)) return;
      if (idx < 0 || idx >= Math.min(5, scenes.length)) return;
      e.preventDefault();
      switchSceneByIndex(idx);
    });
  });
})();
