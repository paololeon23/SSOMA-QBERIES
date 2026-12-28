import { APP_VERSION, APPS_SCRIPT_URL, PASS_MIN, normalizeDni, isSesionDni } from "./config.js";
import { store } from "./store.js";

const AUTH_TIMEOUT_MS = 20000;

function fail(error, code = "ERROR") {
  return { ok: false, error, code };
}

async function callApi(action, data) {
  const url = store.getScriptUrl() || APPS_SCRIPT_URL;
  if (navigator.onLine === false) return fail("Sin internet. Intente cuando tenga señal.", "OFFLINE");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), AUTH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action, ...data, clientVersion: APP_VERSION }),
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: ctrl.signal,
    });
    if (!res.ok) return fail("No se pudo conectar con el servidor.", "OFFLINE");
    const json = JSON.parse(await res.text());
    if (json.error === "lock_timeout") return fail("El servidor está ocupado. Intente de nuevo.", "BUSY");
    if (json.error === "peticion_desconocida") return fail("El servicio no está disponible. Intente más tarde.", "OLD_API");
    return json;
  } catch {
    return fail("No se pudo conectar con el servidor.", "OFFLINE");
  } finally {
    clearTimeout(timer);
  }
}

export function checkNewPassword(dni, pass, confirm, current = "") {
  if (pass.length < PASS_MIN) return `La contraseña debe tener al menos ${PASS_MIN} caracteres.`;
  if (pass === dni) return "Elija una contraseña distinta a su DNI.";
  if (current && pass === current) return "La nueva contraseña debe ser distinta a la actual.";
  if (pass !== confirm) return "Las contraseñas no coinciden.";
  return "";
}

export function login(dniRaw, passRaw) {
  const dni = normalizeDni(dniRaw);
  const password = String(passRaw || "").trim();
  if (!isSesionDni(dni) || !password) return Promise.resolve(fail("Escriba el DNI de 8 números y la contraseña.", "INPUT"));
  return callApi("verificarAcceso", { dni, password });
}

export function changePassword({ dni: dniRaw, current, next, nombre = "" }) {
  const dni = normalizeDni(dniRaw);
  const currentPassword = String(current || "").trim();
  const password = String(next || "").trim();
  if (!isSesionDni(dni)) return Promise.resolve(fail("Escriba un DNI de 8 números.", "DNI"));
  if (!currentPassword) return Promise.resolve(fail("Ingrese la contraseña actual.", "CURRENT"));
  const invalid = checkNewPassword(dni, password, password, currentPassword);
  if (invalid) return Promise.resolve(fail(invalid, "INPUT"));
  return callApi("setPassword", { dni, currentPassword, password, nombre });
}
