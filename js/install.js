const DISMISS_KEY = "ssoma_instalar_luego";
let vendor = null;

export function installUrl() {
  const url = new URL("./index.html", location.href);
  url.search = "?instalar=1";
  url.hash = "";
  return url.href;
}

export function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches
    || window.matchMedia?.("(display-mode: fullscreen)").matches
    || navigator.standalone === true;
}

export function isAndroid() {
  return /Android/i.test(navigator.userAgent) || navigator.userAgentData?.platform === "Android";
}

export function wantsInstall() {
  return new URLSearchParams(location.search).has("instalar");
}

export function clearInstallFlag() {
  if (!wantsInstall()) return;
  const url = new URL(location.href);
  url.searchParams.delete("instalar");
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
}

export function shouldOfferInstall() {
  if (isStandalone()) return false;
  if (wantsInstall()) return true;
  if (!isAndroid()) return false;
  try { return sessionStorage.getItem(DISMISS_KEY) !== "1"; } catch { return true; }
}

export function postponeInstall() {
  try { sessionStorage.setItem(DISMISS_KEY, "1"); } catch { /* sin almacenamiento */ }
}

export function installPrompt() {
  return window.__installPrompt || null;
}

export function waitInstallPrompt(ms = 1500) {
  if (installPrompt()) return Promise.resolve(installPrompt());
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("ssoma-installable", done);
      resolve(installPrompt());
    };
    const timer = setTimeout(done, ms);
    window.addEventListener("ssoma-installable", done);
  });
}

export async function runInstallPrompt() {
  const prompt = installPrompt();
  if (!prompt) return "manual";
  window.__installPrompt = null;
  try {
    await prompt.prompt();
    const choice = await prompt.userChoice;
    return choice?.outcome === "accepted" ? "accepted" : "dismissed";
  } catch {
    return "manual";
  }
}

function loadVendor() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  vendor ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "./js/vendor/qrcode.js";
    script.onload = () => resolve(window.qrcode);
    script.onerror = () => { vendor = null; reject(new Error("qr")); };
    document.head.appendChild(script);
  });
  return vendor;
}

export async function installQrImage() {
  const qrcode = await loadVendor();
  const qr = qrcode(0, "M");
  qr.addData(installUrl());
  qr.make();
  const count = qr.getModuleCount();
  const cell = 12;
  const quiet = 4;
  const size = (count + quiet * 2) * cell;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#122434";
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
    }
  }
  return canvas.toDataURL("image/png");
}
