// OBS monitoring and scene controls use the existing server endpoints.
(() => {
  const $ = id => document.getElementById(id);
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
  const scenesMetaEl = $('op-scenes-meta');

  const hintEl = $('op-obs-hint');
  const reconnectBtn = $('op-reconnect');
  let connected = false;
  let readingScenes = false;
  let settings = null;
  let timer = null;
  let programObjUrl = null;
  let previewObjUrl = null;
  // OBS scenes hotkeys
  let scenes = [];
  let studioModeEnabled = false;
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
    if (readingScenes) return;
    readingScenes = true;
    try {
      const r = await apiGet('/api/operator/scenes');
      if (!r || !r.ok) return;
      scenes = Array.isArray(r.scenes) ? r.scenes : [];
      studioModeEnabled = Boolean(r.studioModeEnabled);
      currentProgramSceneName = r.currentProgramSceneName || '';
      currentPreviewSceneName = r.currentPreviewSceneName || '';
      renderSceneHotkeys();
    } catch {
      scenes = [];
      renderSceneHotkeys();
    } finally {
      readingScenes = false;
    }
  }

  async function switchSceneByIndex(index) {
    if (!connected || !scenes[index]) return;
    try {
      // Studio ON: switch Preview scenes (then Transition)
      // Studio OFF: switch Program directly
      const target = studioModeEnabled ? 'preview' : 'program';
      await apiPost('/api/operator/switch-scene', { sceneName: scenes[index].sceneName, target });
      // refresh state for highlighting
      setTimeout(loadScenes, 150);
    } catch (e) {
      // optional: show in hint
      if (hintEl) hintEl.textContent = String(e?.message || e || 'Failed to switch scene');
    }
  }

  async function triggerTransition() {
    if (!connected || !studioModeEnabled) return;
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
    previewCardEl.hidden = !studioModeEnabled;

    // Update small labels to reduce confusion.
    if (scenesMetaEl) scenesMetaEl.textContent = studioModeEnabled ? 'Выбор сцены → Preview' : 'Выбор сцены → Program';

    // Transition button is only meaningful in Studio Mode.
    if (transitionBtnEl) {
      transitionBtnEl.hidden = !studioModeEnabled;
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
      btn.textContent = `${i + 1} · ${name}${isOnAir ? ' · Program' : ''}`;
      btn.setAttribute('aria-pressed', Boolean(isActive));
      btn.addEventListener('click', () => switchSceneByIndex(i));
      sceneHotkeysEl.appendChild(btn);
    }
  }

  function setObsPill(stateText, kind) {
    if (obsStateEl) obsStateEl.textContent = stateText;
    if (!obsPillEl) return;
    obsPillEl.classList.remove('ok', 'warn', 'bad');
    if (kind) obsPillEl.classList.add(kind);
  }

  const apiGet = OverlayCommands.request;
  function apiPost(url, body) {
    return OverlayCommands.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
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
    if (!connected || (kind === 'preview' && !studioModeEnabled)) {
      // Variant #3: when Studio Mode is OFF we don't show Preview at all.
      return;
    }
    const box = kind === 'program' ? programBox : previewBox;
    const sceneEl = kind === 'program' ? programSceneEl : previewSceneEl;
    const updEl = kind === 'program' ? programUpdatedEl : previewUpdatedEl;

    if (!box) return;

    const r = await EventContext.fetch(url, { cache: 'no-store' });
    if (r.status === 204) {
      // Preview endpoint returns 204 when Studio Mode is OFF.
      // Program should ideally never be 204, but handle defensively.
      const msg = (kind === 'preview') ? 'Studio Mode выключен' : 'Нет кадра Program';
      box.innerHTML = `<div class="operator-preview-placeholder">${msg}</div>`;
      if (sceneEl) sceneEl.textContent = '—';
      if (updEl) updEl.textContent = '—';
      return;
    }
    if (!r.ok) {
      box.innerHTML = `<div class="operator-preview-placeholder">Нет кадра ${kind === 'program' ? 'Program' : 'Preview'}</div>`;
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

    if (sceneEl) sceneEl.textContent = sceneName || '—';
    if (updEl) updEl.textContent = new Date().toLocaleTimeString();
  }

  async function refreshStatus() {
    try {
      const status = await apiGet('/api/operator/obs-status');
      const wasConnected = connected;
      connected = status.connected;
      studioModeEnabled = connected && status.studioModeEnabled;
      if (!connected) {
        setObsPill('не подключён', 'warn');
        obsPillEl.title = status.lastErrorMessage || '';
        scenes = [];
      } else {
        setObsPill(status.stale ? 'нет свежих данных' : 'подключён', status.stale ? 'warn' : 'ok');
        obsPillEl.title = '';
      }
      $('op-studio').textContent = connected ? (studioModeEnabled ? 'Studio Mode · вкл.' : 'Studio Mode · выкл.') : 'Studio Mode · —';
      $('op-obs-feed').hidden = !connected;
      $('op-obs-offline').hidden = connected;
      renderSceneHotkeys();
      if (connected && !wasConnected && !scenes.length) loadScenes();
    } catch {
      connected = false;
      setObsPill('нет данных', 'warn');
      $('op-studio').textContent = 'Studio Mode · —';
      $('op-obs-feed').hidden = true;
      $('op-obs-offline').hidden = false;
    }
  }

  function restartScreenshotLoop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    const intervalSec = Math.max(0.25, Number(settings?.screenshotIntervalSec || 1));
    const auto = Boolean(settings?.autoRefreshScreenshots);
    $('op-obs-snapshot-mode').hidden = auto;
    if (!auto) return;

    fetchAndShowImage('/api/operator/program.jpg', 'program').catch(() => {});
    fetchAndShowImage('/api/operator/preview.jpg', 'preview').catch(() => {});

    timer = setInterval(() => {
      fetchAndShowImage('/api/operator/program.jpg', 'program').catch(() => {});
      fetchAndShowImage('/api/operator/preview.jpg', 'preview').catch(() => {});
    }, Math.round(intervalSec * 1000));
  }

  async function initialize() {
    try { settings = await apiGet('/api/operator/settings'); } catch {}
    await loadScenes();
    await refreshStatus();
    restartScreenshotLoop();
  }

  reconnectBtn.addEventListener('click', async () => {
    reconnectBtn.disabled = true;
    try {
      await apiPost('/api/operator/reconnect', {});
      hintEl.textContent = '';
    } catch (error) {
      hintEl.textContent = error.message;
    } finally {
      await refreshStatus();
      reconnectBtn.disabled = false;
    }
  });
  initialize();
  setInterval(refreshStatus, 2000);
  setInterval(loadScenes, 3000);
  document.addEventListener('keydown', (event) => {
    if (!connected || !studioModeEnabled || event.repeat || event.ctrlKey || event.metaKey ||
        event.altKey || event.defaultPrevented || isTypingInField(event) || document.querySelector('dialog[open]')) return;
    if (event.key.toLowerCase() === 't') {
      event.preventDefault();
      triggerTransition();
    } else if (/^[1-5]$/.test(event.key) && Number(event.key) <= scenes.length) {
      event.preventDefault();
      switchSceneByIndex(Number(event.key) - 1);
    }
  });
})();
