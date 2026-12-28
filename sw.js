const CACHE_NAME = "ssoma-qb-v37";

const SHELL = [
  "./",
  "./index.html",
  "./qr.html",
  "./sw.js",
  "./manifest.webmanifest",
  "./css/app.css",
  "./js/app.js",
  "./js/config.js",
  "./js/device.js",
  "./js/store.js",
  "./js/voice.js",
  "./js/sync.js",
  "./js/auth.js",
  "./js/updates.js",
  "./js/install.js",
  "./js/scanner.js",
  "./js/camera.js",
  "./js/sign.js",
  "./js/bot.js",
  "./js/pdf.js",
  "./data/config.json",
  "./data/supervisors.json",
  "./assets/logo-qberries.png",
  "./assets/formato-for-148.png",
  "./assets/icon-192.png",
  "./assets/apple-touch-icon.png",
];

const LATER = [
  "./js/vendor/jsqr.js",
  "./js/vendor/qrcode.js",
  "./assets/icon-512.png",
];

function sameOrigin(url) {
  return url.origin === self.location.origin;
}

function wantsNetwork(req) {
  return req.cache === "reload" || req.cache === "no-store";
}

async function fetchFresh(path) {
  const res = await fetch(path, { cache: "reload" });
  if (!res.ok) throw new Error(path);
  return res.redirected
    ? new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers })
    : res;
}

async function putFresh(cache, path) {
  try {
    await cache.put(path, await fetchFresh(path));
    return true;
  } catch {
    return false;
  }
}

async function refreshShell() {
  const cache = await caches.open(CACHE_NAME);
  const paths = SHELL.filter((path) => !path.startsWith("./assets/"));
  const fresh = await Promise.all(paths.map(fetchFresh));
  await Promise.all(paths.map((path, i) => cache.put(path, fresh[i])));
}

async function fromCache(req) {
  const cache = await caches.open(CACHE_NAME);
  const hit = await cache.match(req, { ignoreSearch: true, ignoreVary: true });
  if (hit) return hit;
  if (req.mode === "navigate") {
    const path = new URL(req.url).pathname;
    if (path.endsWith("/qr")) return cache.match("./qr.html");
    return (await caches.match("./index.html")) || (await caches.match("./"));
  }
  return undefined;
}

function putInCache(req, res) {
  if (!res || !res.ok) return;
  const copy = res.clone();
  caches.open(CACHE_NAME).then((c) => c.put(req, copy));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const results = await Promise.all(SHELL.map((path) => putFresh(cache, path)));
    if (results.includes(false)) throw new Error("cache_incompleta");
    await Promise.all(LATER.map((path) => putFresh(cache, path)));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (!sameOrigin(url)) return;

  const offline = self.navigator && self.navigator.onLine === false;
  const missed = () => new Response("", { status: 504, statusText: "offline" });

  if (wantsNetwork(req)) {
    event.respondWith(
      offline
        ? fromCache(req).then((hit) => hit || missed())
        : fetch(req)
          .then((res) => {
            putInCache(req, res);
            return res;
          })
          .catch(() => fromCache(req).then((hit) => hit || missed()))
    );
    return;
  }

  event.respondWith((async () => {
    const hit = await fromCache(req);
    if (hit) return hit;
    if (offline) return missed();
    try {
      const res = await fetch(req);
      putInCache(req, res);
      return res;
    } catch {
      return (await fromCache(req)) || missed();
    }
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
  if (event.data === "REFRESH_APP_CACHE") {
    const port = event.ports[0];
    event.waitUntil(refreshShell().then(() => port?.postMessage("ok"), () => port?.postMessage("error")));
  }
  if (event.data === "CLEAR_APP_CACHE") {
    event.waitUntil(caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))));
  }
});

const OUTBOX_TAG = "ssoma-pendientes";
const OUTBOX_DB = "ssoma-qb";
const OUTBOX_DB_VER = 1;

function outboxOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OUTBOX_DB, OUTBOX_DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function outboxGet(db, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readonly");
    const req = tx.objectStore("kv").get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function outboxPut(db, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function outboxConfirmed(json) {
  return !!(json && json.ok === true && (json.saved === true || json.duplicate === true));
}

async function flushClosedApp() {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (windows.some((client) => client.visibilityState === "visible")) return;
  const db = await outboxOpen();
  let uploaded = 0;
  try {
    const busy = await outboxGet(db, "page_flush_at");
    if (typeof busy === "number" && Date.now() - busy < 8000) throw new Error("page_activa");
    const colaWrap = await outboxGet(db, "cola_pendiente");
    const cola = Array.isArray(colaWrap?.list) ? colaWrap.list.slice() : (Array.isArray(colaWrap) ? colaWrap.slice() : []);
    const pending = cola.filter((record) => record && record.type === "reporte");
    if (!pending.length) return;
    let url = await outboxGet(db, "apps_script_url");
    if (typeof url !== "string" || !url.trim()) {
      const cached = await caches.match("./data/config.json");
      if (cached) url = String((await cached.json())?.appsScriptUrl || "");
    }
    url = String(url || "").trim();
    if (!url) throw new Error("sin_url");
    const doneWrap = await outboxGet(db, "cola_confirmados");
    let done = Array.isArray(doneWrap?.items) ? doneWrap.items.slice() : [];
    const doneIds = new Set(done.map((item) => item && item.clientId).filter(Boolean));
    for (const record of pending) {
      if (self.navigator && self.navigator.onLine === false) throw new Error("sin_red");
      if (!record.clientId || doneIds.has(record.clientId)) continue;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      let json;
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            type: record.type,
            clientId: record.clientId,
            createdAt: record.createdAt,
            payload: record.payload || {},
            clientVersion: "3.1.0",
          }),
          cache: "no-store",
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(`http_${res.status}`);
        json = await res.json();
      } finally {
        clearTimeout(timer);
      }
      if (!outboxConfirmed(json)) throw new Error(json?.error || "sin_confirmacion");
      done.push({ clientId: record.clientId, duplicate: !!json.duplicate, at: Date.now() });
      doneIds.add(record.clientId);
      uploaded += 1;
      await outboxPut(db, "cola_confirmados", { at: Date.now(), items: done.slice(-400) });
    }
  } finally {
    try { db.close(); } catch { /* ignore */ }
    if (uploaded > 0 && self.registration?.showNotification) {
      try {
        await self.registration.showNotification("Reporte SSOMA", {
          body: uploaded === 1 ? "El reporte pendiente se subió correctamente." : "Los reportes pendientes se subieron correctamente.",
          icon: "./assets/icon-192.png",
          badge: "./assets/icon-192.png",
          tag: "ssoma-subido",
          renotify: true,
          lang: "es",
        });
      } catch { /* sin permiso de aviso */ }
    }
  }
}

self.addEventListener("sync", (event) => {
  if (event.tag !== OUTBOX_TAG) return;
  event.waitUntil(flushClosedApp());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((client) => client.url.includes(self.location.origin));
    if (open) return open.focus();
    return self.clients.openWindow("./");
  })());
});
