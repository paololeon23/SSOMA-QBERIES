import { APP_ASSETS, CACHE_NAME } from "./config.js";

const CHECK_EVERY_MS = 15000;
const PROBE_TIMEOUT_MS = 8000;
const WATCHED = APP_ASSETS.filter((path) => path !== "./" && !path.startsWith("./assets/") && !path.includes("/vendor/"));

let baseline = null;
let checking = false;
let found = false;
let applying = false;
let notify = null;

function fingerprint(res) {
  const etag = String(res.headers.get("etag") || "").replace(/^W\//, "").trim();
  if (etag) return `e:${etag}`;
  const modified = res.headers.get("last-modified");
  return modified ? `m:${modified}` : "";
}

async function probe(path) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(path, { method: "HEAD", cache: "no-store", signal: ctrl.signal });
    return res.ok ? fingerprint(res) : "";
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

async function loadedVersions() {
  const map = new Map();
  if (!navigator.serviceWorker?.controller || !window.caches) return map;
  try {
    if (!(await caches.has(CACHE_NAME))) return map;
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(WATCHED.map(async (path) => {
      const hit = await cache.match(path, { ignoreSearch: true, ignoreVary: true });
      const mark = hit ? fingerprint(hit) : "";
      if (mark) map.set(path, mark);
    }));
  } catch { /* se usa la primera consulta */ }
  return map;
}

const loaded = loadedVersions();

function announce() {
  if (found || applying) return;
  found = true;
  notify?.();
}

export async function checkForUpdate() {
  if (checking || found || applying || navigator.onLine === false) return;
  checking = true;
  try {
    baseline ||= await loaded;
    const marks = await Promise.all(WATCHED.map(probe));
    marks.forEach((mark, i) => {
      if (!mark) return;
      const path = WATCHED[i];
      const before = baseline.get(path);
      if (!before) baseline.set(path, mark);
      else if (before !== mark && before.slice(0, 2) === mark.slice(0, 2)) announce();
    });
  } finally {
    checking = false;
  }
}

export function watchUpdates(onFound) {
  notify = onFound;
  const sw = navigator.serviceWorker;
  if (sw) {
    let controlled = !!sw.controller;
    sw.addEventListener("controllerchange", () => {
      if (controlled) announce();
      controlled = true;
    });
  }
  const tick = () => {
    if (document.visibilityState === "visible") checkForUpdate();
  };
  setInterval(tick, CHECK_EVERY_MS);
  document.addEventListener("visibilitychange", tick);
  window.addEventListener("online", tick);
  window.addEventListener("focus", tick);
  checkForUpdate();
}

function waitActive(worker) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), 30000);
    const check = () => {
      if (worker.state === "activated") { clearTimeout(timer); resolve(); }
      if (worker.state === "redundant") { clearTimeout(timer); reject(new Error("cache")); }
    };
    worker.addEventListener("statechange", check);
    check();
  });
}

function refreshCache(worker) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => reject(new Error("timeout")), 30000);
    channel.port1.onmessage = (e) => {
      clearTimeout(timer);
      if (e.data === "ok") resolve();
      else reject(new Error("cache"));
    };
    worker.postMessage("REFRESH_APP_CACHE", [channel.port2]);
  });
}

export async function applyUpdate() {
  applying = true;
  try {
    const res = await fetch("./index.html", { method: "HEAD", cache: "no-store" });
    if (!res.ok) throw new Error("sin_red");
    const reg = await navigator.serviceWorker?.getRegistration();
    if (!reg) return;
    await reg.update();
    const next = reg.installing || reg.waiting;
    if (next) {
      await waitActive(next);
      return;
    }
    if (reg.active) await refreshCache(reg.active);
  } catch (err) {
    applying = false;
    throw err;
  }
}
