const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function fileExists(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) throw new Error(`Ожидался обычный файл: ${file}`);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function readJson(file, fallback) {
  if (!fileExists(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Не удалось прочитать ${path.basename(file)}: ${error.message}`, { cause: error });
  }
}

function writeAtomic(file, data) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function writeJson(file, value) {
  writeAtomic(file, JSON.stringify(value, null, 2));
}

const fontExtensions = new Set(['.ttf', '.otf', '.woff', '.woff2']);
const logoExtensions = new Set(['.png', '.jpg', '.webp']);
const assetLimit = 2 * 1024 * 1024;
const fontLimit = 20 * 1024 * 1024;

function validAssetName(name) {
  return typeof name === 'string' && /^[a-zA-Z0-9_-]{1,90}\.(ttf|otf|woff2?|png|jpg|webp)$/i.test(name);
}

function validAsset(name, bytes) {
  const ext = path.extname(name).toLowerCase();
  const limit = fontExtensions.has(ext) ? fontLimit : assetLimit;
  if (!validAssetName(name) || bytes.length < 12 || bytes.length > limit) return false;
  const signature = bytes.toString('ascii', 0, 4);
  switch (ext) {
    case '.png': return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && bytes.toString('ascii', 12, 16) === 'IHDR';
    case '.jpg': return bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
    case '.webp': return signature === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    case '.woff': return signature === 'wOFF';
    case '.woff2': return signature === 'wOF2';
    case '.otf': return signature === 'OTTO';
    case '.ttf': return bytes.readUInt32BE(0) === 0x00010000 || signature === 'true';
    default: return false;
  }
}

module.exports = { fileExists, readJson, writeAtomic, writeJson, fontExtensions, logoExtensions, assetLimit, fontLimit, validAssetName, validAsset };
