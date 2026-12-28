import {
  APP_NAME,
  APP_VERSION,
  APPS_SCRIPT_URL,
  CAUSAS,
  CAUSA_OTROS_MAX,
  PASS_MIN,
  FORM_CODE,
  TIPOS_MA,
  TIPOS_SST,
  clasificacion,
  emptyReport,
  formatFechaEs,
  hasPdf,
  isSesionDni,
  normalizeDni,
  nowParts,
  todayKey,
  uuid,
} from "./config.js";
import { login, changePassword, checkNewPassword } from "./auth.js";
import { bindAppHeight, bindFieldLock, isFieldDevice, preventBounce } from "./device.js";
import { store } from "./store.js";
import { onVoiceState, unlockVoice, voiceEnabled } from "./voice.js";
import { armBackgroundSync, flushNow, saveAndSync, startAutoSync, warmServer } from "./sync.js";
import { PhotoCamera, fileToJpeg } from "./camera.js";
import { SignaturePad } from "./sign.js";
import { botSpeak, botSpeakHelp, botToggleVoice } from "./bot.js";
import { buildReportPdf } from "./pdf.js";
import { applyUpdate, watchUpdates } from "./updates.js";
import {
  clearInstallFlag,
  installPrompt,
  installQrImage,
  installUrl,
  isAndroid,
  isStandalone,
  postponeInstall,
  runInstallPrompt,
  shouldOfferInstall,
  waitInstallPrompt,
} from "./install.js";

const photoCam = new PhotoCamera();
let sending = 0;
let signPad = null;
let draftTimer = 0;
let formScroll = 0;
const busy = new Set();

const state = {
  view: "boot",
  cfg: null,
  people: new Map(),
  draft: emptyReport(),
  online: navigator.onLine,
  lastSpeak: "",
  photoSlot: "",
  histOpen: "",
  camError: "",
  authDni: "",
  firstLogin: null,
  fabOpen: false,
  pdfUrl: "",
  pdfPreviews: [],
  pdfFile: null,
};

const WIFI_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h.01"></path><path d="M2 8.82a15 15 0 0 1 20 0"></path><path d="M5 12.859a10 10 0 0 1 14 0"></path><path d="M8.5 16.429a5 5 0 0 1 7 0"></path></svg>`;
const WIFI_OFF_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h.01"></path><path d="M8.5 16.429a5 5 0 0 1 7 0"></path><path d="m2 2 20 20"></path><path d="M5 12.859a10 10 0 0 1 5.17-2.69"></path><path d="M10.71 5.05A16 16 0 0 1 22.58 9"></path></svg>`;
const ELLIPSIS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1"></circle><circle cx="19" cy="12" r="1"></circle><circle cx="5" cy="12" r="1"></circle></svg>`;
const PDF_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"></path><path d="M14 2v5a1 1 0 0 0 1 1h5"></path><path d="M10 9H8"></path><path d="M16 13H8"></path><path d="M16 17H8"></path></svg>`;
const MESES_CORTO = ["ENE", "FEB", "MAR", "ABR", "MAY", "JUN", "JUL", "AGO", "SEP", "OCT", "NOV", "DIC"];
const MESES_LARGO = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function render(html) {
  document.getElementById("app").innerHTML = html;
}

function session() {
  return store.getSesion();
}

function personName(row) {
  return String(row?.nombreCompleto || row?.nombre || "").trim();
}

function findPerson(dni) {
  return state.people.get(normalizeDni(dni)) || null;
}

function pendingCount() {
  return store.countCola("reporte");
}

function padPend(n) {
  return String(n || 0).padStart(2, "0");
}

function connLabel() {
  if (!state.online) return "Sin internet";
  return sending ? "Enviando…" : "En línea";
}

function statusCard() {
  const online = state.online;
  return `<div class="header-status-card ${online ? "is-online" : "is-offline"}" id="header-status-card" aria-live="polite" aria-label="Pendientes y conexión">
    <div class="header-status-ring" aria-hidden="true">
      <span class="header-status-ring-inner">${online ? WIFI_SVG : WIFI_OFF_SVG}</span>
    </div>
    <div class="header-status-body">
      <div class="header-status-pend">Pendientes: <span class="header-status-pend-num" id="header-pendientes-count">${padPend(pendingCount())}</span></div>
      <div class="header-status-conn">
        <span class="header-status-conn-dot" aria-hidden="true"></span>
        <span class="header-status-conn-text" id="header-conn-label">${connLabel()}</span>
      </div>
    </div>
  </div>`;
}

function appBar({ title, sub = "", back = "" } = {}) {
  const lead = back
    ? `<button class="back-btn" data-act="${esc(back)}" type="button" aria-label="Volver">‹</button>`
    : `<img src="./assets/logo-qberries.png" alt="" width="32" height="32" style="border-radius:8px" />`;
  return `<header class="appbar">
    <div class="header-top-row">
      <div class="appbar-lead">${lead}</div>
      <div class="header-title-wrap">
        <div class="appbar-titles">
          <span class="kicker">Q BERRIES · SSOMA</span>
          <h1>${esc(title || APP_NAME)}</h1>
          ${sub ? `<p>${esc(sub)}</p>` : ""}
        </div>
      </div>
      ${statusCard()}
    </div>
  </header>
  <div class="speakbar ${state.lastSpeak ? "on" : ""}" id="speakbar"><span>${esc(state.lastSpeak || "")}</span></div>`;
}

function fechaRing() {
  const t = nowParts();
  const year = Number(t.fecha.slice(0, 4));
  const month = Number(t.fecha.slice(5, 7));
  const day = Number(t.fecha.slice(8, 10));
  const DAY_MS = 86400000;
  const yearStart = Date.UTC(year, 0, 1);
  const days = Math.round((Date.UTC(year + 1, 0, 1) - yearStart) / DAY_MS);
  const dayOfYear = Math.round((Date.UTC(year, month - 1, day) - yearStart) / DAY_MS) + 1;
  const deg = Math.round((dayOfYear / days) * 360);
  const tip = `Estamos en ${MESES_LARGO[month - 1]} — día ${dayOfYear} de ${days} del año`;
  return `<div class="fecha-ring-widget fecha-ring-widget--fab" id="fecha-ring-widget" data-act="toggle-fecha-ring" role="button" tabindex="0" aria-label="Fecha de hoy" title="${esc(tip)}">
    <div class="fecha-ring-circle" aria-hidden="true" style="background: conic-gradient(from 0deg, rgba(29, 78, 137, 0.92) 0deg, rgba(29, 78, 137, 0.92) ${deg}deg, rgba(22, 76, 124, 0.18) ${deg}deg, rgba(22, 76, 124, 0.18) 360deg);"></div>
    <div class="fecha-ring-content">
      <span class="fecha-ring-day">${day}</span>
      <span class="fecha-ring-month">${MESES_CORTO[month - 1]} ${year}</span>
    </div>
    <div class="fecha-ring-popover" id="fecha-ring-popover" role="tooltip" hidden>${esc(tip)}</div>
  </div>`;
}

function optionsFab({ report = false } = {}) {
  if (!session()) return "";
  return `<div class="fab-wrap ${state.fabOpen ? "is-open" : ""}">
    <div class="fab-menu" id="fab-menu" ${state.fabOpen ? "" : "hidden"}>
      <button class="fab-mini fab-mini--setup" data-act="go-setup" type="button">Ajustes</button>
      <button class="fab-mini fab-mini--pass" data-act="go-password" type="button">Contraseña</button>
      <button class="fab-mini fab-mini--danger" data-act="logout" type="button">Salir</button>
    </div>
    ${report ? `<button type="button" class="fab-pdf" id="fab-pdf-btn" data-act="make-pdf" aria-label="Generar PDF del registro">${PDF_SVG}</button>
    ${fechaRing()}` : ""}
    <button class="fab-options" id="fab-options-btn" data-act="toggle-fab" type="button" aria-label="Opciones rápidas" aria-expanded="${state.fabOpen ? "true" : "false"}">
      ${ELLIPSIS_SVG}
    </button>
  </div>`;
}

function openForm({ fresh = false } = {}) {
  const s = session();
  if (!s) { show("login"); return; }
  const saved = fresh ? null : store.getDraft();
  const foreign = saved?.reportanteDni && saved.reportanteDni !== s.dni;
  if (fresh || foreign) {
    store.clearDraft();
    state.draft = emptyReport(s);
  } else {
    state.draft = saved || emptyReport(s);
  }
  if (personName(s)) state.draft.reportante = personName(s);
  state.draft.reportanteDni = s?.dni || state.draft.reportanteDni || "";
  state.draft.fecha = todayKey();
  show("form");
}

function show(view) {
  const scroller = document.getElementById("form-scroll");
  if (scroller) formScroll = scroller.scrollTop;
  state.view = view;
  signPad = null;
  if (view !== "photo") photoCam.stop().catch(() => {});
  if (view === "login") return loginView();
  if (view === "password") return passwordView();
  if (view === "home" || view === "form") return formView();
  if (view === "history") return historyView();
  if (view === "detail") return detailView();
  if (view === "setup") return setupView();
  if (view === "photo") return photoView();
  if (session()) { state.view = "form"; return formView(); }
  state.view = "login";
  loginView();
}

function lockView() {
  state.view = "lock";
  render(`<section class="login-screen lock-screen">
    <div class="login-card">
      <img class="login-logo" src="./assets/logo-qberries.png" alt="Q Berries" />
      <h1>Ábrala en el celular</h1>
      <p>Reporte SSOMA solo se usa desde un celular. Escanee este código para abrirla.</p>
      <img class="qr-img" id="qr-img" alt="Código QR para abrir la aplicación en el celular" hidden />
      <p class="qr-link">${esc(installUrl())}</p>
    </div>
  </section>`);
  installQrImage().then((src) => {
    const img = document.getElementById("qr-img");
    if (!img) return;
    img.src = src;
    img.hidden = false;
  }).catch(() => {});
}

function welcomeView() {
  render(`<section class="hero">
    <div class="hero-card">
      <img class="logo" src="./assets/logo-qberries.png" alt="Q Berries" />
      <span class="kicker" style="color:#5c6b7a">SEGURIDAD, SALUD OCUPACIONAL Y MEDIO AMBIENTE</span>
      <h1>Reporte SSOMA</h1>
      <p>Actos y condiciones inseguras. Código ${esc(FORM_CODE)}. Funciona sin internet.</p>
      <p class="meta-line">Versión 01 · Revisión 24/12/2026</p>
      <button class="btn" data-act="enter" type="button">Entrar</button>
      <div style="height:10px"></div>
      <button class="btn ghost" data-act="install-app" type="button">Instalar en el celular</button>
    </div>
  </section>`);
}

function dniInput() {
  return `<div class="field">
    <label for="dni-login">Usuario (DNI)</label>
    <input id="dni-login" name="username" inputmode="numeric" maxlength="8" autocomplete="username" placeholder="8 dígitos" value="${esc(state.authDni)}" />
  </div>`;
}

function passInput(id, label, autocomplete, placeholder = "Contraseña") {
  return `<div class="field">
    <label for="${id}">${esc(label)}</label>
    <input id="${id}" type="password" maxlength="64" autocomplete="${autocomplete}" placeholder="${esc(placeholder)}" />
  </div>`;
}

function nameInput(value = "") {
  return `<div class="field">
    <label for="name-login">Nombres y apellidos</label>
    <input id="name-login" maxlength="120" autocomplete="name" placeholder="Nombre completo" value="${esc(value)}" />
  </div>`;
}

function newPassInputs() {
  return passInput("new-pass", "Nueva contraseña", "new-password", `Mínimo ${PASS_MIN} caracteres`)
    + passInput("confirm-pass", "Repita la nueva contraseña", "new-password", "Repita la contraseña");
}

function authForm(kind, fields, label) {
  return `<form id="auth-form" data-auth="${kind}" autocomplete="on" novalidate>
    ${fields}
    <p class="auth-error" id="auth-error" role="alert" hidden></p>
    <button class="btn" type="submit">${esc(label)}</button>
  </form>`;
}

function loginView() {
  const first = state.firstLogin;
  let body;
  if (first) {
    const known = first.nombre || findPerson(first.dni)?.nombre || "";
    body = `<h2 class="auth-title">Cree su contraseña</h2>
      <p>Es su primer ingreso con el DNI ${esc(first.dni)}. Elija una contraseña personal.</p>
      ${authForm("first", (known ? "" : nameInput()) + newPassInputs(), "Guardar y entrar")}
      <button class="auth-link" data-act="cancel-first" type="button">Volver</button>`;
  } else {
    body = `<p>Ingrese con su DNI y contraseña. La primera vez, su contraseña es su DNI.</p>
      ${authForm("login", dniInput() + passInput("pass-login", "Contraseña", "current-password"), "Entrar")}`;
  }
  render(`<section class="login-screen">
    <div class="login-card">
      <img class="login-logo" src="./assets/logo-qberries.png" alt="Q Berries" />
      <h1>Reporte SSOMA</h1>
      ${body}
    </div>
  </section>`);
}

function passwordView() {
  const s = session();
  render(`<div class="shell">
    ${appBar({ title: "Cambiar contraseña", sub: `DNI ${s?.dni || ""}`, back: "to-form" })}
    <div class="scroll">
      <section class="card">
        ${authForm("change", passInput("pass-login", "Contraseña actual", "current-password") + newPassInputs(), "Guardar contraseña")}
      </section>
    </div>
  </div>`);
}

function homeView() {
  const s = session();
  const hist = store.getHistorial();
  const draft = store.getDraft();
  render(`<div class="shell">
    ${appBar({ title: "Inicio", sub: personName(s) || "Reportante" })}
    <div class="scroll">
      <div class="stat-row">
        <div class="stat"><b>${pendingCount()}</b><span>Pendientes de envío</span></div>
        <div class="stat"><b>${hist.length}</b><span>Enviados</span></div>
      </div>
      ${!state.online ? `<p class="card sub">Sin internet. Puede reportar igual. El envío espera la señal.</p>` : ""}
      <div class="home-actions">
        <button class="btn" data-act="new-report" type="button">${draft ? "Continuar borrador" : "Nuevo reporte"}</button>
        <button class="btn ghost" data-act="go-history" type="button">Historial</button>
        <button class="btn soft" data-act="sync-now" type="button">Enviar pendientes</button>
        <button class="btn soft" data-act="go-setup" type="button">Ajustes</button>
        <button class="btn ghost" data-act="logout" type="button">Cerrar sesión</button>
      </div>
    </div>
    ${optionsFab()}
  </div>`);
  preventBounce(document.querySelector(".scroll"));
}

function choiceBtn(act, value, current) {
  return `<button class="choice ${current === value ? "on" : ""}" data-act="${act}" data-val="${esc(value)}" type="button">${esc(value)}</button>`;
}

const PHOTO_TITLES = {
  descripcion: "Foto del evento",
  accion: "Foto de la acción",
  recomendacion: "Foto de la recomendación",
};

function photoBlock(slot) {
  const title = PHOTO_TITLES[slot];
  const src = state.draft.fotos?.[slot] || "";
  return `<div class="field" id="photo-${esc(slot)}">
    <label>${esc(title)}</label>
    <div class="photo-box">
      <div class="photo-thumb">${src ? `<img src="${src}" alt="Foto" />` : "FOTO"}</div>
      <div class="photo-actions">
        <button class="btn" data-act="take-photo" data-slot="${esc(slot)}" type="button">Tomar foto</button>
        <button class="btn ghost" data-act="pick-photo" data-slot="${esc(slot)}" type="button">Galería</button>
        ${src ? `<button class="btn soft" data-act="clear-photo" data-slot="${esc(slot)}" type="button">Quitar</button>` : ""}
      </div>
    </div>
    <input class="file-photo" data-slot="${esc(slot)}" type="file" accept="image/*" hidden />
  </div>`;
}

function textField(id, label, value, { area = false } = {}) {
  const control = area
    ? `<textarea id="${id}" rows="4">${esc(value)}</textarea>`
    : `<input id="${id}" value="${esc(value)}" autocomplete="off" />`;
  return `<div class="field" id="f-${id}">
    <label for="${id}">${esc(label)}</label>
    ${control}
  </div>`;
}

const TIPO_GROUPS = [
  ["sst", "SEGURIDAD Y SALUD", TIPOS_SST],
  ["ma", "MEDIO AMBIENTE", TIPOS_MA],
];
const CAUSA_OTROS = "Otros";
const CAUSA_OPTIONS = [...CAUSAS.filter((c) => c !== CAUSA_OTROS), CAUSA_OTROS];
const ARROW_SVG = `<svg class="cselect-arrow" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;

function setClasificacion(d, { sst, ma }) {
  d.seguridad_y_salud = sst;
  d.medio_ambiente = ma;
  d.tipo = [sst, ma].filter(Boolean).join(", ");
  d.gestion = [sst && "SEGURIDAD Y SALUD", ma && "MEDIO AMBIENTE"].filter(Boolean).join(", ");
}

function clasificacionText(r) {
  const { sst, ma } = clasificacion(r);
  return [sst && `SEGURIDAD Y SALUD: ${sst}`, ma && `MEDIO AMBIENTE: ${ma}`].filter(Boolean).join(" · ");
}

function selectValue(text, placeholder, note = "") {
  if (!text) return `<span class="cselect-placeholder">${esc(placeholder)}</span>`;
  return `<span class="cselect-value">${note ? `<small>${esc(note)}</small>` : ""}<span>${esc(text)}</span></span>`;
}

function selectOpt(act, value, on, extra = "") {
  return `<button class="cselect-opt ${on ? "on" : ""}" data-act="${act}" data-val="${esc(value)}" type="button" role="option" aria-selected="${on}">
    <span class="cselect-check" aria-hidden="true"><svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5 6.5 12 13 4.5"/></svg></span><span class="cselect-text">${esc(value)}${extra}</span>
  </button>`;
}

function customSelect(id, label, current, options, { multi = false, footer = "" } = {}) {
  return `<label id="${id}-label" for="${id}-btn">${esc(label)}</label>
  <div class="cselect" id="${id}-select">
    <button class="cselect-btn" id="${id}-btn" data-act="toggle-select" type="button" aria-labelledby="${id}-label ${id}-current" aria-haspopup="listbox" aria-expanded="false" aria-controls="${id}-list">
      <span class="cselect-current" id="${id}-current">${current}</span>
      ${ARROW_SVG}
    </button>
    <div class="cselect-list" id="${id}-list" hidden>
      <div role="listbox" aria-label="${esc(label)}" ${multi ? 'aria-multiselectable="true"' : ""}>${options}</div>
      ${footer}
    </div>
  </div>`;
}

function tipoSelects(r) {
  const current = clasificacion(r);
  return TIPO_GROUPS.map(([id, gestion, tipos]) => `<div class="cselect-field">
    ${customSelect(id, gestion, selectValue(current[id], "Seleccione"), tipos.map((t) => selectOpt("set-tipo", t, t === current[id])).join(""))}
  </div>`).join("");
}

function causaNames(r) {
  const otros = String(r.causa_otros || "").trim();
  return (r.causas || []).map((c) => (c === CAUSA_OTROS && otros ? `${CAUSA_OTROS}: ${otros}` : c));
}

function causaValue(r) {
  const names = causaNames(r);
  const note = names.length > 1 ? `${names.length} CAUSAS` : "";
  return selectValue(names.join(", "), "Seleccione una o más causas", note);
}

function causaSelect(r) {
  const selected = r.causas || [];
  const otrosOn = selected.includes(CAUSA_OTROS);
  const otros = String(r.causa_otros || "").slice(0, CAUSA_OTROS_MAX);
  const options = CAUSA_OPTIONS.map((c) => selectOpt(
    "toggle-causa",
    c,
    selected.includes(c),
    c === CAUSA_OTROS ? `<small id="otros-shown">${otrosOn ? esc(otros) : ""}</small>` : ""
  )).join("");
  const footer = `<div class="otros-box" id="otros-box" ${otrosOn ? "" : "hidden"}>
      <div class="otros-saved" id="otros-saved" ${otros ? "" : "hidden"}>
        <button class="otros-edit" data-act="edit-otros" type="button">Editar otra causa</button>
      </div>
      <div class="otros-editor" id="otros-editor" ${otros ? "hidden" : ""}>
        <input id="causa_otros" value="${esc(otros)}" maxlength="${CAUSA_OTROS_MAX}" placeholder="Escriba la otra causa" aria-label="Otra causa" aria-describedby="otros-count" autocomplete="off" enterkeyhint="done" />
        <button class="otros-save" data-act="save-otros" type="button">Guardar</button>
        <span class="otros-count" id="otros-count">${otros.length}/${CAUSA_OTROS_MAX}</span>
      </div>
    </div>
    <button class="cselect-done" data-act="close-select" type="button">Listo</button>`;
  return customSelect("causa", "Causas", causaValue(r), options, { multi: true, footer });
}

function setSelectOpen(wrap, open) {
  const list = wrap?.querySelector(".cselect-list");
  const btn = wrap?.querySelector(".cselect-btn");
  if (!list || !btn) return;
  wrap.classList.toggle("open", open);
  list.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  if (open) {
    const target = list.offsetHeight > window.innerHeight * 0.6 ? wrap : list;
    target.scrollIntoView({ block: target === wrap ? "start" : "nearest", behavior: "smooth" });
  }
}

function closeSelects(except = null) {
  document.querySelectorAll(".cselect.open").forEach((wrap) => {
    if (wrap !== except) setSelectOpen(wrap, false);
  });
}

function formView() {
  const d = state.draft;
  render(`<div class="shell">
    ${appBar({ title: "Formato de reporte", sub: personName(session()) || FORM_CODE, back: "go-history" })}
    <div class="scroll" id="form-scroll">
      <section class="card">
        <h2>Datos generales</h2>
        <p class="sub">Marque el origen y complete empresa y lugar.</p>
        <div class="field">
          <label>Origen</label>
          <div class="choice-grid">
            ${choiceBtn("set-origen", "PROPIO", d.origen)}
            ${choiceBtn("set-origen", "TERCERO", d.origen)}
          </div>
        </div>
        ${textField("empresa", "Nombre de la empresa contratista / área", d.empresa)}
        ${textField("lugar", "Lugar de ocurrencia", d.lugar)}
        ${textField("persona", "Nombre de la persona reportada", d.persona)}
      </section>

      <div class="section-banner">CLASIFICACIÓN</div>
      <section class="card">
        <div class="field" id="f-tipo">
          ${tipoSelects(d)}
        </div>
      </section>

      <div class="section-banner">CAUSA</div>
      <section class="card">
        <div class="field" id="f-causa">
          ${causaSelect(d)}
        </div>
      </section>

      <div class="section-banner">DESCRIPCIÓN DEL EVENTO</div>
      <section class="card">
        ${textField("descripcion", "¿Qué pasó?", d.descripcion, { area: true })}
        ${photoBlock("descripcion")}
      </section>

      <div class="section-banner">ACCIÓN INMEDIATA</div>
      <section class="card">
        ${textField("accion", "¿Qué se hizo en el momento para reducir el riesgo?", d.accion, { area: true })}
        ${photoBlock("accion")}
      </section>

      <div class="section-banner">RECOMENDACIÓN</div>
      <section class="card">
        ${textField("recomendacion", "¿Qué se debería hacer para evitar su repetición?", d.recomendacion, { area: true })}
        ${photoBlock("recomendacion")}
      </section>

      <section class="card">
        ${textField("reportante", "Nombre del reportante", d.reportante)}
        <div class="field">
          <label>Firma</label>
          <div class="sign-wrap"><canvas id="firma"></canvas></div>
          <div style="height:8px"></div>
          <button class="btn ghost" data-act="clear-sign" type="button">Borrar firma</button>
        </div>
      </section>
    </div>
    <div class="footer">
      <button class="btn" data-act="submit-report" type="button">Enviar reporte</button>
    </div>
    ${optionsFab({ report: true })}
  </div>`);
  preventBounce(document.getElementById("form-scroll"));
  bindFormInputs();
  mountSignature();
}

function historyView() {
  const cola = store.getCola().filter((r) => r.type === "reporte");
  const hist = store.getHistorial();
  const rows = [
    ...cola.map((r) => ({ ...r, status: "pendiente" })),
    ...hist.map((r) => ({ ...r, status: "enviado" })),
  ];
  render(`<div class="shell">
    ${appBar({ title: "Historial", sub: "Reportes de este celular", back: "to-form" })}
    <div class="scroll">
      <section class="card">
        ${rows.length ? rows.map((r) => {
          const p = r.payload || {};
          return `<div class="list-row">
            <button class="list-item" data-act="open-detail" data-id="${esc(r.clientId)}" type="button">
              <div>
                <b>${esc(p.lugar || "Sin lugar")}</b>
                <span>${esc(formatFechaEs(p.fecha || p.fecha_local))} · ${esc(p.tipo || "")}</span>
              </div>
              <i class="tag ${r.status === "pendiente" ? "wait" : "ok"}">${r.status === "pendiente" ? "Pendiente" : "Enviado"}</i>
            </button>
            ${hasPdf(r) ? `<button class="list-pdf" data-act="record-pdf" data-id="${esc(r.clientId)}" type="button" aria-label="Ver PDF de ${esc(p.lugar || "este reporte")}">${PDF_SVG}<span>PDF</span></button>` : ""}
          </div>`;
        }).join("") : `<p class="empty">Todavía no hay reportes.</p>`}
      </section>
      <div class="home-actions">
        <button class="btn" data-act="to-form" type="button">Volver al reporte</button>
        <button class="btn soft" data-act="sync-now" type="button">Enviar pendientes</button>
        <button class="btn ghost" data-act="logout" type="button">Cerrar sesión</button>
      </div>
    </div>
    ${optionsFab()}
  </div>`);
  preventBounce(document.querySelector(".scroll"));
}

function findRecord(id) {
  return store.getCola().find((r) => r.clientId === id) || store.getHistorial().find((r) => r.clientId === id) || null;
}

function detailView() {
  const row = findRecord(state.histOpen);
  const p = row?.payload || {};
  const pending = store.getCola().some((r) => r.clientId === state.histOpen);
  render(`<div class="shell">
    ${appBar({ title: "Detalle", sub: pending ? "Pendiente de envío" : "Enviado", back: "go-history" })}
    <div class="scroll">
      <section class="card">
        <h2>${esc(p.lugar || "Reporte")}</h2>
        <p class="sub">${esc(formatFechaEs(p.fecha))} · ${esc(p.origen)} · ${esc(p.empresa)}</p>
        <p><b>Persona:</b> ${esc(p.persona)}</p>
        <p><b>Clasificación:</b> ${esc(clasificacionText(p))}</p>
        <p><b>Causa:</b> ${esc(causaNames(p).join(", "))}</p>
        <p><b>Descripción:</b> ${esc(p.descripcion)}</p>
        <p><b>Acción:</b> ${esc(p.accion)}</p>
        <p><b>Recomendación:</b> ${esc(p.recomendacion)}</p>
        <p><b>Reportante:</b> ${esc(p.reportante)}</p>
        ${hasPdf(row) ? `<button class="btn pdf-btn" data-act="record-pdf" data-id="${esc(row.clientId)}" type="button">${PDF_SVG}Ver PDF</button>` : ""}
      </section>
    </div>
    ${optionsFab()}
  </div>`);
}

function setupView() {
  render(`<div class="shell">
    ${appBar({ title: "Ajustes", sub: `Versión ${APP_VERSION}`, back: "to-form" })}
    <div class="scroll">
      <section class="card">
        <h2>Actualizar app</h2>
        <p class="sub">Descarga la versión más reciente de la aplicación.</p>
        <button class="btn" data-act="update-app" type="button">Actualizar</button>
      </section>
      <section class="card qr-box">
        <h2>QR para instalar</h2>
        <p class="sub">Escanee este código con otro celular para instalar la aplicación.</p>
        <img class="qr-img" id="qr-img" alt="Código QR para instalar la aplicación" hidden />
        <p class="qr-link">${esc(installUrl())}</p>
        <a class="btn" id="qr-download" data-act="stay" download="qr-instalar-ssoma.png" hidden>Descargar QR</a>
        <button class="btn soft" data-act="share-install" type="button">Compartir enlace</button>
        ${isStandalone() ? "" : `<button class="btn ghost" data-act="install-app" type="button">Instalar en este equipo</button>`}
      </section>
      <section class="card">
        <h2>Borrar caché</h2>
        <p class="sub">Limpia los archivos temporales. Sus reportes y su sesión se conservan.</p>
        <button class="btn danger" data-act="clear-cache" type="button">Borrar caché</button>
      </section>
    </div>
    ${optionsFab()}
  </div>`);
  installQrImage().then((src) => {
    const img = document.getElementById("qr-img");
    const dl = document.getElementById("qr-download");
    if (!img || !dl) return;
    img.src = src;
    dl.href = src;
    img.hidden = false;
    dl.hidden = false;
  }).catch(() => {});
}

function photoView() {
  render(`<div class="shell">
    ${appBar({ title: "Cámara", sub: "Tome la foto del hallazgo", back: "close-photo" })}
    <div class="scroll">
      <div class="cam-live"><video id="photo-cam" playsinline muted autoplay></video></div>
      <p class="scan-live">${state.camError || "Enfoque y pulse Capturar."}</p>
      <button class="btn" data-act="capture-photo" type="button">Capturar</button>
      <div style="height:8px"></div>
      <button class="btn ghost" data-act="pick-photo-fallback" type="button">Usar galería</button>
      <div style="height:8px"></div>
      <button class="btn soft" data-act="close-photo" type="button">Cancelar</button>
      <input class="file-photo" data-slot="${esc(state.photoSlot)}" type="file" accept="image/*" hidden />
    </div>
  </div>`);
  startPhotoCam();
}

function openAlert(html) {
  const host = document.createElement("div");
  host.id = "alert-host";
  host.innerHTML = html;
  document.body.appendChild(host);
}

function dismissAlert() {
  document.getElementById("alert-host")?.remove();
  const urls = [state.pdfUrl, ...state.pdfPreviews].filter(Boolean);
  state.pdfUrl = "";
  state.pdfPreviews = [];
  state.pdfFile = null;
  if (urls.length) setTimeout(() => urls.forEach((url) => URL.revokeObjectURL(url)), 60000);
}

function nextPaint() {
  return new Promise((resolve) => setTimeout(resolve, 30));
}

async function makePdf() {
  const d = state.view === "form" ? collectForm({ withSign: true }) : (store.getDraft() || state.draft);
  d.fecha = todayKey();
  d.form_code = FORM_CODE;
  if (state.view === "form") store.setDraft(d);
  await showPdf(d, "Formato QB-GH-FOR-148 con lo que llenó. Se genera en el celular, antes de enviar.");
}

async function openRecordPdf(id) {
  const row = findRecord(id);
  if (!hasPdf(row)) {
    showAlert("PDF", "El PDF de este reporte ya no está disponible. Se guarda por 24 horas.");
    return;
  }
  const p = row.payload || {};
  await showPdf({ ...p, fecha: p.fecha || p.fecha_local }, "Formato QB-GH-FOR-148 de este reporte. Disponible por 24 horas.");
}

async function showPdf(d, note) {
  dismissAlert();
  openAlert(`<div class="modal-back" data-act="stay">
    <div class="modal" data-act="stay">
      <h3>Generando PDF…</h3>
      <p>Un momento, por favor.</p>
    </div>
  </div>`);
  try {
    await nextPaint();
    const built = await buildReportPdf(d);
    const name = `QB-GH-FOR-148-${d.fecha}.pdf`;
    dismissAlert();
    state.pdfUrl = URL.createObjectURL(built.blob);
    state.pdfPreviews = built.previews;
    let canShare = false;
    try {
      state.pdfFile = new File([built.blob], name, { type: "application/pdf" });
      canShare = !!navigator.canShare?.({ files: [state.pdfFile] });
    } catch { /* sin compartir */ }
    openAlert(`<div class="modal-back" data-act="dismiss-alert">
      <div class="modal pdf-modal" data-act="stay">
        <h3>PDF del reporte</h3>
        <p>${esc(note)}</p>
        <div class="pdf-preview">
          ${built.previews.map((src, i) => `<img src="${src}" alt="Vista previa, página ${i + 1}" />`).join("")}
        </div>
        <a class="btn" data-act="stay" href="${state.pdfUrl}" download="${esc(name)}">Descargar PDF</a>
        <div class="${canShare ? "row2" : ""} pdf-actions">
          ${canShare ? `<button class="btn soft" data-act="share-pdf" type="button">Compartir</button>` : ""}
          <button class="btn ghost" data-act="dismiss-alert" type="button">Cerrar</button>
        </div>
      </div>
    </div>`);
  } catch {
    showAlert("PDF", "No se pudo generar el PDF en este celular.");
  }
}

async function sharePdf() {
  if (!state.pdfFile) return;
  try {
    await navigator.share({ files: [state.pdfFile], title: state.pdfFile.name });
  } catch { /* cancelado */ }
}

function showAlert(title, text) {
  dismissAlert();
  openAlert(`<div class="modal-back" data-act="dismiss-alert">
    <div class="modal" data-act="stay">
      <h3>${esc(title)}</h3>
      <p>${esc(text)}</p>
      <button class="btn" data-act="dismiss-alert" type="button">Entendido</button>
    </div>
  </div>`);
}

function collectForm({ withSign = false } = {}) {
  const d = state.draft;
  if (!d.fotos) d.fotos = { descripcion: "", accion: "", recomendacion: "" };
  if (!Array.isArray(d.causas)) d.causas = [];
  setClasificacion(d, clasificacion(d));
  const val = (id) => document.getElementById(id)?.value ?? d[id] ?? "";
  d.causa_otros = d.causas.includes(CAUSA_OTROS) ? String(val("causa_otros")).trim().slice(0, CAUSA_OTROS_MAX) : "";
  d.empresa = String(val("empresa")).trim();
  d.fecha = todayKey();
  d.lugar = String(val("lugar")).trim();
  d.persona = String(val("persona")).trim();
  d.descripcion = String(val("descripcion")).trim();
  d.accion = String(val("accion")).trim();
  d.recomendacion = String(val("recomendacion")).trim();
  d.reportante = String(val("reportante")).trim();
  if (withSign && signPad && !signPad.isEmpty()) d.firma = signPad.toDataUrl();
  d.updatedAt = Date.now();
  state.draft = d;
  return d;
}

function persistDraft(withSign = false) {
  if (state.view !== "form") return;
  clearTimeout(draftTimer);
  store.setDraft(collectForm({ withSign }));
}

function paintStatus() {
  const card = document.getElementById("header-status-card");
  const count = document.getElementById("header-pendientes-count");
  const label = document.getElementById("header-conn-label");
  if (count) count.textContent = padPend(pendingCount());
  if (label) label.textContent = connLabel();
  if (card) {
    card.classList.toggle("is-online", state.online);
    card.classList.toggle("is-offline", !state.online);
    const ring = card.querySelector(".header-status-ring-inner");
    if (ring) ring.innerHTML = state.online ? WIFI_SVG : WIFI_OFF_SVG;
  }
}

function closeFab() {
  state.fabOpen = false;
  const wrap = document.querySelector(".fab-wrap");
  const menu = document.getElementById("fab-menu");
  const btn = document.getElementById("fab-options-btn");
  wrap?.classList.remove("is-open");
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function markChoice(act, value) {
  document.querySelectorAll(`[data-act="${act}"]`).forEach((el) => {
    el.classList.toggle("on", el.dataset.val === value);
  });
}

function paintOpt(el, on) {
  el.classList.toggle("on", on);
  el.setAttribute("aria-selected", String(on));
}

function pickTipo(value) {
  const group = TIPO_GROUPS.find(([, , tipos]) => tipos.includes(value));
  if (!group) return;
  const id = group[0];
  const current = clasificacion(state.draft);
  const next = current[id] === value ? "" : value;
  setClasificacion(state.draft, { ...current, [id]: next });
  document.querySelectorAll(`#${id}-list [data-act="set-tipo"]`).forEach((el) => paintOpt(el, el.dataset.val === next));
  const label = document.getElementById(`${id}-current`);
  if (label) label.innerHTML = selectValue(next, "Seleccione");
  if (next) document.getElementById("f-tipo")?.classList.remove("bad");
  closeSelects();
  scheduleDraft();
}

function paintCausas() {
  const d = state.draft;
  const current = document.getElementById("causa-current");
  if (current) current.innerHTML = causaValue(d);
  const shown = document.getElementById("otros-shown");
  if (shown) shown.textContent = d.causa_otros || "";
  const count = document.getElementById("otros-count");
  const input = document.getElementById("causa_otros");
  if (count && input) count.textContent = `${input.value.length}/${CAUSA_OTROS_MAX}`;
}

function setOtrosEditing(editing) {
  const editor = document.getElementById("otros-editor");
  const saved = document.getElementById("otros-saved");
  const input = document.getElementById("causa_otros");
  if (!editor || !saved || !input) return;
  editor.hidden = !editing;
  saved.hidden = editing;
  if (editing) {
    input.focus({ preventScroll: true });
    editor.scrollIntoView({ block: "center", behavior: "smooth" });
  } else {
    input.blur();
  }
}

function toggleCausa(btn) {
  const val = btn.dataset.val;
  const set = new Set(state.draft.causas || []);
  const on = !set.has(val);
  if (on) set.add(val); else set.delete(val);
  state.draft.causas = [...set];
  paintOpt(btn, on);
  if (set.size) document.getElementById("f-causa")?.classList.remove("bad");
  if (val === CAUSA_OTROS) {
    document.getElementById("otros-box").hidden = !on;
    const input = document.getElementById("causa_otros");
    input.value = "";
    input.classList.remove("bad");
    if (on) setOtrosEditing(true);
  }
  scheduleDraft();
  paintCausas();
}

function saveOtros() {
  const input = document.getElementById("causa_otros");
  if (!input) return;
  input.value = input.value.trim();
  if (!input.value) {
    input.classList.add("bad");
    input.focus();
    return;
  }
  input.classList.remove("bad");
  persistDraft();
  paintCausas();
  setOtrosEditing(false);
}

function scheduleDraft() {
  collectForm();
  clearTimeout(draftTimer);
  draftTimer = setTimeout(persistDraft, 400);
}

function bindFormInputs() {
  document.querySelectorAll("#form-scroll input:not([type=file]), #form-scroll textarea").forEach((el) => {
    el.addEventListener("input", () => {
      el.closest(".field")?.classList.remove("bad");
      scheduleDraft();
      if (el.id === "causa_otros") {
        el.classList.remove("bad");
        paintCausas();
      }
    });
    el.addEventListener("change", scheduleDraft);
  });
}

function mountSignature() {
  const canvas = document.getElementById("firma");
  if (!canvas) return;
  signPad = new SignaturePad(canvas, () => { persistDraft(true); warmServer(); });
  if (state.draft.firma) signPad.fromDataUrl(state.draft.firma);
}

function markBad(id) {
  document.getElementById(`f-${id}`)?.classList.add("bad");
}

function validate(d) {
  const missing = [];
  if (!d.origen) missing.push("origen");
  if (!d.empresa) missing.push("empresa");
  if (!d.fecha) missing.push("fecha");
  if (!d.lugar) missing.push("lugar");
  if (!d.persona) missing.push("persona");
  if (!d.seguridad_y_salud && !d.medio_ambiente) missing.push("tipo");
  if (!(d.causas || []).length) missing.push("causa");
  if ((d.causas || []).includes(CAUSA_OTROS) && !d.causa_otros) missing.push("causa_otros");
  if (!d.descripcion) missing.push("descripcion");
  if (!d.accion) missing.push("accion");
  if (!d.recomendacion) missing.push("recomendacion");
  if (!d.reportante) missing.push("reportante");
  if (!d.firma) missing.push("firma");
  return missing;
}

function authError(text) {
  const el = document.getElementById("auth-error");
  if (!el) return;
  el.textContent = text || "";
  el.hidden = !text;
}

function personFrom(res, fallback = "") {
  const dni = normalizeDni(res.dni);
  const hit = findPerson(dni);
  const nombre = String(res.nombre || fallback || hit?.nombre || "").trim();
  return { dni, nombre, nombreCompleto: nombre, cargo: hit?.cargo || "" };
}

function startFirstLogin(res, fallback = "") {
  const person = personFrom(res, fallback);
  state.firstLogin = { dni: person.dni, nombre: person.nombre };
  state.authDni = person.dni;
  loginView();
}

async function submitAuth(form) {
  const kind = form.dataset.auth;
  const val = (id) => String(document.getElementById(id)?.value || "").trim();
  const dni = kind === "first" ? state.firstLogin.dni
    : state.view === "password" ? session()?.dni || ""
    : val("dni-login").replace(/\D/g, "");
  const pass = val("pass-login");
  const next = val("new-pass");
  const name = val("name-login").toUpperCase();
  authError("");
  if (!isSesionDni(dni)) { authError("Escriba un DNI de 8 números."); return; }
  state.authDni = dni;

  if (kind === "login") {
    const res = await login(dni, pass);
    if (!res.ok) { authError(res.error); return; }
    if (res.mustChange) {
      startFirstLogin(res);
      state.firstLogin.current = pass;
      return;
    }
    finishLogin(personFrom(res));
    return;
  }

  const current = kind === "first" ? state.firstLogin.current : pass;
  if (!current) { authError("Ingrese la contraseña actual."); return; }
  if (document.getElementById("name-login") && name.length < 5) { authError("Escriba su nombre completo."); return; }
  const invalid = checkNewPassword(dni, next, val("confirm-pass"), current);
  if (invalid) { authError(invalid); return; }
  const nombre = state.firstLogin?.nombre || name || findPerson(dni)?.nombre || "";
  const res = await changePassword({ dni, current, next, nombre });
  if (!res.ok) { authError(res.error); return; }
  if (kind === "first") {
    finishLogin(personFrom(res, nombre));
    return;
  }
  openForm();
  showAlert("Contraseña", "Su contraseña se actualizó correctamente.");
}

function finishLogin(person) {
  state.firstLogin = null;
  state.authDni = "";
  store.setSesion(person);
  const who = personName(person);
  botSpeak(who ? `Bienvenido ${who}` : "Bienvenido", { flush: true });
  openForm();
}

async function startPhotoCam() {
  const video = document.getElementById("photo-cam");
  if (!video) return;
  try {
    await photoCam.start(video);
    state.camError = "";
  } catch {
    state.camError = "No se pudo abrir la cámara. Use Galería.";
    const live = document.querySelector(".scan-live");
    if (live) live.textContent = state.camError;
  }
}

function backToForm() {
  show("form");
  const scroller = document.getElementById("form-scroll");
  if (scroller) scroller.scrollTop = formScroll;
}

function applyPhoto(slot, dataUrl) {
  if (state.view === "form") collectForm({ withSign: true });
  state.draft.fotos = { ...(state.draft.fotos || {}), [slot]: dataUrl };
  store.setDraft(state.draft);
  const block = document.getElementById(`photo-${slot}`);
  if (state.view === "form" && block) block.outerHTML = photoBlock(slot);
  else backToForm();
}

async function reloadApp() {
  persistDraft(true);
  await store.whenSaved();
  location.reload();
}

function showUpdateBar() {
  if (document.getElementById("update-bar")) return;
  const bar = document.createElement("div");
  bar.id = "update-bar";
  bar.className = "update-bar";
  bar.setAttribute("role", "status");
  bar.innerHTML = `<div><b>Nueva versión disponible</b><span>Sus datos se conservan.</span></div>
    <button class="btn" data-act="update-app" type="button">Actualizar</button>`;
  document.body.appendChild(bar);
}

async function updateApp(btn) {
  if (navigator.onLine === false) {
    showAlert("Actualizar", "Necesita internet para actualizar la app.");
    return;
  }
  if (btn) btn.textContent = "Actualizando…";
  try {
    await applyUpdate();
    await reloadApp();
  } catch {
    if (btn) btn.textContent = "Actualizar";
    showAlert("Actualizar", "No se pudo actualizar. Revise su conexión.");
  }
}

async function clearCache() {
  if (navigator.onLine === false) {
    showAlert("Caché", "Necesita internet para borrar la caché y volver a descargar la app.");
    return;
  }
  try {
    const probe = await fetch("./index.html", { cache: "no-store" });
    if (!probe.ok) throw new Error("sin_red");
    const regs = await navigator.serviceWorker?.getRegistrations?.() || [];
    await Promise.all(regs.map((reg) => reg.unregister()));
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
    await reloadApp();
  } catch {
    showAlert("Caché", "No se pudo borrar la caché. Revise su conexión.");
  }
}

function installHelp() {
  return isAndroid()
    ? "Abra el menú ⋮ del navegador y elija Instalar aplicación o Agregar a la pantalla principal."
    : "En el menú del navegador elija Instalar app o Agregar a pantalla de inicio.";
}

async function offerInstall() {
  const offer = shouldOfferInstall();
  clearInstallFlag();
  if (!offer) return;
  await waitInstallPrompt();
  if (isStandalone() || document.getElementById("alert-host")) return;
  openAlert(`<div class="modal-back" data-act="install-later">
    <div class="modal install-modal" data-act="stay" role="dialog" aria-label="Instalar aplicación">
      <img class="login-logo" src="./assets/logo-qberries.png" alt="" />
      <h3>Instale Reporte SSOMA</h3>
      <p id="install-note">${esc(installPrompt() ? "Téngala en su pantalla de inicio y úsela incluso sin internet." : installHelp())}</p>
      <button class="btn" data-act="install-app" type="button">Instalar</button>
      <button class="btn ghost" data-act="install-later" type="button">Ahora no</button>
    </div>
  </div>`);
}

async function installApp() {
  if (!installPrompt()) await waitInstallPrompt(1200);
  const result = await runInstallPrompt();
  if (result === "manual") {
    showAlert("Instalar", installHelp());
    return;
  }
  postponeInstall();
  dismissAlert();
}

async function shareInstall() {
  const url = installUrl();
  try {
    if (navigator.share) {
      await navigator.share({ title: APP_NAME, text: "Instale Reporte SSOMA", url });
      return;
    }
    await navigator.clipboard.writeText(url);
    showAlert("Enlace", "Enlace de instalación copiado.");
  } catch (err) {
    if (err?.name !== "AbortError") showAlert("Enlace", url);
  }
}

async function submitReport() {
  const d = collectForm({ withSign: true });
  store.setDraft(d);
  const missing = validate(d);
  if (missing.length) {
    missing.forEach(markBad);
    if (missing.includes("causa_otros")) markBad("causa");
    showAlert("Faltan datos", missing.length === 1 && missing[0] === "causa_otros"
      ? "Escriba la otra causa en la opción Otros."
      : "Complete origen, empresa, lugar, clasificación, causa, textos y firma.");
    botSpeak("Faltan datos en el formulario.", { flush: true });
    return;
  }
  const t = nowParts();
  const s = session() || {};
  const record = {
    clientId: `reporte:${t.fecha}:${uuid()}`,
    type: "reporte",
    createdAt: Date.now(),
    payload: {
      ...d,
      fecha_local: t.fecha,
      hora_local: t.hora,
      reportante_dni: s.dni || d.reportanteDni || "",
      form_code: FORM_CODE,
    },
  };
  clearTimeout(draftTimer);
  const delivery = saveAndSync(record);
  store.clearDraft();
  state.draft = emptyReport(s);
  openForm({ fresh: true });

  const savedText = store.getScriptUrl()
    ? "Quedó en este celular. Se sube solo cuando vuelva internet."
    : "Quedó guardado en este celular.";
  const canSend = navigator.onLine !== false && !!store.getScriptUrl();
  if (canSend) {
    sending += 1;
    paintStatus();
    showAlert("Enviando", "Su reporte quedó guardado y se está enviando.");
  } else {
    botSpeak("Reporte guardado en el celular. Se enviará cuando haya señal.", { flush: true });
    showAlert("Guardado", savedText);
  }
  const host = document.getElementById("alert-host");
  delivery.then((result) => {
    if (!canSend) return;
    sending -= 1;
    paintStatus();
    if (state.view === "history") show("history");
    const sent = result.status === "enviado";
    botSpeak(sent ? "Reporte enviado." : "Reporte guardado en el celular. Se enviará cuando haya señal.", { flush: true });
    if (host?.isConnected) {
      host.querySelector("h3").textContent = sent ? "Enviado" : "Guardado";
      host.querySelector("p").textContent = sent ? "El reporte se envió correctamente." : savedText;
    }
  });
}

async function once(key, btn, job) {
  if (busy.has(key)) return;
  busy.add(key);
  if (btn) btn.disabled = true;
  try {
    await job();
  } finally {
    busy.delete(key);
    if (btn) btn.disabled = false;
  }
}

async function onClick(e) {
  const btn = e.target.closest("[data-act]");
  const labelFor = e.target.closest("label")?.htmlFor;
  closeSelects(e.target.closest(".cselect") || (labelFor ? document.getElementById(labelFor)?.closest(".cselect") : null));
  if (btn?.dataset.act !== "toggle-fecha-ring") {
    const pop = document.getElementById("fecha-ring-popover");
    if (pop) pop.hidden = true;
  }
  if (!btn) {
    if (!e.target.closest(".fab-wrap")) closeFab();
    return;
  }
  const act = btn.dataset.act;
  if (act === "stay") return;
  if (act === "share-pdf") { await sharePdf(); return; }
  if (act === "dismiss-alert") {
    if (e.target.closest(".modal") && !e.target.closest("[data-act='dismiss-alert']") && btn.classList.contains("modal-back")) return;
    dismissAlert();
    return;
  }
  unlockVoice();
  if (act !== "toggle-fab") closeFab();
  if (act === "toggle-fab") {
    state.fabOpen = !state.fabOpen;
    const wrap = document.querySelector(".fab-wrap");
    const menu = document.getElementById("fab-menu");
    wrap?.classList.toggle("is-open", state.fabOpen);
    if (menu) menu.hidden = !state.fabOpen;
    btn.setAttribute("aria-expanded", state.fabOpen ? "true" : "false");
    return;
  }
  if (act === "toggle-fecha-ring") {
    const pop = document.getElementById("fecha-ring-popover");
    if (pop) pop.hidden = !pop.hidden;
    return;
  }
  if (act === "make-pdf") { await once(act, btn, makePdf); return; }
  if (act === "record-pdf") { await once("make-pdf", btn, () => openRecordPdf(btn.dataset.id)); return; }
  if (act === "enter") {
    botSpeakHelp("login");
    if (session()) openForm();
    else show("login");
    return;
  }
  if (act === "to-form") { persistDraft(true); openForm(); return; }
  if (act === "to-home") { persistDraft(true); openForm(); return; }
  if (act === "cancel-first") {
    if (busy.has("auth")) return;
    state.firstLogin = null;
    loginView();
    return;
  }
  if (act === "go-password") { persistDraft(true); state.fabOpen = false; show("password"); return; }
  if (act === "new-report") {
    const s = session();
    state.draft = store.getDraft() || emptyReport(s);
    if (!state.draft.reportante) state.draft.reportante = personName(s);
    botSpeakHelp("form");
    show("form");
    return;
  }
  if (act === "go-history") { persistDraft(true); state.fabOpen = false; show("history"); return; }
  if (act === "open-detail") { state.histOpen = btn.dataset.id; show("detail"); return; }
  if (act === "go-setup") { persistDraft(true); state.fabOpen = false; show("setup"); return; }
  if (act === "logout") {
    persistDraft(true);
    store.clearSesion();
    state.fabOpen = false;
    show("login");
    return;
  }
  if (act === "sync-now") {
    await once(act, btn, async () => {
      if (pendingCount() && state.online && store.getScriptUrl()) showAlert("Envío", "Enviando reportes pendientes…");
      const summary = await flushNow();
      paintStatus();
      showAlert("Envío", summary?.sent ? `Se enviaron ${summary.sent} reporte(s).` : (pendingCount() ? "Siguen pendientes. Revise su conexión a internet." : "No hay pendientes."));
      if (state.view === "history") show("history");
    });
    return;
  }
  if (act === "update-app") { await once(act, btn, () => updateApp(btn)); return; }
  if (act === "install-later") { postponeInstall(); dismissAlert(); return; }
  if (act === "share-install") { await shareInstall(); return; }
  if (act === "clear-cache") { await once(act, btn, clearCache); return; }
  if (act === "set-origen") {
    state.draft.origen = btn.dataset.val;
    markChoice("set-origen", state.draft.origen);
    scheduleDraft();
    return;
  }
  if (act === "toggle-select") {
    setSelectOpen(btn.closest(".cselect"), btn.getAttribute("aria-expanded") !== "true");
    return;
  }
  if (act === "close-select") {
    const wrap = btn.closest(".cselect");
    setSelectOpen(wrap, false);
    wrap.querySelector(".cselect-btn").scrollIntoView({ block: "nearest", behavior: "smooth" });
    return;
  }
  if (act === "set-tipo") {
    pickTipo(btn.dataset.val);
    return;
  }
  if (act === "toggle-causa") { toggleCausa(btn); return; }
  if (act === "edit-otros") { setOtrosEditing(true); return; }
  if (act === "save-otros") { saveOtros(); return; }
  if (act === "take-photo") {
    persistDraft(true);
    state.photoSlot = btn.dataset.slot;
    state.camError = "";
    show("photo");
    return;
  }
  if (act === "pick-photo") {
    persistDraft(true);
    const input = document.querySelector(`.file-photo[data-slot="${btn.dataset.slot}"]`);
    if (input) input.value = "";
    input?.click();
    return;
  }
  if (act === "pick-photo-fallback") {
    const input = document.querySelector(`.file-photo[data-slot="${state.photoSlot}"]`);
    input?.click();
    return;
  }
  if (act === "clear-photo") {
    applyPhoto(btn.dataset.slot, "");
    return;
  }
  if (act === "capture-photo") {
    await once(act, btn, async () => {
      try {
        const shot = photoCam.capture();
        await photoCam.stop();
        applyPhoto(state.photoSlot, shot);
      } catch {
        showAlert("Foto", "No se pudo capturar. Intente de nuevo.");
      }
    });
    return;
  }
  if (act === "close-photo") {
    await photoCam.stop();
    backToForm();
    return;
  }
  if (act === "clear-sign") {
    signPad?.clear();
    state.draft.firma = "";
    scheduleDraft();
    return;
  }
  if (act === "submit-report") { await once(act, btn, submitReport); return; }
  if (act === "bot-help") {
    const key = state.view === "login" ? "login" : state.view === "form" ? "form" : "welcome";
    botSpeakHelp(state.online ? key : "offline");
    return;
  }
  if (act === "toggle-voice") { botToggleVoice(); return; }
  if (act === "install-app") { await once(act, btn, installApp); }
}

async function onFile(e) {
  const input = e.target.closest(".file-photo");
  if (!input?.files?.[0]) return;
  try {
    const jpeg = await fileToJpeg(input.files[0]);
    applyPhoto(input.dataset.slot, jpeg);
  } catch {
    showAlert("Foto", "No se pudo leer la imagen.");
  }
}

function mapCatalog(raw) {
  const map = new Map();
  const byDni = raw?.byDni && typeof raw.byDni === "object" ? raw.byDni : {};
  for (const [dni, row] of Object.entries(byDni)) {
    const id = normalizeDni(dni);
    if (!isSesionDni(id)) continue;
    map.set(id, { dni: id, nombre: String(row.nombre || "").trim(), cargo: String(row.cargo || "").trim() });
  }
  return map;
}

async function loadJson(path, fallback) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(path, { cache: "no-cache", signal: ctrl.signal });
    if (!res.ok) throw new Error(path);
    return await res.json();
  } catch {
    try {
      const hit = await caches.match(path, { ignoreSearch: true });
      if (hit) return await hit.json();
    } catch { /* sin caché */ }
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

async function boot() {
  bindAppHeight();
  bindFieldLock();
  if (!isFieldDevice()) {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
    }
    document.body.addEventListener("click", (e) => {
      if (e.target.closest("#update-bar, #alert-host")) onClick(e).catch(() => {});
    });
    lockView();
    watchUpdates(showUpdateBar);
    return;
  }
  window.addEventListener("ssoma-installable", () => {
    const note = document.getElementById("install-note");
    if (note) note.textContent = "Téngala en su pantalla de inicio y úsela incluso sin internet.";
  });
  window.addEventListener("appinstalled", () => {
    window.__installPrompt = null;
    if (document.querySelector(".install-modal")) dismissAlert();
  });
  window.addEventListener("online", () => {
    state.online = true;
    if (state.view === "form") persistDraft(true);
    paintStatus();
  });
  window.addEventListener("offline", () => {
    state.online = false;
    if (state.view === "form") persistDraft(true);
    paintStatus();
  });
  onVoiceState((on, phrase) => {
    state.lastSpeak = on ? phrase : "";
    const el = document.getElementById("speakbar");
    if (!el) return;
    el.classList.toggle("on", on);
    const span = el.querySelector("span");
    if (span) span.textContent = phrase || "";
  });
  document.getElementById("app").addEventListener("click", (e) => { onClick(e).catch(() => {}); });
  document.body.addEventListener("click", (e) => {
    if (e.target.closest("#alert-host, #update-bar")) onClick(e).catch(() => {});
  });
  document.getElementById("app").addEventListener("change", (e) => { onFile(e).catch(() => {}); });
  document.getElementById("app").addEventListener("keydown", (e) => {
    const select = e.key === "Escape" ? e.target.closest?.(".cselect.open") : null;
    if (select) {
      setSelectOpen(select, false);
      select.querySelector(".cselect-btn")?.focus();
    }
    if (e.key === "Enter" && e.target?.id === "causa_otros") {
      e.preventDefault();
      saveOtros();
    }
  });
  document.getElementById("app").addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.target.closest?.("#auth-form");
    if (!form) return;
    unlockVoice();
    const btn = form.querySelector('[type="submit"]');
    const label = btn.textContent;
    if (busy.has("auth")) return;
    btn.textContent = "Un momento…";
    once("auth", btn, () => submitAuth(form))
      .catch(() => authError("No se pudo completar. Intente de nuevo."))
      .finally(() => { btn.textContent = label; });
  });
  document.getElementById("app").addEventListener("input", (e) => {
    if (e.target.id !== "dni-login") return;
    const clean = e.target.value.replace(/\D/g, "").slice(0, 8);
    if (clean !== e.target.value) e.target.value = clean;
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
  }

  const loading = Promise.all([
    loadJson("./data/config.json", {}),
    loadJson("./data/supervisors.json", { byDni: {} }),
  ]);
  await store.restore();
  if (!store.getScriptUrl()) store.setScriptUrl(APPS_SCRIPT_URL);
  const applyConfig = ([cfg, catalog]) => {
    state.cfg = cfg;
    state.people = mapCatalog(catalog);
    const url = cfg.appsScriptUrl || APPS_SCRIPT_URL;
    if (url !== store.getScriptUrl()) store.setScriptUrl(url);
  };
  if (session()) {
    openForm();
    applyConfig(await loading);
    const s = session();
    const hit = s && !s.nombreCompleto ? findPerson(s.dni) : null;
    if (hit) {
      store.setSesion({ ...s, nombre: hit.nombre, nombreCompleto: hit.nombre, cargo: hit.cargo });
      state.draft.reportante = hit.nombre;
      const input = document.getElementById("reportante");
      if (input) input.value = hit.nombre;
      const sub = document.querySelector(".appbar p");
      if (sub) sub.textContent = hit.nombre;
    }
  } else {
    applyConfig(await loading);
    show("login");
    botSpeakHelp("login");
  }
  watchUpdates(showUpdateBar);
  offerInstall().catch(() => {});
  startAutoSync(() => {
    paintStatus();
    if (state.view === "history") show("history");
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      try { persistDraft(true); } catch { /* segundo plano */ }
    }
  });
  window.addEventListener("pagehide", () => {
    try { persistDraft(true); store.checkpoint(); } catch { /* cierre */ }
    armBackgroundSync();
  });
}

boot();
