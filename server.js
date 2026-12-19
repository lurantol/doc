// server.js
const express = require('express');
const os = require('os');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { readJson: loadJson, writeJson: saveJson } = require('./project-files');
const { createProjects, ProjectError } = require('./project-store');
// OBS websocket client is loaded lazily via dynamic import.
// Reason: obs-websocket-js v5 is ESM-only and cannot be loaded via require() in CommonJS.
let obsClient = null;
let obsLibLoaded = false;
let obsLibLoadError = '';

async function getObsClient() {
  if (obsClient) return { ok: true, client: obsClient };
  if (obsLibLoadError) return { ok: false, error: obsLibLoadError };
  try {
    const mod = await import('obs-websocket-js');
    const OBSWebSocket = mod?.default || mod;
    obsClient = new OBSWebSocket();
    obsLibLoaded = true;

    // Wire connection lifecycle events
    obsClient.on('ConnectionClosed', () => {
      obsConnected = false;
      obsLastErrorAt = Date.now();
      obsLastErrorMessage = 'Connection closed';
    });
    obsClient.on('error', (err) => {
      obsConnected = false;
      obsLastErrorAt = Date.now();
      obsLastErrorMessage = String(err?.message || err || 'OBS error');
    });

    return { ok: true, client: obsClient };
  } catch (e) {
    obsLibLoaded = false;
    obsLibLoadError = String(e?.message || e || 'Failed to load obs-websocket-js');
    return { ok: false, error: obsLibLoadError };
  }
}

const app = express();
const PORT = 3000;

const dataDir = path.join(__dirname, 'data');
const outDir = path.join(__dirname, 'out');
const publicDir = path.join(__dirname, 'public');
const projects = createProjects({ dataDir, outDir, legacyFonts: path.join(publicDir, 'fonts') });
let obsCommands = 0;

const operatorSettingsPath = path.join(dataDir, 'operator-settings.json');
let operatorSettings = {
  obsHost: 'localhost',
  obsPort: 4455,
  obsPassword: '',
  screenshotIntervalSec: 1,
  screenshotQuality: 70,
  screenshotWidth: 1280,
  screenshotHeight: 720,
  previewOnlyIfStudioMode: true,
  autoRefreshScreenshots: true
};
// Overlay state (drives Browser Overlay rendering + animations)
// OBS connection state
let obs = null;
let obsConnected = false;
let obsLastOkAt = 0;
let obsLastErrorAt = 0;
let obsLastErrorMessage = '';

// -------------------------
// OBS WebSocket (Stage 2)
// -------------------------

function getObsWsUrl() {
  const host = operatorSettings.obsHost || 'localhost';
  const port = operatorSettings.obsPort || 4455;
  return `ws://${host}:${port}`;
}

async function ensureObsConnected() {
  const loaded = await getObsClient();
  if (!loaded.ok) {
    obsLastErrorAt = Date.now();
    obsLastErrorMessage = loaded.error || 'obs-websocket-js is not available';
    return { ok: false, error: obsLastErrorMessage };
  }
  obs = loaded.client;
  if (obsConnected) return { ok: true };
  try {
    const url = getObsWsUrl();
    await obs.connect(url, operatorSettings.obsPassword || undefined);
    obsConnected = true;
    obsLastOkAt = Date.now();
    obsLastErrorMessage = '';
    return { ok: true };
  } catch (e) {
    obsConnected = false;
    obsLastErrorAt = Date.now();
    obsLastErrorMessage = String(e?.message || e || 'Failed to connect');
    return { ok: false, error: obsLastErrorMessage };
  }
}

async function getStudioModeEnabled() {
  const c = await ensureObsConnected();
  if (!c.ok) return { ok: false, error: c.error };
  try {
    const r = await obs.call('GetStudioModeEnabled');
    obsLastOkAt = Date.now();
    return { ok: true, studioModeEnabled: Boolean(r.studioModeEnabled) };
  } catch (e) {
    obsLastErrorAt = Date.now();
    obsLastErrorMessage = String(e?.message || e || 'GetStudioModeEnabled failed');
    return { ok: false, error: obsLastErrorMessage };
  }
}

function decodeObsImageData(imageData) {
  // imageData is a dataURL: data:image/jpeg;base64,....
  const s = String(imageData || '');
  const idx = s.indexOf('base64,');
  if (idx === -1) return null;
  const b64 = s.slice(idx + 'base64,'.length);
  try {
    return Buffer.from(b64, 'base64');
  } catch {
    return null;
  }
}

async function getSceneScreenshot(sceneName) {
  const c = await ensureObsConnected();
  if (!c.ok) return { ok: false, error: c.error };
  try {
    const r = await obs.call('GetSourceScreenshot', {
      sourceName: sceneName,
      imageFormat: 'jpg',
      imageWidth: operatorSettings.screenshotWidth,
      imageHeight: operatorSettings.screenshotHeight,
      imageCompressionQuality: operatorSettings.screenshotQuality,
    });
    obsLastOkAt = Date.now();
    const buf = decodeObsImageData(r.imageData);
    if (!buf) return { ok: false, error: 'Failed to decode screenshot' };
    return { ok: true, buffer: buf };
  } catch (e) {
    obsLastErrorAt = Date.now();
    obsLastErrorMessage = String(e?.message || e || 'GetSourceScreenshot failed');
    return { ok: false, error: obsLastErrorMessage };
  }
}

async function getProgramInfoAndScreenshot() {
  const c = await ensureObsConnected();
  if (!c.ok) return { ok: false, error: c.error };
  try {
    const r = await obs.call('GetCurrentProgramScene');
    obsLastOkAt = Date.now();
    const scene = r.currentProgramSceneName || r.currentProgramSceneName === '' ? r.currentProgramSceneName : r.sceneName;
    const ss = await getSceneScreenshot(scene);
    if (!ss.ok) return { ok: false, error: ss.error };
    return { ok: true, sceneName: scene, buffer: ss.buffer };
  } catch (e) {
    obsLastErrorAt = Date.now();
    obsLastErrorMessage = String(e?.message || e || 'GetCurrentProgramScene failed');
    return { ok: false, error: obsLastErrorMessage };
  }
}

async function getPreviewInfoAndScreenshot() {
  const studio = await getStudioModeEnabled();
  if (!studio.ok) return { ok: false, error: studio.error };
  if (!studio.studioModeEnabled && operatorSettings.previewOnlyIfStudioMode) {
    return { ok: true, studioModeEnabled: false, noPreview: true };
  }
  const c = await ensureObsConnected();
  if (!c.ok) return { ok: false, error: c.error };
  if (!studio.studioModeEnabled) {
    // Studio mode disabled but user still wants preview -> show current program as preview fallback
    const prog = await getProgramInfoAndScreenshot();
    if (!prog.ok) return { ok: false, error: prog.error };
    return { ok: true, studioModeEnabled: false, sceneName: prog.sceneName, buffer: prog.buffer };
  }
  try {
    const r = await obs.call('GetCurrentPreviewScene');
    obsLastOkAt = Date.now();
    const scene = r.currentPreviewSceneName || r.sceneName;
    const ss = await getSceneScreenshot(scene);
    if (!ss.ok) return { ok: false, error: ss.error };
    return { ok: true, studioModeEnabled: true, sceneName: scene, buffer: ss.buffer };
  } catch (e) {
    obsLastErrorAt = Date.now();
    obsLastErrorMessage = String(e?.message || e || 'GetCurrentPreviewScene failed');
    return { ok: false, error: obsLastErrorMessage };
  }
}

async function getSceneListAndCurrent() {
  const c = await ensureObsConnected();
  if (!c.ok) return { ok: false, error: c.error };
  try {
    const studio = await getStudioModeEnabled();
    const list = await obs.call('GetSceneList');
    const prog = await obs.call('GetCurrentProgramScene');
    let prev = null;
    if (studio.ok && studio.studioModeEnabled) {
      prev = await obs.call('GetCurrentPreviewScene');
    }
    obsLastOkAt = Date.now();
    return {
      ok: true,
      studioModeEnabled: studio.ok ? Boolean(studio.studioModeEnabled) : false,
      currentProgramSceneName: prog.currentProgramSceneName || prog.sceneName || '',
      currentPreviewSceneName: prev ? (prev.currentPreviewSceneName || prev.sceneName || '') : '',
      scenes: Array.isArray(list.scenes) ? list.scenes.map(s => ({ sceneName: s.sceneName })) : []
    };
  } catch (e) {
    obsLastErrorAt = Date.now();
    obsLastErrorMessage = String(e?.message || e || 'GetSceneList failed');
    return { ok: false, error: obsLastErrorMessage };
  }
}

async function setObsScene(sceneName, target) {
  const c = await ensureObsConnected();
  if (!c.ok) return { ok: false, error: c.error };
  const name = String(sceneName || '').trim();
  if (!name) return { ok: false, error: 'Scene name is empty' };

  let t = String(target || 'auto');
  if (t !== 'preview' && t !== 'program' && t !== 'auto') t = 'auto';

  try {
    if (t === 'auto') {
      const studio = await getStudioModeEnabled();
      t = (studio.ok && studio.studioModeEnabled) ? 'preview' : 'program';
    }
    if (t === 'preview') {
      await obs.call('SetCurrentPreviewScene', { sceneName: name });
    } else {
      await obs.call('SetCurrentProgramScene', { sceneName: name });
    }
    obsLastOkAt = Date.now();
    return { ok: true, target: t };
  } catch (e) {
    obsLastErrorAt = Date.now();
    obsLastErrorMessage = String(e?.message || e || 'Set scene failed');
    return { ok: false, error: obsLastErrorMessage };
  }
}

async function triggerObsTransition() {
  const studio = await getStudioModeEnabled();
  if (!studio.ok) return { ok: false, error: studio.error };
  if (!studio.studioModeEnabled) return { ok: false, error: 'Studio mode is disabled' };

  const c = await ensureObsConnected();
  if (!c.ok) return { ok: false, error: c.error };
  try {
    await obs.call('TriggerStudioModeTransition');
    obsLastOkAt = Date.now();
    return { ok: true };
  } catch (e) {
    obsLastErrorAt = Date.now();
    obsLastErrorMessage = String(e?.message || e || 'Transition failed');
    return { ok: false, error: obsLastErrorMessage };
  }
}

async function disconnectObs() {
  // If client has never been loaded, nothing to disconnect.
  if (!obsClient && !obs) {
    obsConnected = false;
    return;
  }
  const client = obs || obsClient;
  try {
    await client.disconnect();
  } catch {}
  obsConnected = false;
}

function normalizeOperatorSettings(input) {
  const s = (input && typeof input === 'object') ? input : {};
  const obsHost = String(s.obsHost ?? operatorSettings.obsHost).trim() || operatorSettings.obsHost;
  const obsPort = clampInt(s.obsPort ?? operatorSettings.obsPort, 1, 65535, operatorSettings.obsPort);
  const obsPassword = String(s.obsPassword ?? operatorSettings.obsPassword);
  const screenshotIntervalSec = clampInt(s.screenshotIntervalSec ?? operatorSettings.screenshotIntervalSec, 1, 30, operatorSettings.screenshotIntervalSec);
  const screenshotQuality = clampInt(s.screenshotQuality ?? operatorSettings.screenshotQuality, 1, 100, operatorSettings.screenshotQuality);
  const screenshotWidth = clampInt(s.screenshotWidth ?? operatorSettings.screenshotWidth, 320, 3840, operatorSettings.screenshotWidth);
  const screenshotHeight = clampInt(s.screenshotHeight ?? operatorSettings.screenshotHeight, 240, 2160, operatorSettings.screenshotHeight);
  const previewOnlyIfStudioMode = Boolean(s.previewOnlyIfStudioMode ?? operatorSettings.previewOnlyIfStudioMode);
  const autoRefreshScreenshots = Boolean(s.autoRefreshScreenshots ?? operatorSettings.autoRefreshScreenshots);
  return { obsHost, obsPort, obsPassword, screenshotIntervalSec, screenshotQuality, screenshotWidth, screenshotHeight, previewOnlyIfStudioMode, autoRefreshScreenshots };
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

// Express
app.use(cors());
app.post('/api/projects/import', express.json({ limit: '12mb' }), (req, res) => {
  res.status(201).json({ project: projects.import(req.body) });
});
app.use(express.json());

// Prevent stale data in browser UIs (Safari can cache fetch GETs aggressively).
// All API responses represent live operator state and should be treated as non-cacheable.
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

app.get('/', (req, res) => res.sendFile(path.join(publicDir, 'projects.html')));
app.get('/prepare', (req, res) => res.sendFile(path.join(publicDir, 'index.html')));
app.get('/operator', (req, res) => res.sendFile(path.join(publicDir, 'operator.html')));

app.get('/api/projects', (req, res) => res.json({ projects: projects.list(), ...projects.selection() }));
app.get('/api/projects/context', (req, res) => {
  const selection = projects.selection();
  const id = req.query.project || (req.query.view === 'operator'
    ? selection.liveId : selection.lastOpenedId || selection.liveId);
  const project = id ? projects.get(id) : null;
  if (project) projects.runtime(id);
  res.json({ ...selection, project });
});
app.post('/api/projects', (req, res) => res.status(201).json({ project: projects.create(req.body) }));
app.get('/api/projects/:id', (req, res) => res.json({ project: projects.get(req.params.id) }));
app.patch('/api/projects/:id', (req, res) => res.json({ project: projects.edit(req.params.id, req.body) }));
app.post('/api/projects/:id/open', (req, res) => res.json({ project: projects.open(req.params.id) }));
app.post('/api/projects/:id/duplicate', (req, res) => res.status(201).json({ project: projects.duplicate(req.params.id, req.body) }));
app.get('/api/projects/:id/export', (req, res) => {
  const bundle = projects.export(req.params.id);
  res.attachment(`festival-${req.params.id}.json`).json(bundle);
});
app.post('/api/projects/:id/activate', (req, res) => {
  if (req.body?.confirm !== true) throw new ProjectError(400, 'Подтвердите смену эфирного проекта.');
  if (obsCommands) throw new ProjectError(409, 'Дождитесь завершения команды OBS.');
  res.json({ project: projects.activate(req.params.id, req.body.airRevision), ...projects.selection() });
});

function sendAsset(res, id, name) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (name === 'fonts.css') projects.runtime(id);
  res.sendFile(projects.assetPath(id, name));
}
app.get('/api/project-assets/:id/:file', (req, res) => sendAsset(res, req.params.id, req.params.file));
app.get('/fonts/:file', (req, res) => {
  const id = req.query.project || projects.selection().liveId;
  if (!id && req.params.file === 'fonts.css') return res.type('css').send('');
  sendAsset(res, id, req.params.file);
});

function requireLive(req, projectId) {
  const { liveId, airRevision } = projects.selection();
  if (!req.get('X-Event-Project') && projects.legacyWrites()) return;
  if (!liveId || projectId !== liveId || req.get('X-Event-Air') !== String(airRevision)) {
    throw new ProjectError(409, 'Эфирный проект сменился. Откройте пульт активного проекта.');
  }
}

const scopedApi = /^\/api\/(?:state|overlay-state|overlay-settings|event-queue|event-readiness|fonts(?:\/upload)?|contests|participants|round-buttons|specials(?:\/[^/]+)?|contest-participants|import\/participants\/(?:preview|confirm)|onair\/(?:finals|rounds|special)|next|reset\/(?:next|onair)|operator\/(?:history|undo|redo|clear|reset-all|hide|show|finals|set))\/?$/;
const liveMutation = /^\/api\/(?:onair\/|next\/?$|reset\/|operator\/(?:undo|redo|clear|reset-all|hide|show|set)\/?$)/;
app.use((req, res, next) => {
  if (!scopedApi.test(req.path)) return next();
  const selection = projects.selection();
  const header = req.get('X-Event-Project');
  const reading = req.method === 'GET' || req.method === 'HEAD';
  const id = header || (reading ? req.query.project : null) || selection.liveId;
  if (!id && reading) {
    if (req.path === '/api/state') return res.json({ currentTitle: '', currentPair: '', nextTitle: '', nextBlock: null });
    if (req.path === '/api/overlay-state') return res.json({ applyId: 0, hidden: true });
    if (req.path === '/api/overlay-settings') return res.json({});
  }
  if (!id) throw new ProjectError(409, 'Выберите проект мероприятия.');
  const project = projects.get(id);
  if (!reading) {
    if (!header && !projects.legacyWrites()) throw new ProjectError(409, 'Откройте проект заново для изменения данных.');
    if (project.status === 'archived') throw new ProjectError(409, 'Архивный проект доступен только для чтения.');
    if (liveMutation.test(req.path)) requireLive(req, id);
    if (req.path !== '/api/import/participants/preview') res.on('finish', () => {
      if (res.statusCode < 200 || res.statusCode >= 300) return;
      try { projects.touch(id); } catch (error) { console.error('Не обновлена дата проекта:', error.message); }
    });
  }
  res.setHeader('X-Event-Project', id);
  res.setHeader('X-Event-Air', String(selection.airRevision));
  projects.runtime(id).router(req, res, next);
});

function liveObs(handler) {
  return async (req, res, next) => {
    try { requireLive(req, req.get('X-Event-Project')); }
    catch (error) { return next(error); }
    obsCommands++;
    try { await handler(req, res); }
    catch (error) { next(error); }
    finally { obsCommands--; }
  };
}

// -------------------------
// Operator Mode API (Stage 2)
// -------------------------
app.get('/api/operator/settings', (req, res) => {
  res.json(operatorSettings);
});

app.post('/api/operator/settings', (req, res) => {
  operatorSettings = normalizeOperatorSettings(req.body);
  saveJson(operatorSettingsPath, operatorSettings);
  res.json({ ok: true, operatorSettings });
});

app.post('/api/operator/test-connection', async (req, res) => {
  // Optional one-off override in body
  if (req.body && typeof req.body === 'object' && Object.keys(req.body).length) {
    operatorSettings = normalizeOperatorSettings({ ...operatorSettings, ...req.body });
    saveJson(operatorSettingsPath, operatorSettings);
  }
  const r = await ensureObsConnected();
  if (!r.ok) return res.status(500).json({ ok: false, error: r.error });
  const studio = await getStudioModeEnabled();
  res.json({ ok: true, studioModeEnabled: studio.ok ? studio.studioModeEnabled : false });
});

app.post('/api/operator/reconnect', async (req, res) => {
  await disconnectObs();
  const r = await ensureObsConnected();
  if (!r.ok) return res.status(500).json({ ok: false, error: r.error });
  res.json({ ok: true });
});

app.get('/api/operator/obs-status', async (req, res) => {
  // Load obs-websocket-js lazily so the UI can distinguish between
  // missing dependency and just-not-connected-yet.
  const loaded = await getObsClient();
  const obsAvailable = Boolean(loaded.ok);
  if (loaded.ok) obs = loaded.client;
  const now = Date.now();
  const staleMs = (operatorSettings.screenshotIntervalSec * 1000 * 3) || 3000;
  const isStale = obsConnected && obsLastOkAt && (now - obsLastOkAt > staleMs);
  let studioModeEnabled = false;
  if (obsConnected) {
    const studio = await getStudioModeEnabled();
    if (studio.ok) studioModeEnabled = studio.studioModeEnabled;
  }
  res.json({
    obsAvailable: obsAvailable,
    connected: obsConnected,
    stale: Boolean(isStale),
    lastOkAt: obsLastOkAt,
    lastErrorAt: obsLastErrorAt,
    lastErrorMessage: obsLastErrorMessage,
    studioModeEnabled
  });
});

// Scenes (hotkeys)
app.get('/api/operator/scenes', async (req, res) => {
  const r = await getSceneListAndCurrent();
  if (!r.ok) return res.status(503).json({ ok: false, error: r.error });
  res.json(r);
});

app.post('/api/operator/switch-scene', liveObs(async (req, res) => {
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  let sceneName = body.sceneName;
  if (!sceneName && Number.isFinite(body.index)) {
    const list = await getSceneListAndCurrent();
    if (!list.ok) return res.status(503).json({ ok: false, error: list.error });
    const idx = Math.max(0, Math.min(list.scenes.length - 1, Number(body.index)));
    sceneName = list.scenes[idx]?.sceneName;
  }
  const target = body.target || 'auto';
  const r = await setObsScene(sceneName, target);
  if (!r.ok) return res.status(500).json({ ok: false, error: r.error });
  res.json({ ok: true, target: r.target });
}));

app.post('/api/operator/transition', liveObs(async (req, res) => {
  const r = await triggerObsTransition();
  if (!r.ok) return res.status(500).json({ ok: false, error: r.error });
  res.json({ ok: true });
}));

app.get('/api/operator/program.jpg', async (req, res) => {
  const r = await getProgramInfoAndScreenshot();
  if (!r.ok) return res.status(503).json({ ok: false, error: r.error });
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-OBS-Scene', encodeURIComponent(r.sceneName || ''));
  res.send(r.buffer);
});

app.get('/api/operator/preview.jpg', async (req, res) => {
  const r = await getPreviewInfoAndScreenshot();
  if (!r.ok) return res.status(503).json({ ok: false, error: r.error });
  if (r.noPreview) return res.status(204).end();
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-OBS-Scene', encodeURIComponent(r.sceneName || ''));
  res.send(r.buffer);
});


operatorSettings = normalizeOperatorSettings(loadJson(operatorSettingsPath, operatorSettings));
app.use(express.static(publicDir));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof ProjectError) return res.status(error.status).json({ ok: false, error: error.message });
  if (error.type === 'entity.too.large') return res.status(413).json({ ok: false, error: 'Файл превышает допустимый размер.' });
  if (error.type === 'entity.parse.failed') return res.status(400).json({ ok: false, error: 'Некорректный JSON.' });
  console.error(error);
  res.status(500).json({ ok: false, error: 'Не удалось прочитать или сохранить данные.' });
});

function getLocalIPv4s() {
  const nets = os.networkInterfaces();
  const results = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net && net.family === 'IPv4' && !net.internal) results.push(net.address);
    }
  }
  // unique
  return Array.from(new Set(results));
}

if (require.main === module) {
  app.listen(PORT, () => {
    const ips = getLocalIPv4s();
    console.log(`Server listening:`);
    console.log(`- Local: http://127.0.0.1:${PORT}`);
    console.log(`- Local: http://localhost:${PORT}`);
    ips.forEach(ip => console.log(`- LAN:   http://${ip}:${PORT}`));
    console.log('Browser Source URLs:');
    const baseHosts = ['127.0.0.1', 'localhost', ...ips];
    baseHosts.forEach(host => {
      console.log(`- Current: http://${host}:${PORT}/overlay.html?mode=current`);
      console.log(`- Next:    http://${host}:${PORT}/overlay.html?mode=next`);
    });
  });
}

module.exports = app;
