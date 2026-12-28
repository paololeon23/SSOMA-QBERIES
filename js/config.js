export const APP_VERSION = "3.1.0";
export const CACHE_NAME = "ssoma-qb-v37";
export const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbxVZ5-1nzPid3wuDvQsTIxdY_Z4OEBH2Qf6TzBS0oRgQALJDOrVEVsL0uic4VEuhrmK/exec";
export const APP_NAME = "Reporte SSOMA";
export const FORM_CODE = "QB-GH-FOR-148";
export const FORM_VERSION = "01";

export const APP_ASSETS = [
  "./",
  "./index.html",
  "./qr.html",
  "./manifest.webmanifest",
  "./sw.js",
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
  "./js/vendor/jsqr.js",
  "./js/vendor/qrcode.js",
  "./data/config.json",
  "./data/supervisors.json",
  "./assets/logo-qberries.png",
  "./assets/formato-for-148.png",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/apple-touch-icon.png",
];

export const TZ = "America/Lima";
export const HISTORY_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const PDF_TTL_MS = 24 * 60 * 60 * 1000;

export function hasPdf(record, now = Date.now()) {
  const at = Number(record?.createdAt || record?.savedAt || 0);
  return at > 0 && now - at < PDF_TTL_MS;
}

export const STORAGE_KEYS = {
  cola: "cola_pendiente",
  historial: "historial_enviados",
  borrador: "borrador_reporte",
  prefs: "preferencias",
  sesion: "sesion_reportante",
  scriptUrl: "apps_script_url",
  cuentas: "cuentas_acceso",
};

export const CAUSAS_SST = [
  "Orden y Limpieza",
  "Herramientas, Materiales y Equipos",
  "Ergonomía",
  "Productos Peligrosos",
  "Segregación de residuos",
  "Otros",
];

export const CAUSAS_MA = [
  "Análisis de tareas",
  "Equipo de Protección Personal",
  "Conducción de vehículos",
  "Infraestructura",
  "Práctica Ambiental Inadecuada",
];

export const CAUSAS = [...CAUSAS_SST, ...CAUSAS_MA];
export const CAUSA_OTROS_MAX = 50;
export const PASS_MIN = 6;

export const TIPOS_SST = ["ACTO", "CONDICIÓN", "INCIDENTE"];
export const TIPOS_MA = ["ASPECTO", "IMPACTO"];

export function clasificacion(r = {}) {
  const legacy = r.seguridad_y_salud == null && r.medio_ambiente == null ? String(r.tipo || "") : "";
  const pick = (value, list) => (list.includes(value) ? value : list.includes(legacy) ? legacy : "");
  return {
    sst: pick(r.seguridad_y_salud, TIPOS_SST),
    ma: pick(r.medio_ambiente, TIPOS_MA),
  };
}

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function nowParts(timeZone = TZ) {
  const d = new Date();
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return {
    fecha: `${parts.year}-${parts.month}-${parts.day}`,
    hora: `${parts.hour}:${parts.minute}:${parts.second}.${ms}`,
    iso: d.toISOString(),
    ms: d.getTime(),
    timeZone,
  };
}

export function todayKey(timeZone = TZ) {
  return nowParts(timeZone).fecha;
}

export function formatFechaEs(iso) {
  const s = String(iso || "").slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return s;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export function normalizeDni(raw) {
  const text = String(raw || "").trim();
  const eight = text.match(/\d{8}/);
  if (eight) return eight[0];
  return text.replace(/\D/g, "");
}

export function isSesionDni(raw) {
  return /^\d{8}$/.test(normalizeDni(raw));
}

export function parseQr(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const dni = normalizeDni(text);
  if (/^\d{8,12}$/.test(dni)) {
    return { kind: "dni", id: dni, dni, apellido: "", nombre: "", area: "" };
  }
  if (text.startsWith("{")) {
    try {
      const j = JSON.parse(text);
      const id = normalizeDni(j.dni || j.id || "") || String(j.id || "");
      return {
        kind: "dni",
        id,
        dni: normalizeDni(j.dni || id),
        apellido: String(j.ln || j.apellido || "").toUpperCase(),
        nombre: String(j.fn || j.nombre || ""),
        area: String(j.area || ""),
      };
    } catch {
      return null;
    }
  }
  const p = text.split("|").map((s) => s.trim());
  if (p[0] === "QB1" && (p[1] === "SUP" || p[1] === "WRK")) {
    return {
      kind: p[1] === "SUP" ? "sup" : "wrk",
      id: normalizeDni(p[2]) || p[2] || "",
      dni: normalizeDni(p[2]),
      apellido: (p[3] || "").toUpperCase(),
      nombre: p[4] || "",
      area: p[5] || "",
    };
  }
  return null;
}

export function emptyReport(session = null) {
  const t = nowParts();
  return {
    origen: "",
    empresa: "",
    fecha: t.fecha,
    lugar: "",
    persona: "",
    gestion: "",
    tipo: "",
    seguridad_y_salud: "",
    medio_ambiente: "",
    causas: [],
    causa_otros: "",
    descripcion: "",
    accion: "",
    recomendacion: "",
    fotos: { descripcion: "", accion: "", recomendacion: "" },
    reportante: session?.nombreCompleto || session?.nombre || "",
    reportanteDni: session?.dni || "",
    firma: "",
    updatedAt: Date.now(),
  };
}
