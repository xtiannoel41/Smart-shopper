// File-based storage. One JSON file, written atomically (tmp + rename),
// so the list, watchlist, recent searches and price history survive a
// server restart with no database server to run.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'data.json');

const EMPTY = { list: [], watchlist: [], recent: [], history: [], lastFinalizeAt: null, snapshots: [], createdAt: null };

function load() {
  try {
    if (!fs.existsSync(DATA_FILE)) return { ...EMPTY, createdAt: new Date().toISOString() };
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const data = JSON.parse(raw);
    return {
      list: Array.isArray(data.list) ? data.list : [],
      watchlist: Array.isArray(data.watchlist) ? data.watchlist : [],
      recent: Array.isArray(data.recent) ? data.recent : [],
      history: Array.isArray(data.history) ? data.history : [],
      // Cut-off snapshot pricing: lastFinalizeAt is the cut-off, and
      // snapshots hold the full stored record of each live price check.
      // Old data files without them load as "never finalised, no
      // snapshots" rather than failing.
      lastFinalizeAt: data.lastFinalizeAt || null,
      snapshots: Array.isArray(data.snapshots) ? data.snapshots : [],
      createdAt: data.createdAt || new Date().toISOString(),
    };
  } catch (e) {
    console.error('[store] could not read data file, starting empty:', e.message);
    return { ...EMPTY, createdAt: new Date().toISOString() };
  }
}

let data = load();

function save() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, DATA_FILE);
  } catch (e) {
    console.error('[store] could not write data file:', e.message);
  }
}

function uid() {
  return crypto.randomUUID();
}

module.exports = {
  get data() { return data; },
  save,
  uid,
  DATA_FILE,
};
