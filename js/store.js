import {
  STORAGE_KEYS,
  HISTORY_TTL_MS,
  hasPdf,
  normalizeDni,
  isSesionDni,
  emptyReport,
} from "./config.js";

const mem = new Map();
const IDB_NAME = "ssoma-qb";
const IDB_KV = "kv";
const IDB_VER = 1;

function cloneData(value) {
  if (typeof structuredClone === "function") {
    try { return structuredClone(value); } catch { /* JSON */ }
  }
  return JSON.parse(JSON.stringify(value));
}

function read(key, fallback) {
  try {
    if (mem.has(key)) return cloneData(mem.get(key));
  } catch { /* localStorage */ }
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try { mem.set(key, cloneData(value)); } catch { mem.set(key, value); }
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function openIdb() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("no_idb"));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_KV)) db.createObjectStore(IDB_KV);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let kvWriteChain = Promise.resolve();
let dbPromise = null;
const queuedWrites = new Map();

function getDb() {
  if (!dbPromise) {
    dbPromise = openIdb().then((db) => {
      const drop = () => { dbPromise = null; };
      db.onclose = drop;
      db.onversionchange = () => { db.close(); drop(); };
      return db;
    }, (err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

function idbPutKv(key, value) {
  const pending = queuedWrites.has(key);
  queuedWrites.set(key, value);
  if (pending) return kvWriteChain;
  const run = async () => {
    const latest = queuedWrites.get(key);
    queuedWrites.delete(key);
    try {
      const db = await getDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_KV, "readwrite");
        tx.objectStore(IDB_KV).put(latest, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } catch {
      dbPromise = null;
    }
  };
  kvWriteChain = kvWriteChain.then(run, run);
  return kvWriteChain;
}

async function idbGetKv(key) {
  try {
    const db = await getDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_KV, "readonly");
      const req = tx.objectStore(IDB_KV).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch {
    dbPromise = null;
    return undefined;
  }
}

function persistList(key, list) {
  const at = Date.now();
  const snapshot = cloneData(list);
  mem.set(key, snapshot);
  idbPutKv(key, { at, list: snapshot });
  return true;
}

function slimRecord(record) {
  if (hasPdf(record)) return record;
  const payload = { ...(record?.payload || {}) };
  delete payload.fotos;
  delete payload.firma;
  return { ...record, payload };
}

export const store = {
  getCola() {
    const list = mem.get(STORAGE_KEYS.cola);
    return Array.isArray(list) ? cloneData(list) : [];
  },
  hasCola(clientId) {
    const list = mem.get(STORAGE_KEYS.cola);
    return Array.isArray(list) && list.some((r) => r?.clientId === clientId);
  },
  countCola(type) {
    const list = mem.get(STORAGE_KEYS.cola);
    return Array.isArray(list) ? list.filter((r) => r?.type === type).length : 0;
  },
  upsertCola(record) {
    const cola = this.getCola().filter((r) => r.clientId !== record.clientId);
    cola.unshift(record);
    persistList(STORAGE_KEYS.cola, cola);
    return cola;
  },
  removeCola(clientId) {
    persistList(STORAGE_KEYS.cola, this.getCola().filter((r) => r.clientId !== clientId));
  },
  getHistorial() {
    this.pruneHistorial();
    const list = mem.get(STORAGE_KEYS.historial);
    return Array.isArray(list) ? cloneData(list) : [];
  },
  pushHistorial(record) {
    const list = this.getHistorial().filter((r) => r.clientId !== record.clientId);
    list.unshift(slimRecord({ ...record, savedAt: Date.now() }));
    persistList(STORAGE_KEYS.historial, list.slice(0, 80));
  },
  pruneHistorial() {
    const all = mem.get(STORAGE_KEYS.historial) || [];
    const now = Date.now();
    let changed = false;
    const list = [];
    for (const r of all) {
      if (now - (r.savedAt || 0) >= HISTORY_TTL_MS) { changed = true; continue; }
      if ((r.payload?.fotos || r.payload?.firma) && !hasPdf(r, now)) {
        changed = true;
        list.push(slimRecord(r));
        continue;
      }
      list.push(r);
    }
    if (changed) persistList(STORAGE_KEYS.historial, list);
  },
  getDraft() {
    const draft = mem.get(STORAGE_KEYS.borrador);
    return draft && typeof draft === "object" ? cloneData(draft) : null;
  },
  setDraft(data) {
    const snapshot = data && typeof data === "object" ? data : emptyReport();
    snapshot.updatedAt = Date.now();
    mem.set(STORAGE_KEYS.borrador, snapshot);
    idbPutKv(STORAGE_KEYS.borrador, snapshot);
    return snapshot;
  },
  clearDraft() {
    mem.delete(STORAGE_KEYS.borrador);
    idbPutKv(STORAGE_KEYS.borrador, null);
  },
  getPrefs() {
    return read(STORAGE_KEYS.prefs, { voice: true, scriptUrl: "" });
  },
  setPrefs(patch) {
    write(STORAGE_KEYS.prefs, { ...this.getPrefs(), ...patch });
  },
  getSesion() {
    const local = read(STORAGE_KEYS.sesion, null);
    const dni = normalizeDni(local?.dni || local?.id);
    return isSesionDni(dni) && local?.auth === "server" ? local : null;
  },
  getSesionDni() {
    const local = read(STORAGE_KEYS.sesion, null);
    const fromStore = normalizeDni(local?.dni || local?.id);
    return isSesionDni(fromStore) ? fromStore : "";
  },
  setSesion(s) {
    const dni = normalizeDni(s?.dni || s?.id);
    if (!isSesionDni(dni)) return false;
    const sesion = {
      v: 3,
      dni,
      nombre: String(s.nombre || "").trim(),
      nombreCompleto: String(s.nombreCompleto || s.nombre || "").trim(),
      cargo: String(s.cargo || "").trim(),
      auth: "server",
      at: Date.now(),
    };
    idbPutKv(STORAGE_KEYS.sesion, sesion);
    return write(STORAGE_KEYS.sesion, sesion);
  },
  clearSesion() {
    write(STORAGE_KEYS.sesion, null);
    idbPutKv(STORAGE_KEYS.sesion, null);
  },
  getScriptUrl() {
    return (this.getPrefs().scriptUrl || localStorage.getItem(STORAGE_KEYS.scriptUrl) || "").trim();
  },
  setScriptUrl(url) {
    const clean = String(url || "").trim();
    this.setPrefs({ scriptUrl: clean });
    try { localStorage.setItem(STORAGE_KEYS.scriptUrl, clean); } catch { /* modo privado */ }
    idbPutKv(STORAGE_KEYS.scriptUrl, clean);
  },
  whenSaved() {
    return kvWriteChain.catch(() => {});
  },
  noteFlush() {
    idbPutKv("page_flush_at", Date.now());
  },
  checkpoint() {
    const cola = mem.get(STORAGE_KEYS.cola);
    if (Array.isArray(cola)) persistList(STORAGE_KEYS.cola, cola);
    const hist = mem.get(STORAGE_KEYS.historial);
    if (Array.isArray(hist)) persistList(STORAGE_KEYS.historial, hist);
    const draft = mem.get(STORAGE_KEYS.borrador);
    if (draft) idbPutKv(STORAGE_KEYS.borrador, draft);
  },
  async applyBackgroundConfirms() {
    const box = await idbGetKv("cola_confirmados");
    const items = Array.isArray(box?.items) ? box.items : [];
    if (!items.length) return;
    const seen = new Set();
    for (const item of items) {
      const id = String(item?.clientId || "");
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const row = this.getCola().find((r) => r.clientId === id);
      if (row) {
        this.pushHistorial({ ...row, duplicate: !!item.duplicate, confirmed: true });
        this.removeCola(id);
      }
    }
    const again = await idbGetKv("cola_confirmados");
    const left = (Array.isArray(again?.items) ? again.items : []).filter((item) => item && !seen.has(item.clientId));
    await idbPutKv("cola_confirmados", { at: Date.now(), items: left });
  },
  async restore() {
    if (read(STORAGE_KEYS.sesion, undefined) === undefined) {
      const saved = await idbGetKv(STORAGE_KEYS.sesion);
      if (saved?.dni) write(STORAGE_KEYS.sesion, saved);
    }
    try {
      if (localStorage.getItem(STORAGE_KEYS.cuentas) !== null) {
        localStorage.removeItem(STORAGE_KEYS.cuentas);
        idbPutKv(STORAGE_KEYS.cuentas, null);
      }
    } catch { /* modo privado */ }
    const cola = await idbGetKv(STORAGE_KEYS.cola);
    const colaList = Array.isArray(cola) ? cola : cola?.list;
    if (Array.isArray(colaList)) mem.set(STORAGE_KEYS.cola, colaList);
    const hist = await idbGetKv(STORAGE_KEYS.historial);
    const histList = Array.isArray(hist) ? hist : hist?.list;
    if (Array.isArray(histList)) mem.set(STORAGE_KEYS.historial, histList);
    const draft = await idbGetKv(STORAGE_KEYS.borrador);
    if (draft && typeof draft === "object") mem.set(STORAGE_KEYS.borrador, draft);
    try { await this.applyBackgroundConfirms(); } catch { /* la cola local sigue */ }
    if (!this.getScriptUrl()) {
      const savedUrl = await idbGetKv(STORAGE_KEYS.scriptUrl);
      if (typeof savedUrl === "string" && savedUrl.trim()) this.setScriptUrl(savedUrl);
    }
    return this.getSesionDni();
  },
};
