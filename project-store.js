const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const createEventProject = require('./event-project');
const { fileExists, readJson, writeAtomic, writeJson, fontExtensions, logoExtensions, assetLimit, fontLimit, validAsset, validAssetName } = require('./project-files');

const legacyId = 'legacy-event';
const projectId = id => typeof id === 'string' && /^(legacy-event|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.test(id);
const statuses = new Set(['draft', 'prepared', 'completed', 'archived']);
const keys = ['participants', 'contests', 'contest-participants', 'round-buttons', 'specials', 'event-queue',
  'overlay-settings', 'overlay-state', 'history', 'next-block', 'fonts', 'presets'];
const copyKeys = ['contests', 'round-buttons', 'specials', 'overlay-settings', 'fonts', 'presets'];
const outputKeys = ['current_title', 'current_pair', 'next_title'];
const packageLimit = 12 * 1024 * 1024;
const packageAssets = 64;
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const string = value => typeof value === 'string';
const safeKey = value => string(value) && value.length > 0 && value.length <= 160 &&
  !['__proto__', 'constructor', 'prototype'].includes(value);
const listOf = (value, check) => Array.isArray(value) && value.every(check);
const optional = (value, check) => value === undefined || check(value);

class ProjectError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function requireValid(condition, message) {
  if (!condition) throw new ProjectError(400, message);
}

function metadata(input, previous = {}) {
  requireValid(object(input), 'Некорректные сведения о мероприятии.');
  const fields = { ...previous, ...input };
  const name = string(fields.name) ? fields.name.trim() : '';
  requireValid(name && name.length <= 120, 'Введите название до 120 символов.');
  const description = fields.description ?? '';
  const startDate = fields.startDate ?? '';
  const endDate = fields.endDate ?? '';
  const color = (value, fallback) => value ?? fallback;
  const primaryColor = color(fields.primaryColor, '#9ce3ce');
  const secondaryColor = color(fields.secondaryColor, '#146454');
  const status = fields.status ?? 'draft';
  requireValid(string(description) && description.length <= 2000, 'Описание должно быть текстом до 2000 символов.');
  const date = value => value === '' || (string(value) && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
  requireValid(date(startDate) && date(endDate) && (!startDate || !endDate || startDate <= endDate), 'Проверьте даты мероприятия.');
  requireValid([primaryColor, secondaryColor].every(value => string(value) && /^#[0-9a-f]{6}$/i.test(value)), 'Некорректный цвет.');
  requireValid(statuses.has(status), 'Неизвестный статус проекта.');
  return { name, description, startDate, endDate, status, primaryColor, secondaryColor };
}

function safeJsonTree(value, depth = 0) {
  if (depth > 20) return false;
  if (value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) return true;
  if (Array.isArray(value)) return value.every(item => safeJsonTree(item, depth + 1));
  return object(value) && Object.entries(value).every(([key, item]) => safeKey(key) && safeJsonTree(item, depth + 1));
}

function validateEventData(data) {
  const block = value => object(value) && safeKey(value.id) && ['finals', 'rounds', 'special'].includes(value.type) &&
    optional(value.heat, string) && optional(value.item, string);
  const state = value => object(value) &&
    ['title', 'leader', 'follower', 'divisionId', 'mode'].every(key => optional(value[key], string)) &&
    optional(value.applyId, Number.isSafeInteger) && optional(value.hidden, item => typeof item === 'boolean') &&
    optional(value.withoutPair, item => typeof item === 'boolean');
  const checks = {
    participants: value => listOf(value, row => object(row) && Number.isFinite(row.number) && string(row.fullName) &&
      optional(row.role, role => ['lead', 'follow'].includes(role))),
    contests: value => listOf(value, row => object(row) && safeKey(row.id) && string(row.name) && ['finals', 'rounds'].includes(row.type)),
    'contest-participants': value => object(value) && Object.values(value).every(list => listOf(list, Number.isFinite)),
    'round-buttons': value => listOf(value, string),
    specials: value => listOf(value, row => object(row) && safeKey(row.id) && string(row.name) &&
      optional(row.items, items => listOf(items, string)) && optional(row.teams, items => listOf(items, string))),
    'event-queue': value => listOf(value, block),
    'overlay-settings': value => object(value) && Object.values(value).every(item => string(item) || Number.isFinite(item)),
    'overlay-state': state,
    history: value => object(value) && listOf(value.items, state) && Number.isInteger(value.index),
    'next-block': value => value === null || (object(value) && string(value.title) && block(value.block)),
    fonts: value => listOf(value, row => object(row) && string(row.name) && validAssetName(row.file) &&
      fontExtensions.has(path.extname(row.file).toLowerCase())),
    presets: value => object(value) || Array.isArray(value)
  };
  requireValid(object(data) && safeJsonTree(data), 'Повреждённые или недопустимые данные мероприятия.');
  for (const [key, value] of Object.entries(data)) {
    requireValid(Object.hasOwn(checks, key) && checks[key](value), `Некорректные данные: ${key}.`);
  }
}

function realDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(directory).isDirectory()) throw new Error(`Ожидался обычный каталог: ${directory}`);
}

function createProjects({ dataDir, outDir, legacyFonts }) {
  realDirectory(dataDir);
  const root = path.join(dataDir, 'projects');
  realDirectory(root);
  const indexFile = path.join(dataDir, 'projects.json');
  const cache = new Map();
  const hasIndex = fileExists(indexFile);
  let index = readJson(indexFile, null);
  const directory = id => {
    if (!projectId(id)) throw new ProjectError(400, 'Недопустимый идентификатор проекта.');
    const result = path.join(root, id);
    if (fs.existsSync(result) && !fs.lstatSync(result).isDirectory()) throw new ProjectError(422, 'Повреждён каталог проекта.');
    return result;
  };
  const jsonPath = (dir, key) => path.join(dir, key + '.json');

  function updateIndex(value) {
    writeJson(indexFile, value);
    index = value;
  }

  function outputFile(dir, key) {
    return path.join(dir, key + '.txt');
  }
  function readOutputs(dir) {
    return Object.fromEntries(outputKeys.flatMap(key => {
      const file = outputFile(dir, key);
      return fileExists(file) ? [[key, fs.readFileSync(file, 'utf8')]] : [];
    }));
  }
  function writeOutputs(dir, outputs) {
    realDirectory(dir);
    for (const key of outputKeys) {
      if (!Object.hasOwn(outputs, key)) continue;
      const file = outputFile(dir, key);
      if (!fileExists(file) || fs.readFileSync(file, 'utf8') !== outputs[key]) writeAtomic(file, outputs[key]);
    }
  }

  function makeDirectory(id, meta, data, assets, outputs) {
    const target = directory(id);
    const stage = fs.mkdtempSync(path.join(root, '.new-'));
    try {
      writeJson(jsonPath(stage, 'project'), meta);
      for (const [key, value] of Object.entries(data)) writeJson(jsonPath(stage, key), value);
      const assetDir = path.join(stage, 'assets');
      realDirectory(assetDir);
      for (const [name, bytes] of assets) writeAtomic(path.join(assetDir, name), bytes);
      if (Object.keys(outputs).length) writeOutputs(path.join(stage, 'output'), outputs);
      fs.renameSync(stage, target);
    } finally {
      if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
    }
  }

  function dataAt(dir, names = keys) {
    return Object.fromEntries(names.flatMap(key => {
      const file = jsonPath(dir, key);
      return fileExists(file) ? [[key, readJson(file)]] : [];
    }));
  }

  function assetsAt(dir, data, logo) {
    const assets = [];
    const fonts = Array.isArray(data.fonts) ? data.fonts : [];
    const names = new Set([...fonts.map(row => row?.file), logo].filter(validAssetName));
    if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory()) throw new Error('Повреждён каталог ресурсов.');
    for (const name of names) {
      const file = path.join(dir, name);
      if (!fileExists(file)) continue;
      const bytes = fs.readFileSync(file);
      if (validAsset(name, bytes)) assets.push([name, bytes]);
    }
    const available = new Set(assets.map(([name]) => name));
    if (Array.isArray(data.fonts)) data.fonts = fonts.filter(row => available.has(row?.file));
    return assets;
  }

  if (!hasIndex) {
    // The fixed migration ID makes a retry safe even after installing the project directory.
    const exists = fs.existsSync(directory(legacyId));
    const legacy = exists || keys.some(key => fileExists(jsonPath(dataDir, key))) || Object.keys(readOutputs(outDir)).length;
    if (legacy && !exists) {
      const backup = path.join(dataDir, 'legacy-backup-v1');
      if (!fs.existsSync(backup)) {
        const stage = fs.mkdtempSync(path.join(dataDir, '.backup-'));
        try {
          for (const key of keys) {
            const file = jsonPath(dataDir, key);
            if (fileExists(file)) fs.copyFileSync(file, jsonPath(stage, key));
          }
          writeOutputs(path.join(stage, 'out'), readOutputs(outDir));
          const dir = path.join(stage, 'fonts');
          realDirectory(dir);
          for (const name of fs.existsSync(legacyFonts) ? fs.readdirSync(legacyFonts) : []) {
            if (validAssetName(name) && fileExists(path.join(legacyFonts, name))) {
              fs.copyFileSync(path.join(legacyFonts, name), path.join(dir, name));
            }
          }
          fs.renameSync(stage, backup);
        } finally {
          if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
        }
      }
      const data = dataAt(backup);
      const assets = assetsAt(path.join(backup, 'fonts'), data, null);
      const now = new Date().toISOString();
      makeDirectory(legacyId, { ...metadata({ name: 'Исходное мероприятие' }), id: legacyId,
        createdAt: now, updatedAt: now, logo: null }, data, assets, readOutputs(path.join(backup, 'out')));
    }
    const liveId = legacy ? legacyId : null;
    updateIndex({ ids: liveId ? [liveId] : [], liveId, lastOpenedId: liveId, airRevision: liveId ? 1 : 0 });
  }
  if (!object(index) || !listOf(index.ids, projectId) || !Number.isSafeInteger(index.airRevision) ||
      (index.liveId !== null && !index.ids.includes(index.liveId))) throw new Error('Повреждён индекс проектов.');

  function get(id) {
    const dir = directory(id);
    if (!index.ids.includes(id)) throw new ProjectError(404, 'Проект не найден.');
    const entry = readJson(jsonPath(dir, 'project'));
    if (!object(entry) || entry.id !== id || !string(entry.name) || !statuses.has(entry.status)) {
      throw new ProjectError(422, 'Повреждены сведения о проекте.');
    }
    return entry;
  }
  function saveMeta(id, entry) {
    const saved = { ...entry, updatedAt: new Date().toISOString() };
    writeJson(jsonPath(directory(id), 'project'), saved);
    return saved;
  }
  function runtime(id) {
    if (!cache.has(id)) {
      get(id);
      const dir = directory(id);
      try {
        const data = dataAt(dir);
        for (const [key, value] of Object.entries(data)) {
          const valid = ['participants', 'contests', 'round-buttons', 'specials', 'event-queue', 'fonts'].includes(key)
            ? Array.isArray(value) : object(value) || (key === 'presets' && Array.isArray(value)) ||
              (key === 'next-block' && value === null);
          if (!valid) throw new Error(`Некорректная структура файла ${key}.json.`);
        }
        realDirectory(path.join(dir, 'assets'));
        realDirectory(path.join(dir, 'output'));
        cache.set(id, createEventProject({ directory: dir, id, writeLive(outputs) {
          if (index.liveId === id) writeOutputs(outDir, outputs);
        } }));
      } catch (error) {
        throw new ProjectError(422, `Проект не загружен. ${error.message}`);
      }
    }
    return cache.get(id);
  }

  function add(input, data = {}, assets = [], outputs = {}, logo = null) {
    const fields = metadata(input);
    const id = randomUUID();
    const now = new Date().toISOString();
    const entry = { ...fields, id, createdAt: now, updatedAt: now, logo };
    makeDirectory(id, entry, data, assets, outputs);
    try { updateIndex({ ...index, ids: [...index.ids, id], lastOpenedId: id }); }
    catch (error) {
      fs.rmSync(directory(id), { recursive: true, force: true });
      throw error;
    }
    return entry;
  }

  function decodeAsset(name, encoded) {
    requireValid(validAssetName(name) && string(encoded), 'Недопустимый ресурс проекта.');
    const limit = fontExtensions.has(path.extname(name).toLowerCase()) ? fontLimit : assetLimit;
    requireValid(encoded.length <= Math.ceil(limit / 3) * 4 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(encoded), 'Недопустимый ресурс проекта.');
    const bytes = Buffer.from(encoded, 'base64');
    requireValid(bytes.toString('base64') === encoded && validAsset(name, bytes), 'Повреждённый или неподдерживаемый ресурс проекта.');
    return bytes;
  }
  function uploadedLogo(input) {
    if (!input) return null;
    const ext = typeof input.name === 'string' && path.extname(input.name).toLowerCase().replace(/^\.jpeg$/, '.jpg');
    requireValid(logoExtensions.has(ext), 'Для логотипа используйте PNG, JPEG или WebP.');
    const name = 'logo-' + randomUUID() + ext;
    return [name, decodeAsset(name, input.data)];
  }

  function activate(id, revision) {
    const entry = get(id);
    if (entry.status === 'archived') throw new ProjectError(409, 'Сначала восстановите архивный проект.');
    if (revision !== index.airRevision) throw new ProjectError(409, 'Эфирный проект уже изменился. Обновите список.');
    if (index.liveId === id) return entry;
    const target = runtime(id).readOutputs();
    const previous = readOutputs(outDir);
    try {
      writeOutputs(outDir, target);
      updateIndex({ ...index, liveId: id, airRevision: revision + 1 });
    } catch (error) {
      // Fixed aliases are separate legacy files. Restore them if activation cannot commit.
      writeOutputs(outDir, Object.fromEntries(outputKeys.map(key => [key, previous[key] ?? ''])));
      throw error;
    }
    return entry;
  }

  if (index.liveId) {
    try { writeOutputs(outDir, runtime(index.liveId).readOutputs()); }
    catch (error) { console.error('Эфирный проект требует проверки:', error.message); }
  }

  return {
    selection: () => ({ liveId: index.liveId, lastOpenedId: index.lastOpenedId, airRevision: index.airRevision }),
    legacyWrites: () => index.ids.length === 1 && index.liveId === legacyId && index.airRevision === 1,
    list: () => index.ids.map(id => {
      try { return get(id); } catch { return { id, name: id, damaged: true }; }
    }),
    get, runtime, activate,
    touch: id => saveMeta(id, get(id)),
    open(id) {
      const entry = get(id);
      updateIndex({ ...index, lastOpenedId: id });
      return entry;
    },
    create(input) {
      const logo = uploadedLogo(input?.logo);
      return add(input, {}, logo ? [logo] : [], {}, logo?.[0]);
    },
    edit(id, input) {
      const previous = get(id);
      const fields = metadata(input, previous);
      if (fields.status === 'archived' && index.liveId === id) {
        throw new ProjectError(409, 'Назначьте другой эфирный проект перед архивированием.');
      }
      const upload = uploadedLogo(input.logo);
      if (upload) writeAtomic(path.join(directory(id), 'assets', upload[0]), upload[1]);
      return saveMeta(id, { ...previous, ...fields, logo: upload?.[0] ?? (input.removeLogo ? null : previous.logo) });
    },
    duplicate(id, input) {
      const source = get(id);
      const dir = directory(id);
      const data = dataAt(dir, copyKeys);
      if (Array.isArray(data.specials)) data.specials = data.specials.map(({ id, name }) => ({ id, name, items: [] }));
      const assets = assetsAt(path.join(dir, 'assets'), data, source.logo);
      const logo = assets.some(([name]) => name === source.logo) ? source.logo : null;
      return add({ ...source, startDate: '', endDate: '', name: input?.name ?? source.name.slice(0, 110) + ' (копия)', status: 'draft' },
        data, assets, {}, logo);
    },
    export(id) {
      const entry = get(id);
      const dir = directory(id);
      const data = dataAt(dir);
      const assets = assetsAt(path.join(dir, 'assets'), data, entry.logo);
      if (assets.length > packageAssets) throw new ProjectError(413, 'В переносимом проекте допускается до 64 ресурсов.');
      const logo = assets.some(([name]) => name === entry.logo) ? entry.logo : null;
      const bundle = { format: 'festival-event', version: 1, project: { ...entry, logo },
        data, outputs: runtime(id).readOutputs(), assets: assets.map(([name, bytes]) => ({ name, data: bytes.toString('base64') })) };
      if (Buffer.byteLength(JSON.stringify(bundle)) > packageLimit) throw new ProjectError(413, 'Проект превышает лимит экспорта 12 МБ.');
      return bundle;
    },
    import(bundle) {
      requireValid(object(bundle) && bundle.format === 'festival-event' && bundle.version === 1, 'Неподдерживаемый формат проекта.');
      const fields = metadata(bundle.project);
      const { data, outputs, assets } = bundle;
      validateEventData(data);
      requireValid(object(outputs) && Object.entries(outputs).every(([key, value]) => outputKeys.includes(key) && string(value)),
        'Некорректные данные опубликованных титров.');
      requireValid(Array.isArray(assets) && assets.length <= packageAssets, 'Некорректный список ресурсов.');
      const logo = bundle.project.logo ?? null;
      requireValid(logo === null || (validAssetName(logo) && logoExtensions.has(path.extname(logo).toLowerCase())), 'Недопустимое имя логотипа.');
      const names = new Set([...(data.fonts ?? []).map(row => row.file), ...(logo ? [logo] : [])]);
      requireValid(assets.length === names.size, 'Состав ресурсов не совпадает с проектом.');
      const files = assets.map(asset => {
        requireValid(object(asset) && names.delete(asset.name), 'Недопустимое или повторяющееся имя ресурса.');
        return [asset.name, decodeAsset(asset.name, asset.data)];
      });
      return add(fields, data, files, outputs, logo);
    },
    assetPath(id, name) {
      get(id);
      requireValid(validAssetName(name) || name === 'fonts.css', 'Недопустимый путь ресурса.');
      const dir = path.join(directory(id), 'assets');
      if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) throw new ProjectError(404, 'Ресурс не найден.');
      const file = path.join(dir, name);
      if (!fileExists(file)) throw new ProjectError(404, 'Ресурс не найден.');
      return file;
    }
  };
}

module.exports = { createProjects, ProjectError };
