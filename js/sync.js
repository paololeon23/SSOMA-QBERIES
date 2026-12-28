import { APP_VERSION, TZ, nowParts } from "./config.js";
import { store } from "./store.js";

const PING_TIMEOUT_MS = 10000;
const POST_TIMEOUT_MS = 90000;
const RETRY_MIN_MS = 4000;
const RETRY_MAX_MS = 25000;
const BACKGROUND_SYNC_TAG = "ssoma-pendientes";

let flushWait = null;
let flushAgain = false;
let retryTimer = 0;
let retryDelay = RETRY_MIN_MS;
let autoBound = false;
let onFlushDone = null;
let linkWasOnline = true;
const inflight = new Map();
const activeFetches = new Set();

function isBrowserOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function isTransient(err) {
  const name = String(err?.name || "");
  const msg = String(err?.message || err || "");
  if (name === "AbortError" || msg === "sin_red") return true;
  if (msg === "Failed to fetch" || msg === "NetworkError" || msg === "Load failed") return true;
  if (msg === "lock_timeout" || msg === "http_408" || msg === "http_429") return true;
  return /^http_5\d\d$/.test(msg);
}

function abortActiveFetches() {
  for (const ctrl of activeFetches) {
    try { ctrl.abort(); } catch { /* ya cerrado */ }
  }
}

async function fetchText(url, options, timeoutMs) {
  const ctrl = new AbortController();
  activeFetches.add(ctrl);
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    activeFetches.delete(ctrl);
  }
}

function pendingRecords() {
  return store.getCola().filter((r) => r.type === "reporte");
}

function stillQueued(clientId) {
  return store.hasCola(clientId);
}

function clearRetry() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = 0;
  }
}

function scheduleRetry(soon = false) {
  if (!store.countCola("reporte") || !store.getScriptUrl()) {
    clearRetry();
    retryDelay = RETRY_MIN_MS;
    return;
  }
  if (soon) {
    retryDelay = RETRY_MIN_MS;
    clearRetry();
  }
  if (retryTimer) return;
  const wait = retryDelay;
  retryTimer = setTimeout(() => {
    retryTimer = 0;
    flushQueue().catch(() => {});
  }, wait);
  retryDelay = Math.min(RETRY_MAX_MS, Math.round(retryDelay * 1.5));
}

function stampPayload(payload = {}) {
  const t = nowParts(TZ);
  return {
    ...payload,
    fecha_local: payload.fecha_local || t.fecha,
    hora_local: payload.hora_local || t.hora,
    timezone: payload.timezone || TZ,
  };
}

export async function pingServer(url) {
  const u = (url || store.getScriptUrl()).trim();
  if (!u) return { ok: false, error: "sin_url" };
  try {
    const res = await fetchText(u, {
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    }, PING_TIMEOUT_MS);
    return JSON.parse(await res.text());
  } catch (err) {
    return { ok: false, error: "sin_red", detail: String(err.message || err) };
  }
}

let warmedAt = 0;

/** Despierta el servicio antes de enviar para que el envío tarde menos. */
export function warmServer() {
  if (isBrowserOffline() || !store.getScriptUrl() || Date.now() - warmedAt < 120000) return;
  warmedAt = Date.now();
  pingServer();
}

function confirmSent(result) {
  store.pushHistorial({ ...result.record, duplicate: result.duplicate, confirmed: true });
  store.removeCola(result.record.clientId);
}

async function deliverRecord(record, url) {
  const u = (url || store.getScriptUrl()).trim();
  const stamped = { ...record, payload: stampPayload(record.payload || {}) };
  if (!store.hasCola(stamped.clientId)) store.upsertCola(stamped);
  if (!u) throw new Error("sin_url");
  if (isBrowserOffline()) throw new Error("sin_red");
  store.noteFlush();
  const body = JSON.stringify({
    type: stamped.type,
    clientId: stamped.clientId,
    createdAt: stamped.createdAt,
    payload: stamped.payload,
    clientVersion: APP_VERSION,
  });
  const res = await fetchText(u, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body,
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
  }, POST_TIMEOUT_MS);
  if (!res.ok) throw new Error(`http_${res.status}`);
  let json;
  try {
    json = JSON.parse(await res.text());
  } catch {
    throw new Error("respuesta_invalida");
  }
  if (!json.ok) throw new Error(json.error || "servidor");
  const confirmed = json.saved === true || json.duplicate === true;
  if (!confirmed) throw new Error("sin_confirmacion");
  const result = { duplicate: !!json.duplicate, record: stamped, raw: json };
  confirmSent(result);
  return result;
}

export function postRecord(record, url) {
  const id = String(record?.clientId || "");
  if (id && inflight.has(id)) return inflight.get(id);
  const job = deliverRecord(record, url);
  if (id) {
    inflight.set(id, job);
    job.finally(() => {
      if (inflight.get(id) === job) inflight.delete(id);
    }).catch(() => {});
  }
  return job;
}

export async function saveAndSync(record) {
  const queued = { ...record, payload: stampPayload(record.payload || {}) };
  store.upsertCola(queued);
  scheduleRetry();
  if (isBrowserOffline() || !store.getScriptUrl()) {
    armBackgroundSync();
    return { status: "pendiente", record: queued, error: store.getScriptUrl() ? "sin_red" : "sin_url" };
  }
  try {
    const result = await postRecord(queued);
    if (!store.countCola("reporte")) {
      clearRetry();
      retryDelay = RETRY_MIN_MS;
    }
    return { status: "enviado", duplicate: result.duplicate, record: result.record, raw: result.raw };
  } catch (err) {
    scheduleRetry();
    armBackgroundSync();
    return { status: "pendiente", record: queued, error: String(err?.message || err) };
  }
}

export function armBackgroundSync() {
  if (!store.countCola("reporte")) return Promise.resolve();
  const swReady = typeof navigator !== "undefined" ? navigator.serviceWorker?.ready : null;
  if (!swReady) return Promise.resolve();
  try { store.checkpoint(); } catch { /* la cola ya está en local */ }
  const url = store.getScriptUrl();
  if (url) store.setScriptUrl(url);
  return store.whenSaved()
    .then(() => swReady)
    .then((reg) => {
      if (!reg?.sync || !store.countCola("reporte")) return;
      return reg.sync.register(BACKGROUND_SYNC_TAG);
    })
    .catch(() => {});
}

async function flushPass(onEach) {
  const summary = { sent: 0, duplicates: 0, errors: 0, skippedOffline: false };
  try { await store.applyBackgroundConfirms(); } catch { /* sigue con la cola local */ }
  if (!pendingRecords().length) return summary;
  try { store.noteFlush(); } catch { /* el envío de la página sigue */ }
  if (isBrowserOffline() || !store.getScriptUrl()) {
    summary.skippedOffline = true;
    return summary;
  }
  const ordered = [...pendingRecords()].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  let fails = 0;
  for (const record of ordered) {
    if (!stillQueued(record.clientId)) continue;
    try {
      const result = await postRecord(record);
      fails = 0;
      if (result.duplicate) summary.duplicates += 1;
      else summary.sent += 1;
      onEach?.({ ok: true, record: result.record, result: result.raw });
    } catch (err) {
      summary.errors += 1;
      fails += 1;
      onEach?.({ ok: false, record, error: err });
      if (isTransient(err) || fails >= 3) break;
    }
  }
  return summary;
}

async function flushBody(onEach) {
  let sent = 0;
  let duplicates = 0;
  let errors = 0;
  let guard = 0;
  while (guard++ < 4) {
    flushAgain = false;
    const pass = await flushPass(onEach);
    sent += pass.sent;
    duplicates += pass.duplicates;
    errors += pass.errors;
    const pending = pendingRecords().length;
    if (!pending) {
      clearRetry();
      retryDelay = RETRY_MIN_MS;
      return { sent, pending: 0, duplicates, errors };
    }
    if (flushAgain && !isBrowserOffline()) continue;
    if (pass.sent > 0 && pass.errors === 0) retryDelay = RETRY_MIN_MS;
    scheduleRetry(pass.sent > 0 && pass.errors === 0);
    return { sent, pending, duplicates, errors };
  }
  scheduleRetry();
  return { sent, pending: pendingRecords().length, duplicates, errors };
}

export function flushQueue(onEach, opts = {}) {
  const notify = opts.notify !== false;
  if (flushWait) {
    flushAgain = true;
    return flushWait;
  }
  const run = (async () => {
    try {
      return await flushBody(onEach);
    } finally {
      flushWait = null;
    }
  })();
  flushWait = run;
  return run.then((summary) => {
    if (notify) {
      try { onFlushDone?.(summary); } catch { /* UI opcional */ }
    }
    return summary;
  });
}

function kickSync() {
  const online = !isBrowserOffline();
  const becameUsable = online && !linkWasOnline;
  linkWasOnline = online;
  if (!store.countCola("reporte") || !online) return;
  if (becameUsable) {
    scheduleRetry(true);
    flushQueue().catch(() => {});
    return;
  }
  if (!retryTimer) flushQueue().catch(() => {});
}

export function flushNow(opts = {}) {
  scheduleRetry(true);
  armBackgroundSync();
  return flushQueue(null, opts);
}

export function startAutoSync(onDone) {
  if (typeof onDone === "function") onFlushDone = onDone;
  if (!autoBound) {
    autoBound = true;
    linkWasOnline = !isBrowserOffline();
    window.addEventListener("online", kickSync);
    window.addEventListener("offline", () => {
      linkWasOnline = false;
      abortActiveFetches();
    });
  }
  scheduleRetry(true);
  armBackgroundSync();
  return flushQueue();
}
