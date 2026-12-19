const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const XLSX = require('xlsx');
const { parse } = require('csv-parse/sync');
const { readJson: loadJson, writeJson: saveJson, writeAtomic, fileExists, fontExtensions, fontLimit, validAsset, validAssetName } = require('./project-files');

module.exports = function createEventProject({ directory, id, writeLive }) {
  const app = express.Router();
  const outDir = path.join(directory, 'output');
  const fontsDir = path.join(directory, 'assets');
  const fontsDbPath = path.join(directory, 'fonts.json');
  const currentTitleFile = path.join(outDir, 'current_title.txt');
  const currentPairFile = path.join(outDir, 'current_pair.txt');
  const nextTitleFile = path.join(outDir, 'next_title.txt');
  let customFonts = [];
  const importStash = new Map();

  function writeFile(file, data) {
    fs.mkdirSync(outDir, { recursive: true });
    writeAtomic(file, data);
  }
  function readTextFileSafe(file) {
    return fileExists(file) ? fs.readFileSync(file, 'utf8') : '';
  }

  const participantsPath = path.join(directory, 'participants.json');
  const contestsPath = path.join(directory, 'contests.json');
  const contestParticipantsPath = path.join(directory, 'contest-participants.json');
  const roundsButtonsPath = path.join(directory, 'round-buttons.json');
  const specialsPath = path.join(directory, 'specials.json');
  const overlaySettingsPath = path.join(directory, 'overlay-settings.json');
  const overlayStatePath = path.join(directory, "overlay-state.json");
  const historyPath = path.join(directory, "history.json");
  const eventQueuePath = path.join(directory, 'event-queue.json');
  const nextBlockPath = path.join(directory, 'next-block.json');


  // In-memory data
  let participants = []; // [{number, fullName, role}]
  let contests = []; // [{id, name, type: 'finals'|'rounds'}]
  let contestParticipants = {}; // { contestId: [numbers...] }
  let roundButtons = []; // ['Heat 1', 'Heat 2', ...]
  let specials = []; // [{id, name, items:[...] }]
  let eventQueue = [];
  let publishedNext = null;

  let overlaySettings = {
    titleFontFamily: "system-ui",
    pairFontFamily: "system-ui",
    titleSizePx: 48,
    pairSizePx: 40,
    titlePairGapPx: 8,
    titleColor: "#ffffff",
    pairColor: "#ffffff",
    titleAnimType: "none",
    titleAnimMs: 500,
    leaderAnimType: "none",
    leaderAnimMs: 500,
    followerAnimType: "none",
    followerAnimMs: 500
  };

  // Operator Mode settings (Stage 2)
  let overlayState = {
    applyId: 0,
    mode: "current",
    divisionId: "",
    title: "",
    leader: "",
    follower: "",
    withoutPair: false,
    hidden: false
  };

  // Operator history (Undo/Redo)
  let history = [];
  let historyIndex = -1;


  function initData() {
    participants = loadJson(participantsPath, []);
    if (!Array.isArray(participants)) participants = [];
    participants = participants
      .filter(p => p && typeof p === 'object')
      .map(p => ({
        number: Number(p.number),
        fullName: String(p.fullName || '').trim(),
        role: normalizeRole(p.role, p.number)
      }))
      .filter(p => Number.isFinite(p.number) && p.fullName.length > 0);
    contests = loadJson(contestsPath, []);
    if (!Array.isArray(contests)) throw new Error('Некорректный каталог номинаций.');
    contestParticipants = loadJson(contestParticipantsPath, {});
    if (!contestParticipants || typeof contestParticipants !== 'object') contestParticipants = {};
    // Normalize contest participant lists to numbers to avoid string/number mismatches.
    for (const [cid, arr] of Object.entries(contestParticipants)) {
      if (!Array.isArray(arr)) {
        contestParticipants[cid] = [];
        continue;
      }
      contestParticipants[cid] = arr.map(Number).filter(n => Number.isFinite(n));
    }
    const savedHeats = loadJson(roundsButtonsPath, ['Heat 1', 'Heat 2', 'Heat 3', 'Heat 4']);
    roundButtons = Array.isArray(savedHeats) ? savedHeats.filter(heat => typeof heat === 'string' && heat.trim()) : [];
    const rawSpecials = loadJson(specialsPath, []);
    specials = Array.isArray(rawSpecials)
      ? rawSpecials.map(normalizeSpecial).filter(Boolean)
      : [];
    const queue = loadJson(eventQueuePath, []);
    eventQueue = Array.isArray(queue) ? queue : [];
    publishedNext = loadJson(nextBlockPath, null);
    // If we migrated anything, persist new shape to disk.
    saveJson(specialsPath, specials);

    // Overlay settings (persist defaults if file missing)
    const loadedOverlaySettings = loadJson(overlaySettingsPath, overlaySettings);
    overlaySettings = normalizeOverlaySettings(loadedOverlaySettings);
    saveJson(overlaySettingsPath, overlaySettings);

    // Overlay state + history + presets
    const loadedState = loadJson(overlayStatePath, overlayState);
    overlayState = normalizeOverlayState(loadedState);

    const loadedHistory = loadJson(historyPath, { items: [], index: -1 });
    history = Array.isArray(loadedHistory?.items) ? loadedHistory.items : [];
    // Older versions restored the revision from history on undo.
    overlayState.applyId = history.reduce(
      (latest, snapshot) => Math.max(latest, overlayRevision(snapshot?.applyId)),
      overlayState.applyId
    );
    saveJson(overlayStatePath, overlayState);
    historyIndex = Number.isInteger(loadedHistory?.index) ? loadedHistory.index : -1;
    if (historyIndex < -1) historyIndex = -1;
    if (historyIndex >= history.length) historyIndex = history.length - 1;
    if (!history.length) {
      history = [overlayState];
      historyIndex = 0;
    }
    saveJson(historyPath, { items: history, index: historyIndex });

    // Custom fonts
    if (!fs.existsSync(fontsDir)) fs.mkdirSync(fontsDir, { recursive: true });
    customFonts = loadJson(fontsDbPath, []);
    if (!Array.isArray(customFonts)) customFonts = [];
    customFonts = customFonts
      .filter(f => f && typeof f === 'object')
      .map(f => ({ name: String(f.name || '').trim(), file: String(f.file || '').trim() }))
      .filter(f => f.name && validAssetName(f.file) && fontExtensions.has(path.extname(f.file).toLowerCase()));
    saveJson(fontsDbPath, customFonts);
    regenerateFontsCss();

  }

  function normalizeOverlaySettings(input) {
    const s = (input && typeof input === "object") ? input : {};
    const titleFontFamily = String(s.titleFontFamily ?? overlaySettings.titleFontFamily).trim() || overlaySettings.titleFontFamily;
    const pairFontFamily = String(s.pairFontFamily ?? overlaySettings.pairFontFamily).trim() || overlaySettings.pairFontFamily;
    const titleSizePx = clampInt(s.titleSizePx ?? overlaySettings.titleSizePx, 10, 200, overlaySettings.titleSizePx);
    const pairSizePx = clampInt(s.pairSizePx ?? overlaySettings.pairSizePx, 10, 200, overlaySettings.pairSizePx);
    const titlePairGapPx = clampInt(s.titlePairGapPx ?? overlaySettings.titlePairGapPx, 0, 200, overlaySettings.titlePairGapPx);
    const titleColor = normalizeHexColor(s.titleColor ?? overlaySettings.titleColor) || overlaySettings.titleColor;
    const pairColor = normalizeHexColor(s.pairColor ?? overlaySettings.pairColor) || overlaySettings.pairColor;

    const allowed = new Set(["none","fade","fade-slide-up","slide-left","scale-in"]);
    const titleAnimType = allowed.has(String(s.titleAnimType ?? overlaySettings.titleAnimType).trim()) ? String(s.titleAnimType ?? overlaySettings.titleAnimType).trim() : overlaySettings.titleAnimType;
    const leaderAnimType = allowed.has(String(s.leaderAnimType ?? overlaySettings.leaderAnimType).trim()) ? String(s.leaderAnimType ?? overlaySettings.leaderAnimType).trim() : overlaySettings.leaderAnimType;
    const followerAnimType = allowed.has(String(s.followerAnimType ?? overlaySettings.followerAnimType).trim()) ? String(s.followerAnimType ?? overlaySettings.followerAnimType).trim() : overlaySettings.followerAnimType;

    const titleAnimMs = clampInt(s.titleAnimMs ?? overlaySettings.titleAnimMs, 0, 5000, overlaySettings.titleAnimMs);
    const leaderAnimMs = clampInt(s.leaderAnimMs ?? overlaySettings.leaderAnimMs, 0, 5000, overlaySettings.leaderAnimMs);
    const followerAnimMs = clampInt(s.followerAnimMs ?? overlaySettings.followerAnimMs, 0, 5000, overlaySettings.followerAnimMs);

    return {
      titleFontFamily, pairFontFamily, titleSizePx, pairSizePx, titlePairGapPx, titleColor, pairColor,
      titleAnimType, titleAnimMs, leaderAnimType, leaderAnimMs, followerAnimType, followerAnimMs
    };
  }

  function overlayRevision(value) {
    const revision = Number(value);
    return Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
  }

  function normalizeOverlayState(input) {
    const s = (input && typeof input === "object") ? input : {};
    const applyId = overlayRevision(s.applyId);
    const mode = (s.mode === "next") ? "next" : "current";
    const divisionId = String(s.divisionId ?? "").trim();
    const title = String(s.title ?? "").trim();
    const leader = String(s.leader ?? "").trim();
    const follower = String(s.follower ?? "").trim();
    const withoutPair = Boolean(s.withoutPair);
    const hidden = Boolean(s.hidden);
    const state = { applyId, mode, divisionId, title, leader, follower, withoutPair, hidden };
    // Legacy snapshots have names only. Keep them readable without inventing bib numbers.
    for (const key of ['leaderNumber', 'followerNumber']) {
      if (Object.hasOwn(s, key)) state[key] = Number.isFinite(s[key]) ? s[key] : null;
    }
    return state;
  }

  function persistOverlayPublication(state, items, index) {
    writeFile(currentTitleFile, state.hidden ? '' : state.title);
    writeFile(currentPairFile, state.hidden ? '' : buildPairText(state.leader, state.follower, state.withoutPair));
    saveJson(overlayStatePath, state);
    saveJson(historyPath, { items, index });
    overlayState = state;
    history = items;
    historyIndex = index;
    writeLive(readOutputs());
  }

  function setOverlayStateAndApply(nextState) {
    const state = normalizeOverlayState({ ...overlayState, ...nextState, applyId: overlayState.applyId + 1 });
    const items = [...history.slice(0, historyIndex + 1), state].slice(-200);
    persistOverlayPublication(state, items, items.length - 1);
  }

  function restoreOverlayHistory(index) {
    if (index < 0 || index >= history.length) return false;
    const state = normalizeOverlayState({ ...history[index], applyId: overlayState.applyId + 1 });
    persistOverlayPublication(state, history, index);
    return true;
  }

  function buildPairText(leader, follower, withoutPair) {
    if (withoutPair) return String(leader || follower || "").trim();
    const l = String(leader || "").trim();
    const f = String(follower || "").trim();
    if (l && f) return `${l} — ${f}`;
    return l || f;
  }


  function sanitizeFontName(name) {
    return String(name || '')
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/[^a-zA-Z0-9 _\-]/g, '')
      .slice(0, 64);
  }

  function regenerateFontsCss() {
    if (!fs.existsSync(fontsDir)) fs.mkdirSync(fontsDir, { recursive: true });
    const cssPath = path.join(fontsDir, 'fonts.css');
    const lines = [];
    for (const f of customFonts) {
      const fontName = sanitizeFontName(f.name);
      const file = String(f.file || '').trim();
      if (!fontName || !file) continue;
      const urlPath = '/api/project-assets/' + id + '/' + encodeURIComponent(file);
      const ext = path.extname(file).toLowerCase();
      let format = '';
      if (ext === '.woff2') format = 'woff2';
      else if (ext === '.woff') format = 'woff';
      else if (ext === '.otf') format = 'opentype';
      else if (ext === '.ttf') format = 'truetype';

      lines.push(`@font-face {`);
      lines.push(`  font-family: "${fontName}";`);
      if (format) {
        lines.push(`  src: url('${urlPath}') format('${format}');`);
      } else {
        lines.push(`  src: url('${urlPath}');`);
      }
      lines.push(`  font-display: swap;`);
      lines.push(`}`);
    }
    writeAtomic(cssPath, lines.join('\n') + (lines.length ? '\n' : ''));
  }

  function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  function normalizeHexColor(value) {
    const v = String(value || '').trim();
    if (!v) return null;
    // Allow #rgb or #rrggbb
    if (/^#([0-9a-fA-F]{3}){1,2}$/.test(v)) {
      // If #rgb, expand to #rrggbb for consistency
      if (v.length === 4) {
        const r = v[1], g = v[2], b = v[3];
        return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
      }
      return v.toLowerCase();
    }
    return null;
  }

  function slugId(name, existingIds) {
    const base = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    let id = base || 'item';
    let suffix = 1;
    while (existingIds.has(id)) id = `${base}-${suffix++}`;
    return id;
  }

  function specialById(id) {
    return specials.find(s => s.id === id);
  }

  function roleByNumber(number, leaderParity = 'odd') {
    // leaderParity: 'odd' or 'even'
    if (!Number.isFinite(number)) return 'unknown';
    const isOdd = (number % 2 === 1);
    const leaderIsOdd = (leaderParity !== 'even');
    const isLeader = leaderIsOdd ? isOdd : !isOdd;
    return isLeader ? 'lead' : 'follow';
  }

  function normalizeRole(role, number) {
    const r = String(role || '').trim().toLowerCase();
    if (r === 'lead' || r === 'leader' || r === 'l' || r === 'm') return 'lead';
    if (r === 'follow' || r === 'follower' || r === 'followe' || r === 'f') return 'follow';
    // If role missing/unknown, infer by number parity (odd=lead, even=follow)
    if (Number.isFinite(Number(number))) return roleByNumber(Number(number), 'odd');
    return 'unknown';
  }

  function getParticipantsForContest(contestId) {
    const allowed = contestParticipants[contestId];
    // Contest participants subset behavior:
    // - If a contest has NO configured participant list -> return NONE.
    // - If a contest is configured with an empty list -> return NONE.
    // This matches the operator expectation: if nobody is selected in setup,
    // the on-air participant dropdowns must be empty.
    if (allowed === undefined) return [];
    if (!Array.isArray(allowed)) return [];
    if (allowed.length === 0) return [];
    const set = new Set(allowed);
    return participants.filter(p => set.has(p.number));
  }

  function contestById(id) {
    return contests.find(c => c.id === id);
  }

  function publishFinal({ divisionId, action, leaderNumber, followerNumber, withoutPair }) {
    const contest = contestById(divisionId);
    if (!contest || contest.type !== 'finals') return 'Выберите действующий финал.';

    const title = buildTitle(contest.name, null, false);
    const roster = getParticipantsForContest(divisionId);
    const sameFinal = overlayState.divisionId === divisionId && overlayState.title === title;
    const findDraft = (number) => {
      if (number == null || number === '') return null;
      if (typeof number !== 'number' && (typeof number !== 'string' || !number.trim())) return undefined;
      return roster.find(p => p.number === Number(number));
    };
    const findPublished = (slot) => {
      if (!sameFinal || !overlayState[slot]) return null;
      if (slot === 'follower' && overlayState.withoutPair && overlayState.leader) return null;
      const numberKey = slot + 'Number';
      const matches = roster.filter(p => p.fullName === overlayState[slot]);
      // Legacy state can only identify a participant by an unambiguous name in this final.
      return Object.hasOwn(overlayState, numberKey)
        ? matches.find(p => p.number === overlayState[numberKey])
        : (matches.length === 1 ? matches[0] : null);
    };

    let leader = null;
    let follower = null;
    switch (action) {
      case 'clearPair': // Legacy explicit publication of the final title.
      case 'setTitle':
        break;
      case 'setLeader':
        leader = findDraft(leaderNumber);
        if (!leader) return 'Выберите лидера из состава этого финала.';
        if (!withoutPair) follower = findPublished('follower');
        break;
      case 'setFollower':
        follower = findDraft(followerNumber);
        if (!follower) return 'Выберите фолловера из состава этого финала.';
        if (!withoutPair) leader = findPublished('leader');
        break;
      case 'setBoth':
        leader = findDraft(leaderNumber);
        follower = findDraft(followerNumber);
        if (leader === undefined || follower === undefined) return 'Участники должны входить в состав этого финала.';
        if (!leader && !follower) return 'Выберите участника или опубликуйте только заголовок.';
        if (withoutPair && leader) follower = null;
        break;
      default:
        return 'Неизвестная команда публикации.';
    }

    setOverlayStateAndApply({
      mode: 'current', divisionId, title, withoutPair: Boolean(withoutPair && (leader || follower)),
      leader: leader?.fullName ?? '', leaderNumber: leader?.number ?? null,
      follower: follower?.fullName ?? '', followerNumber: follower?.number ?? null
    });
    return null;
  }

  function buildTitle(contestName, heatLabel, isNext) {
    const prefix = isNext ? 'NEXT: ' : '';
    const heatPart = heatLabel ? ` • ${heatLabel}` : '';
    return `${prefix}${contestName || ''}${heatPart}`.trim();
  }

  function buildSpecialTitle(name) {
    return `${name || ''}`.trim();
  }

  function describeEventBlock(input) {
    const { type, id, heat = '', item = '' } = input || {};
    const block = { type, id };
    if (!id || typeof id !== 'string' || typeof heat !== 'string' || typeof item !== 'string') {
      return { block, title: 'Неизвестный блок', issue: 'Неверный формат блока.' };
    }
    if (type === 'special') {
      const special = specialById(id);
      return {
        block: { ...block, item },
        title: [special?.name || id, item].filter(Boolean).join(' · '),
        issue: !special ? 'Тип Special удалён.' : item && !special.items.includes(item) ? 'Выступающий удалён из Special.' : ''
      };
    }
    const contest = contestById(id);
    if (type === 'rounds') block.heat = heat;
    const validContest = ['rounds', 'finals'].includes(type) && contest?.type === type;
    return {
      block,
      title: buildTitle(contest?.name || id, block.heat, false),
      issue: !validContest ? 'Номинация недоступна.' : block.heat && !roundButtons.includes(block.heat) ? 'Heat удалён из списка.' : ''
    };
  }

  function savePublishedNext(title, block) {
    const snapshot = block ? { title, block } : null;
    saveJson(nextBlockPath, snapshot);
    writeFile(nextTitleFile, title);
    publishedNext = snapshot;
    writeLive(readOutputs());
  }

  function eventReadiness() {
    const issues = [];
    const add = (level, message) => issues.push({ level, message });
    if (!contests.length && !specials.length) add('critical', 'Нет номинаций и Special.');
    else if (!contests.length) add('info', 'В каталоге есть только Special.');
    const finals = contests.filter(contest => contest.type === 'finals');
    if (finals.length && !participants.length) add('critical', 'Участники для финалов не импортированы.');
    for (const final of finals) {
      const roster = getParticipantsForContest(final.id);
      if (!roster.length) add('warning', `${final.name}: состав пуст, доступен только заголовок.`);
      else if (!roster.some(person => person.role === 'lead') || !roster.some(person => person.role === 'follow')) {
        add('warning', `${final.name}: в составе отсутствуют лидеры или фолловеры.`);
      }
    }
    if (contests.some(contest => contest.type === 'rounds') && !roundButtons.length) {
      add('warning', 'Для отборов не настроены Heat. Можно опубликовать только номинацию.');
    }
    for (const special of specials) {
      if (!special.items.length) add('warning', `${special.name}: список выступающих пуст.`);
    }
    eventQueue.forEach((block, index) => {
      const entry = describeEventBlock(block);
      if (entry.issue) add('warning', `Очередь, блок ${index + 1} (${entry.title}): ${entry.issue}`);
    });
    if (!eventQueue.length) add('info', 'Очередь не задана. Доступно ручное управление.');
    try {
      fs.accessSync(fs.existsSync(outDir) ? outDir : __dirname, fs.constants.W_OK);
      for (const file of [currentTitleFile, currentPairFile, nextTitleFile]) {
        if (fs.existsSync(file)) fs.accessSync(file, fs.constants.R_OK | fs.constants.W_OK);
      }
      add('info', 'Файловый вывод Text Source доступен на сервере.');
    } catch {
      add('critical', 'Нет доступа для записи файлов Text Source.');
    }
    try {
      for (const asset of ['overlay.html', 'overlay.js', 'overlay.css']) {
        fs.accessSync(path.join(__dirname, 'public', asset), fs.constants.R_OK);
      }
      add('info', 'Файлы Browser Source доступны на сервере.');
    } catch {
      add('critical', 'Файлы Browser Source недоступны на сервере.');
    }
    return issues;
  }

  function normalizeSpecial(s) {
    // Backward compatibility:
    // - previously: { id, name, info, teams: [...] }
    // - now:        { id, name, items: [...] }
    if (!s || typeof s !== 'object') return null;
    const id = String(s.id || '').trim();
    const name = String(s.name || '').trim();
    if (!id || !name) return null;

    const itemsSrc = Array.isArray(s.items)
      ? s.items
      : (Array.isArray(s.teams) ? s.teams : []);

    const items = itemsSrc.map(x => String(x).trim()).filter(x => x.length > 0).slice(0, 120);
    return { id, name, items };
  }

  // File upload
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

  function readRowsFromUpload(buffer, ext) {
    if (ext === '.csv') {
      const text = buffer.toString('utf8');
      const records = parse(text, { columns: true, skip_empty_lines: true, trim: true });
      // headers: keys from first record (if any)
      const headers = records.length > 0 ? Object.keys(records[0]) : [];
      return { rows: records, headers };
    }
    if (ext === '.xlsx' || ext === '.xls') {
      const wb = XLSX.read(buffer, { type: 'buffer' });
      const sheetName = wb.SheetNames[0];
      const ws = wb.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json(ws, { defval: '' }); // array of objects with headers
      const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
      return { rows, headers };
    }
    throw new Error('unsupported file type');
  }

  function parseParticipantsFromRows(rows, numberCol, nameCol, leaderParity = 'odd') {
    const parsed = [];
    const errors = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const numRaw = r[numberCol];
      const nameRaw = r[nameCol];

      const num = Number(String(numRaw ?? '').trim());
      const fullName = String(nameRaw ?? '').trim();

      if (!Number.isFinite(num) || !fullName) {
        errors.push({ row: i + 2, number: numRaw, name: nameRaw }); // +2 because header row is row 1
        continue;
      }
      parsed.push({ number: num, fullName, role: roleByNumber(num, leaderParity) });
    }

    // de-duplicate by number (last wins)
    const byNum = new Map();
    parsed.forEach(p => byNum.set(p.number, p));
    const finalList = Array.from(byNum.values()).sort((a, b) => a.number - b.number);
    return { finalList, errors };
  }

  // API: current overlay state (for Browser Source)
  app.get('/api/state', (req, res) => {
    const outputs = readOutputs();
    const nextTitle = outputs.next_title;
    const nextBlock = nextTitle && publishedNext?.title === nextTitle ? publishedNext.block : null;
    res.json({
      currentTitle: outputs.current_title,
      currentPair: outputs.current_pair,
      nextTitle,
      nextBlock,
      nextIssue: nextBlock ? describeEventBlock(nextBlock).issue : '',
      updatedAt: Date.now()
    });
  });

  app.get('/api/event-queue', (req, res) => res.json({ entries: eventQueue.map(describeEventBlock) }));

  app.post('/api/event-queue', (req, res) => {
    const { blocks } = req.body ?? {};
    if (!Array.isArray(blocks) || blocks.length > 200) {
      return res.status(400).json({ error: 'Передайте список из 0–200 блоков.' });
    }
    const entries = Array.from(blocks, describeEventBlock);
    const invalid = entries.findIndex(entry => entry.issue);
    if (invalid !== -1) return res.status(400).json({ error: `Блок ${invalid + 1}: ${entries[invalid].issue}` });
    const queue = entries.map(entry => entry.block);
    saveJson(eventQueuePath, queue);
    eventQueue = queue;
    res.json({ ok: true, entries });
  });

  app.get('/api/event-readiness', (req, res) => res.json({ issues: eventReadiness() }));

  // API: overlay appearance settings (for Browser Source)
  app.get('/api/overlay-settings', (req, res) => {
    res.json(overlaySettings);
  });

  app.post('/api/overlay-settings', (req, res) => {
    overlaySettings = normalizeOverlaySettings(req.body);
    saveJson(overlaySettingsPath, overlaySettings);
    res.json({ ok: true, overlaySettings });
  });

  // API: overlay state for Browser Overlay (Stage 4: animations)
  app.get("/api/overlay-state", (req, res) => {
    res.json(overlayState);
  });


  // API: operator state/history (Stage 3)
  app.get("/api/operator/history", (req, res) => {
    res.json({ items: history, index: historyIndex });
  });

  app.post("/api/operator/undo", (req, res) => {
    const changed = restoreOverlayHistory(historyIndex - 1);
    res.json({ ok: true, changed, state: overlayState, historyIndex });
  });

  app.post("/api/operator/redo", (req, res) => {
    const changed = restoreOverlayHistory(historyIndex + 1);
    res.json({ ok: true, changed, state: overlayState, historyIndex });
  });

  app.post("/api/operator/clear", (req, res) => {
    // Clear ONLY the current pair. Keep title/division as-is.
    setOverlayStateAndApply({ leader: "", follower: "", leaderNumber: null, followerNumber: null, withoutPair: false });
    res.json({ ok: true, state: overlayState });
  });

  // Full reset (title + pair). Keep as a separate action to avoid accidental wipes during the stream.
  app.post("/api/operator/reset-all", (req, res) => {
    setOverlayStateAndApply({ title: "", leader: "", follower: "", leaderNumber: null, followerNumber: null, divisionId: "", withoutPair: false, hidden: false });
    res.json({ ok: true, state: overlayState });
  });

  app.post("/api/operator/hide", (req, res) => {
    setOverlayStateAndApply({ hidden: true });
    res.json({ ok: true, state: overlayState });
  });

  app.post("/api/operator/show", (req, res) => {
    setOverlayStateAndApply({ hidden: false });
    res.json({ ok: true, state: overlayState });
  });

  app.get("/api/operator/finals", (req, res) => {
    const finals = contests.filter(c => c && c.type === "finals");
    const data = finals.map(c => {
      const ps = getParticipantsForContest(c.id);
      return {
        id: c.id,
        name: c.name,
        leaders: ps.filter(p => p.role === "lead"),
        followers: ps.filter(p => p.role === "follow")
      };
    });
    res.json({ finals: data });
  });

  app.post("/api/operator/set", (req, res) => {
    const { action = 'setBoth', divisionId, leaderNumber, followerNumber, withoutPair } = req.body ?? {};
    const error = publishFinal({
      action, divisionId: String(divisionId ?? '').trim(), leaderNumber, followerNumber, withoutPair
    });
    if (error) return res.status(400).json({ ok: false, error });
    res.json({ ok: true, state: overlayState });
  });


  // API: fonts for Browser Overlay
  function getBuiltInFonts() {
    // Keep this list short & useful (no massive font-family strings).
    return [
      'system-ui',
      'Arial',
      'Helvetica',
      'Verdana',
      'Trebuchet MS',
      'Georgia',
      'Times New Roman',
      'Courier New',
      'Impact'
    ];
  }

  app.get('/api/fonts', (req, res) => {
    const builtIn = getBuiltInFonts();
    const uploaded = customFonts.map(f => sanitizeFontName(f.name)).filter(Boolean);
    const fonts = Array.from(new Set([...builtIn, ...uploaded]));
    res.json({ fonts, customFonts: customFonts.map(f => ({ name: sanitizeFontName(f.name), file: f.file })) });
  });

  app.post('/api/fonts/upload', upload.single('font'), (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      const original = String(req.file.originalname || 'font').trim();
      const ext = path.extname(original).toLowerCase();
      const baseName = sanitizeFontName(path.basename(original, ext)) || 'Custom Font';
      const hash = crypto.createHash('sha256').update(req.file.buffer).digest('hex').slice(0, 10);
      const filename = `${baseName.replace(/^[_ -]+|[_ -]+$/g, '').replace(/\s+/g, '_') || 'Font'}-${hash}${ext}`;
      if (!fontExtensions.has(ext) || req.file.size > fontLimit || !validAsset(filename, req.file.buffer)) {
        return res.status(400).json({ error: 'Выберите файл шрифта TTF, OTF, WOFF или WOFF2 до 20 МБ.' });
      }
      writeAtomic(path.join(fontsDir, filename), req.file.buffer);

      // Upsert by name
      const existingIdx = customFonts.findIndex(f => sanitizeFontName(f.name) === baseName);
      const entry = { name: baseName, file: filename };
      if (existingIdx >= 0) customFonts[existingIdx] = entry;
      else customFonts.push(entry);

      saveJson(fontsDbPath, customFonts);
      regenerateFontsCss();

      res.json({ ok: true, font: { name: baseName, file: filename } });
    } catch (e) {
      res.status(500).json({ error: 'Failed to upload font' });
    }
  });

  // API: contests
  app.get('/api/contests', (req, res) => {
    const type = req.query.type; // finals|rounds|all
    if (!type || type === 'all') return res.json(contests);
    res.json(contests.filter(c => c.type === type));
  });

  app.post('/api/contests', (req, res) => {
    const { name, type } = req.body;
    const contestType = (type === 'finals' || type === 'rounds') ? type : 'rounds';
    if (!name || typeof name !== 'string') return res.status(400).json({ error: 'Invalid contest name' });

    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    let id = base || 'contest';
    let suffix = 1;
    const existing = new Set(contests.map(c => c.id));
    while (existing.has(id)) id = `${base}-${suffix++}`;

    const contest = { id, name, type: contestType };
    contests.push(contest);
    saveJson(contestsPath, contests);
    res.json(contest);
  });

  // API: participants
  app.get('/api/participants', (req, res) => {
    const contestId = req.query.contestId;
    const list = contestId ? getParticipantsForContest(contestId) : participants;
    res.json(list);
  });

  // API: round buttons
  app.get('/api/round-buttons', (req, res) => res.json(roundButtons));

  app.post('/api/round-buttons', (req, res) => {
    const { buttons } = req.body;
    if (!Array.isArray(buttons)) return res.status(400).json({ error: 'buttons must be an array' });
    roundButtons = buttons.map(x => String(x)).filter(x => x.trim().length > 0).slice(0, 30);
    saveJson(roundsButtonsPath, roundButtons);
    res.json({ ok: true, roundButtons });
  });

  // API: specials
  app.get('/api/specials', (req, res) => {
    res.json(specials);
  });

  app.post('/api/specials', (req, res) => {
    const { name, items } = req.body;
    if (!name || typeof name !== 'string') return res.status(400).json({ error: 'Invalid special name' });
    if (!Array.isArray(items) || items.length < 1) return res.status(400).json({ error: 'items must be an array with at least 1 item' });

    const existing = new Set(specials.map(s => s.id));
    const id = slugId(name, existing);
    const cleanItems = items.map(t => String(t).trim()).filter(t => t.length > 0).slice(0, 120);

    const special = { id, name: name.trim(), items: cleanItems };
    specials.push(special);
    saveJson(specialsPath, specials);
    res.json(special);
  });

  app.put('/api/specials/:id', (req, res) => {
    const id = req.params.id;
    const s = specialById(id);
    if (!s) return res.status(404).json({ error: 'special not found' });

    const { name, items } = req.body;
    if (!name || typeof name !== 'string') return res.status(400).json({ error: 'Invalid special name' });
    if (!Array.isArray(items) || items.length < 1) return res.status(400).json({ error: 'items must be an array with at least 1 item' });

    s.name = name.trim();
    s.items = items.map(t => String(t).trim()).filter(t => t.length > 0).slice(0, 120);
    saveJson(specialsPath, specials);
    res.json({ ok: true, special: s });
  });

  app.delete('/api/specials/:id', (req, res) => {
    const id = req.params.id;
    const idx = specials.findIndex(s => s.id === id);
    if (idx === -1) return res.status(404).json({ error: 'special not found' });
    specials.splice(idx, 1);
    saveJson(specialsPath, specials);
    res.json({ ok: true });
  });

  // APPLY: "В эфире" (Finals)
  app.post('/api/onair/finals', (req, res) => {
    const { contestId, firstNumber, secondNumber, noPair } = req.body ?? {};
    const error = publishFinal({
      action: noPair ? 'setTitle' : 'setBoth',
      divisionId: contestId, leaderNumber: firstNumber, followerNumber: secondNumber
    });
    if (error) return res.status(400).json({ ok: false, error });
    res.json({ ok: true });
  });

  // APPLY: "В эфире" (Rounds) - clears pair
  app.post('/api/onair/rounds', (req, res) => {
    const { contestId, heatLabel } = req.body;
    if (!contestId) return res.status(400).json({ error: 'contestId required' });

    const contest = contestById(contestId);
    if (!contest) return res.status(400).json({ error: 'invalid contestId' });
    if (contest.type !== 'rounds') return res.status(400).json({ error: 'contest is not rounds type' });

    const heat = heatLabel ? String(heatLabel) : null;
    const title = buildTitle(contest.name, heat, false);
    // Rounds: always clear pair in on-air mode.
    setOverlayStateAndApply({
      mode: 'current',
      divisionId: contestId,
      title,
      leader: '',
      follower: '',
      leaderNumber: null,
      followerNumber: null,
      withoutPair: false
    });
    res.json({ ok: true });
  });

  // APPLY: "В эфире" (Special)
  app.post('/api/onair/special', (req, res) => {
    const { specialId, itemText, noPair } = req.body;
    if (!specialId) return res.status(400).json({ error: 'specialId required' });
    const s = specialById(specialId);
    if (!s) return res.status(400).json({ error: 'invalid specialId' });

    const title = buildSpecialTitle(s.name);

    if (Boolean(noPair)) {
      setOverlayStateAndApply({
        mode: 'current',
        divisionId: String(specialId),
        title,
        leader: '',
        follower: '',
        leaderNumber: null,
        followerNumber: null,
        withoutPair: false
      });
      return res.json({ ok: true });
    }

    const list = Array.isArray(s.items) ? s.items : [];
    const chosen = String(itemText || '').trim();
    if (!chosen) return res.status(400).json({ error: 'itemText required' });
    if (!list.includes(chosen)) {
      return res.status(400).json({ error: 'itemText must be one of the Special items' });
    }

    // Special item is a single line, so we render it as a "single name" (no dash).
    setOverlayStateAndApply({
      mode: 'current',
      divisionId: String(specialId),
      title,
      leader: chosen,
      follower: '',
      leaderNumber: null,
      followerNumber: null,
      withoutPair: true
    });
    res.json({ ok: true });
  });

  // Legacy contest payloads still work. Special uses a separate, optional payload.
  app.post('/api/next', (req, res) => {
    const { contestId, heatLabel, specialId, itemText } = req.body ?? {};
    if (specialId && !contestId) {
      const entry = describeEventBlock({ type: 'special', id: specialId, item: itemText ?? '' });
      if (entry.issue) return res.status(400).json({ error: entry.issue });
      savePublishedNext('NEXT: ' + entry.title, entry.block);
      return res.json({ ok: true });
    }
    if (!contestId) return res.status(400).json({ error: 'contestId required' });

    const contest = contestById(contestId);
    if (!contest) return res.status(400).json({ error: 'invalid contestId' });

    const heat = (contest.type === 'rounds' && heatLabel) ? String(heatLabel) : '';
    const block = contest.type === 'rounds' ? { type: 'rounds', id: contest.id, heat } : { type: 'finals', id: contest.id };
    savePublishedNext(buildTitle(contest.name, heat, true), block);

    res.json({ ok: true });
  });

  // Resets
  app.post('/api/reset/onair', (req, res) => {
    // Keep reset consistent for both legacy Text Sources and Browser Overlay.
    setOverlayStateAndApply({
      mode: 'current',
      divisionId: '',
      title: '',
      leader: '',
      follower: '',
      leaderNumber: null,
      followerNumber: null,
      withoutPair: false,
      hidden: false
    });
    res.json({ ok: true });
  });
  app.post('/api/reset/next', (req, res) => {
    savePublishedNext('', null);
    res.json({ ok: true });
  });

  // Contest participants subset
  app.get('/api/contest-participants', (req, res) => {
    const contestId = req.query.contestId;
    if (!contestId) return res.status(400).json({ error: 'contestId is required' });
    const list = contestParticipants[contestId];
    // If contest is not configured yet, treat it as "no participants selected".
    // This ensures on-air dropdowns are empty until the operator explicitly selects participants.
    if (list === undefined) return res.json({ contestId, participantNumbers: [] });
    if (!Array.isArray(list)) return res.json({ contestId, participantNumbers: [] });
    return res.json({ contestId, participantNumbers: list.map(Number).filter(n => Number.isFinite(n)) });
  });

  app.post('/api/contest-participants', (req, res) => {
    const { contestId, participantNumbers } = req.body;
    if (!contestId || !Array.isArray(participantNumbers)) {
      return res.status(400).json({ error: 'contestId and participantNumbers are required' });
    }
    contestParticipants[contestId] = participantNumbers.map(Number).filter(n => Number.isFinite(n));
    saveJson(contestParticipantsPath, contestParticipants);
    res.json({ ok: true });
  });

  // IMPORT: preview (upload file and return headers + sample + token)
  app.post('/api/import/participants/preview', upload.single('file'), (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'file is required' });

      const originalName = req.file.originalname || 'upload';
      const ext = path.extname(originalName).toLowerCase();
      if (!['.csv', '.xls', '.xlsx'].includes(ext)) {
        return res.status(400).json({ error: 'unsupported file type. Use CSV, XLS, XLSX' });
      }

      const { rows, headers } = readRowsFromUpload(req.file.buffer, ext);
      if (!headers || headers.length === 0) {
        return res.status(400).json({ error: 'No headers detected. File must have a header row.' });
      }

      const token = crypto.randomBytes(16).toString('hex');
      importStash.set(token, { ext, rows, headers, uploadedAt: Date.now() });

      // keep map small
      if (importStash.size > 5) {
        // delete oldest
        const oldest = Array.from(importStash.entries()).sort((a,b)=>a[1].uploadedAt-b[1].uploadedAt)[0];
        if (oldest) importStash.delete(oldest[0]);
      }

      const sample = rows.slice(0, 10);
      res.json({ ok: true, token, headers, sample });
    } catch (e) {
      console.error('Preview import error', e);
      res.status(500).json({ error: 'preview failed' });
    }
  });

  // IMPORT: confirm (use token + selected columns)
  app.post('/api/import/participants/confirm', (req, res) => {
    try {
      const { token, numberColumn, nameColumn, leaderParity } = req.body;
      if (!token || !numberColumn || !nameColumn) {
        return res.status(400).json({ error: 'token, numberColumn, nameColumn are required' });
      }

      const stash = importStash.get(token);
      if (!stash) return res.status(400).json({ error: 'invalid token (upload again)' });

      const headers = stash.headers;
      if (!headers.includes(numberColumn) || !headers.includes(nameColumn)) {
        return res.status(400).json({ error: 'selected columns not found in headers' });
      }

      const parity = (leaderParity === 'even') ? 'even' : 'odd';
      const { finalList, errors } = parseParticipantsFromRows(stash.rows, numberColumn, nameColumn, parity);

      participants = finalList;
      saveJson(participantsPath, participants);

      // one-time token
      importStash.delete(token);

      res.json({
        ok: true,
        imported: participants.length,
        skipped: errors.length,
        sample: participants.slice(0, 5),
        errors: errors.slice(0, 20),
      });
    } catch (e) {
      console.error('Confirm import error', e);
      res.status(500).json({ error: 'import failed' });
    }
  });


  function readOutputs() {
    return {
      current_title: fileExists(currentTitleFile) ? readTextFileSafe(currentTitleFile) : (overlayState.hidden ? '' : overlayState.title),
      current_pair: fileExists(currentPairFile) ? readTextFileSafe(currentPairFile) :
        (overlayState.hidden ? '' : buildPairText(overlayState.leader, overlayState.follower, overlayState.withoutPair)),
      next_title: readTextFileSafe(nextTitleFile)
    };
  }

  initData();
  return { router: app, readOutputs };
};
