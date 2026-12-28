/**
 * ============================================================
 * API · REPORTE SSOMA — Q Berries (QB-GH-FOR-148)
 * Reportes, fotos en Drive y acceso con DNI
 * ============================================================
 *
 * SETUP
 * 1) Abre un Google Sheet nuevo para SSOMA
 * 2) Extensiones → Apps Script → pega ESTE archivo completo
 * 3) Ejecuta una vez setupSheets y autoriza Sheets y Drive
 * 4) Implementar → Nueva implementación → Aplicación web
 *    - Ejecutar como: Yo
 *    - Quién tiene acceso: Cualquier persona
 * 5) Copia la URL …/exec en data/config.json → appsScriptUrl
 *
 * HOJAS (se crean solas)
 *  Reportes     Un reporte por fila. Fotos y firma quedan como enlace
 *               en su propia celda: se presiona y se abre en Drive.
 *  ACCESO-SSOMA DNI | NOMBRE | PASSWORD_HASH | MUST_CHANGE | ACTIVO |
 *               CREADO_EN | UPDATED_AT | ULTIMO_INGRESO
 *               Solo guarda el hash con sal, nunca la contraseña.
 *
 * ACCESO
 *  - Primer ingreso: usuario = DNI y contraseña = DNI.
 *    La app pide crear una contraseña nueva.
 *  - Solo ingresan los DNI que estén en ACCESO-SSOMA.
 *  - Para dar de alta a alguien: escribe su DNI y NOMBRE
 *    en ACCESO-SSOMA y deja PASSWORD_HASH vacío.
 *  - Para reiniciar una contraseña: borra el contenido de PASSWORD_HASH.
 *  - Para bloquear a alguien: pon ACTIVO = FALSE.
 *
 * PROPIEDADES DEL SCRIPT (opcionales)
 *  SPREADSHEET_ID            Solo si el script no está dentro de la hoja
 *
 * ENDPOINTS
 *  POST { type: "reporte", clientId, payload }
 *  POST { action: "verificarAcceso", dni, password }
 *  POST { action: "setPassword", dni, currentPassword, password, nombre }
 *  GET  ?action=ping
 *  GET  ?action=reportes [&limit=]
 *  GET  ?action=drive
 */

var APP_VERSION = "3.2.0";
var TZ = "America/Lima";
var FORM_CODE = "QB-GH-FOR-148";
var CACHE_TTL_SEC = 21600;
var SHEET_NAME = "Reportes";
var ACCESS_SHEET_NAME = "ACCESO-SSOMA";
var FOLDER_NAME = "SSOMA Reportes QB-GH-FOR-148";
var FOLDER_PROP = "ssoma_drive_folder_id";
var HASH_ROUNDS = 300;
var MAX_FAILS = 8;
var FAIL_WINDOW_SEC = 600;

var COLS = [
  "fecha_local",
  "hora_guardado",
  "origen",
  "empresa_area",
  "lugar",
  "persona_reportada",
  "seguridad_y_salud",
  "medio_ambiente",
  "causas",
  "causa_otros",
  "descripcion",
  "accion_inmediata",
  "recomendacion",
  "reportante_dni",
  "reportante_nombre",
  "foto_descripcion",
  "foto_accion",
  "foto_recomendacion",
  "firma",
  "client_id"
];

var OLD_COLS = ["recibido_en", "fecha_evento", "gestion", "carpeta_drive", "form_code"];

var LINK_COLS = {
  foto_descripcion: "Ver foto del evento",
  foto_accion: "Ver foto de la acción",
  foto_recomendacion: "Ver foto de la recomendación",
  firma: "Ver firma"
};

var ACCESS_COLS = [
  "DNI",
  "NOMBRE",
  "PASSWORD_HASH",
  "MUST_CHANGE",
  "ACTIVO",
  "CREADO_EN",
  "UPDATED_AT",
  "ULTIMO_INGRESO"
];

var TIPOS_SST = ["ACTO", "CONDICIÓN", "INCIDENTE"];
var TIPOS_MA = ["ASPECTO", "IMPACTO"];

/* -------------------- HTTP -------------------- */

function doGet(e) {
  var q = (e && e.parameter) ? e.parameter : {};
  var action = String(q.action || q.path || q.ruta || "ping").toLowerCase().trim();
  try {
    if (action === "reportes" || action === "lista") {
      return jsonOut(withLock_(function () {
        return { ok: true, version: APP_VERSION, reportes: listReportes_(q) };
      }));
    }
    if (action === "drive") {
      return jsonOut({ ok: true, carpeta: FOLDER_NAME, carpeta_drive: folderUrl_() });
    }
    if (action !== "ping") {
      return jsonOut({ ok: false, error: "Acción no válida" });
    }
    return jsonOut({
      ok: true,
      ping: true,
      version: APP_VERSION,
      app: "Reporte SSOMA QBerries",
      form: FORM_CODE,
      time: new Date().toISOString(),
      timezone: TZ
    });
  } catch (err) {
    return jsonOut({ ok: false, error: errText_(err) });
  }
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : "";
    var body;
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch (parseErr) {
      return jsonOut({ ok: false, error: "json_invalido" });
    }
    var action = String(body.action || "").trim();
    if (action === "verificarAcceso" || action === "login") {
      return jsonOut(withLock_(function () { return verificarAcceso_(body); }));
    }
    if (action === "setPassword" || action === "cambiarPassword") {
      return jsonOut(withLock_(function () { return setPassword_(body); }));
    }
    if (action === "ping") {
      return jsonOut({ ok: true, ping: true, version: APP_VERSION });
    }
    if (String(body.type || "").toLowerCase() === "reporte" || (body.payload && body.clientId)) {
      return jsonOut(saveReport_(body));
    }
    return jsonOut({ ok: false, error: "peticion_desconocida" });
  } catch (err) {
    return jsonOut({ ok: false, error: errText_(err) });
  }
}

function withLock_(job) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return { ok: false, error: "lock_timeout" };
  try {
    var out = job();
    SpreadsheetApp.flush();
    return out;
  } finally {
    lock.releaseLock();
  }
}

/* -------------------- Reportes -------------------- */

function saveReport_(body) {
  var clientId = String(body.clientId || "").trim().slice(0, 80);
  if (!clientId) return { ok: false, error: "sin_client_id" };
  if (clientIdSeen_(clientId)) return { ok: true, saved: true, duplicate: true };

  var p = body.payload || {};
  var now = new Date();
  var saved = savedStamp_(p, body.createdAt, now);
  var dni = onlyDni_(p.reportante_dni || p.reportanteDni || "");
  var stamp = saved.fecha.replace(/-/g, "") + "-" + saved.hora.replace(/:/g, "") + "-" + (dni || "sd") + "-" + clientId.slice(-6);
  var fotos = p.fotos || {};
  var firmaExt = /^data:image\/jpe?g/i.test(String(p.firma || "")) ? ".jpg" : ".png";

  var files = [
    ["foto_descripcion", fotos.descripcion, "desc-" + stamp + ".jpg"],
    ["foto_accion", fotos.accion, "acc-" + stamp + ".jpg"],
    ["foto_recomendacion", fotos.recomendacion, "rec-" + stamp + ".jpg"],
    ["firma", p.firma, "firma-" + stamp + firmaExt]
  ];

  var links = {};
  var created = [];
  var discard = function () {
    for (var j = 0; j < created.length; j++) {
      try { created[j].setTrashed(true); } catch (trashErr) { /* se ignora */ }
    }
    created = [];
  };
  try {
    // Las fotos se suben sin bloquear a los demás usuarios.
    var dayFolder = null;
    for (var i = 0; i < files.length; i++) {
      var dataUrl = String(files[i][1] || "");
      if (!dataUrl) continue;
      if (!dayFolder) dayFolder = dayFolder_(saved.fecha);
      var file = saveDataUrl_(dataUrl, dayFolder, files[i][2]);
      created.push(file);
      links[files[i][0]] = "https://drive.google.com/file/d/" + file.getId() + "/view?usp=drivesdk";
    }

    var causas = Array.isArray(p.causas)
      ? p.causas.map(function (c) { return clean_(c); }).filter(Boolean)
      : clean_(p.causas).split("|").map(clean_).filter(Boolean);
    var otros = causas.indexOf("Otros") >= 0 ? clean_(p.causa_otros).slice(0, 50) : "";
    var clase = clasificacion_([p.seguridad_y_salud, p.medio_ambiente, p.tipo].join(","));
    var reportante = clean_(p.reportante) || accessName_(dni);

    var values = {
      fecha_local: saved.fecha,
      hora_guardado: saved.hora,
      origen: clean_(p.origen).toUpperCase(),
      empresa_area: text_(p.empresa, 180),
      lugar: text_(p.lugar, 180),
      persona_reportada: text_(p.persona, 180),
      seguridad_y_salud: clase.sst,
      medio_ambiente: clase.ma,
      causas: text_(causas.join(" | "), 600),
      causa_otros: text_(otros, 50),
      descripcion: text_(p.descripcion, 4000),
      accion_inmediata: text_(p.accion, 4000),
      recomendacion: text_(p.recomendacion, 4000),
      reportante_dni: dni,
      reportante_nombre: text_(reportante, 180),
      client_id: clientId
    };

    var written = withLock_(function () {
      var pack = reportSheet_();
      if (clientIdSeen_(clientId) || clientIdInSheet_(pack, clientId)) {
        clientIdMark_(clientId);
        return { ok: true, saved: true, duplicate: true };
      }
      var at = nextRow_(pack.sh);
      writeRow_(pack, at, values);
      writeLinks_(pack, at, links);
      SpreadsheetApp.flush();
      clientIdMark_(clientId);
      return { ok: true, saved: true, duplicate: false };
    });
    if (!written.ok || written.duplicate) {
      discard();
      return written;
    }
  } catch (err) {
    discard();
    throw err;
  }

  return {
    ok: true,
    saved: true,
    duplicate: false,
    fecha_local: saved.fecha,
    hora_guardado: saved.hora,
    foto_descripcion: links.foto_descripcion || "",
    foto_accion: links.foto_accion || "",
    foto_recomendacion: links.foto_recomendacion || "",
    firma: links.firma || ""
  };
}

function clasificacion_(raw) {
  var out = { sst: "", ma: "" };
  String(raw || "").split(",").forEach(function (part) {
    var tipo = clean_(part).toUpperCase();
    if (tipo === "CONDICION") tipo = "CONDICIÓN";
    if (!out.sst && TIPOS_SST.indexOf(tipo) >= 0) out.sst = tipo;
    if (!out.ma && TIPOS_MA.indexOf(tipo) >= 0) out.ma = tipo;
  });
  return out;
}

function reportSheet_() {
  if (_sheets[SHEET_NAME]) return _sheets[SHEET_NAME];
  var cache = CacheService.getScriptCache();
  var key = "schema:" + APP_VERSION;
  if (!cache.get(key)) {
    migrateReportSheet_();
    cache.put(key, "1", CACHE_TTL_SEC);
  }
  return ensureSheet_(SHEET_NAME, COLS);
}

/** Pasa la hoja anterior al formato nuevo sin perder los reportes. */
function migrateReportSheet_() {
  var sh = spreadsheet_().getSheetByName(SHEET_NAME);
  if (!sh || !sh.getLastColumn()) return;
  var headers = function () {
    return sh.getRange(1, 1, 1, sh.getLastColumn()).getDisplayValues()[0]
      .map(function (h) { return clean_(h).toLowerCase(); });
  };
  var hdrs = headers();
  var tipoCol = hdrs.indexOf("tipo") + 1;
  if (tipoCol > 0) {
    var last = sh.getLastRow();
    var tipos = last > 1 ? sh.getRange(2, tipoCol, last - 1, 1).getDisplayValues() : [];
    sh.insertColumnAfter(tipoCol);
    sh.getRange(1, tipoCol, 1, 2).setValues([["seguridad_y_salud", "medio_ambiente"]]);
    if (tipos.length) {
      var range = sh.getRange(2, tipoCol, tipos.length, 2);
      range.setNumberFormat("@");
      range.setValues(tipos.map(function (r) {
        var c = clasificacion_(r[0]);
        return [c.sst, c.ma];
      }));
    }
    hdrs = headers();
  }
  for (var i = hdrs.length - 1; i >= 0; i--) {
    if (OLD_COLS.indexOf(hdrs[i]) >= 0) sh.deleteColumn(i + 1);
  }
  if (tipoCol > 0) paintSheetHead_(sh);
}

/** Fecha y hora en que el usuario guardó el reporte. Nunca queda vacía. */
function savedStamp_(p, createdAt, now) {
  var fecha = isoDate_(p.fecha_local);
  var m = String(p.hora_local || "").match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (fecha && m) {
    return { fecha: fecha, hora: pad2_(m[1]) + ":" + m[2] + ":" + (m[3] || "00") };
  }
  var ms = Number(createdAt || p.createdAt || 0);
  var base = ms > 0 ? new Date(ms) : now;
  if (isNaN(base.getTime())) base = now;
  return {
    fecha: Utilities.formatDate(base, TZ, "yyyy-MM-dd"),
    hora: Utilities.formatDate(base, TZ, "HH:mm:ss")
  };
}

function listReportes_(q) {
  var pack = reportSheet_();
  var sh = pack.sh;
  var last = sh.getLastRow();
  if (last < 2) return [];
  var limit = Math.min(80, Math.max(1, Number(q.limit || 40) || 40));
  var start = Math.max(2, last - limit + 1);
  var range = sh.getRange(start, 1, last - start + 1, pack.width);
  var values = range.getDisplayValues();
  var rich = range.getRichTextValues();
  var formulas = range.getFormulas();
  var out = [];
  for (var i = values.length - 1; i >= 0; i--) {
    var item = {};
    for (var c = 0; c < COLS.length; c++) {
      var name = COLS[c];
      var idx = pack.map[name] - 1;
      item[name] = LINK_COLS[name]
        ? linkFromCell_(values[i][idx], rich[i][idx], formulas[i][idx])
        : String(values[i][idx] || "");
    }
    item.reportante_dni = onlyDni_(item.reportante_dni);
    out.push(item);
  }
  return out;
}

function clientIdInSheet_(pack, clientId) {
  var last = pack.sh.getLastRow();
  if (last < 2) return false;
  var start = Math.max(2, last - 1999);
  var range = pack.sh.getRange(start, pack.map.client_id, last - start + 1, 1);
  return !!range.createTextFinder(clientId).matchEntireCell(true).matchCase(true).findNext();
}

function clientIdSeen_(clientId) {
  try {
    return !!CacheService.getScriptCache().get("id:" + clientId);
  } catch (e) {
    return false;
  }
}

function clientIdMark_(clientId) {
  try {
    CacheService.getScriptCache().put("id:" + clientId, "1", CACHE_TTL_SEC);
  } catch (e) { /* la hoja sigue cubriendo duplicados */ }
}

/* -------------------- Drive -------------------- */

function saveDataUrl_(dataUrl, folder, filename) {
  var m = String(dataUrl).match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([\s\S]+)$/i);
  if (!m) throw new Error("imagen_invalida");
  var mime = m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase();
  var blob = Utilities.newBlob(Utilities.base64Decode(m[2]), mime, filename);
  return folder.createFile(blob);
}

function writeLinks_(pack, row, links) {
  var byCol = {};
  var cols = [];
  for (var key in links) {
    var col = pack.map[key];
    if (!col || !links[key]) continue;
    byCol[col] = SpreadsheetApp.newRichTextValue()
      .setText(LINK_COLS[key] || links[key])
      .setLinkUrl(links[key])
      .build();
    cols.push(col);
  }
  cols.sort(function (a, b) { return a - b; });
  var i = 0;
  while (i < cols.length) {
    var start = cols[i];
    var run = [byCol[start]];
    while (i + 1 < cols.length && cols[i + 1] === cols[i] + 1) run.push(byCol[cols[++i]]);
    pack.sh.getRange(row, start, 1, run.length).setRichTextValues([run]);
    i++;
  }
}

function linkFromCell_(value, rich, formula) {
  try {
    var url = rich && rich.getLinkUrl();
    if (url) return url;
  } catch (e) { /* celda sin enlace */ }
  var m = String(formula || "").match(/HYPERLINK\("([^"]+)"/i);
  if (m) return m[1];
  var s = String(value || "");
  return /^https?:\/\//.test(s) ? s : "";
}

function photoFolder_() {
  var props = PropertiesService.getScriptProperties();
  var cached = props.getProperty(FOLDER_PROP);
  if (cached) {
    try {
      var known = DriveApp.getFolderById(cached);
      if (!known.isTrashed()) return known;
    } catch (e) { /* se crea de nuevo */ }
  }
  var it = DriveApp.getFoldersByName(FOLDER_NAME);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
  props.setProperty(FOLDER_PROP, folder.getId());
  return folder;
}

/** Las fotos heredan el permiso de la carpeta principal. */
function shareFolderOnce_(folder) {
  var props = PropertiesService.getScriptProperties();
  var id = folder.getId();
  if (props.getProperty(FOLDER_PROP + "_shared") === id) return;
  try {
    folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (shareErr) { /* el dueño de la hoja igual abre los archivos */ }
  props.setProperty(FOLDER_PROP + "_shared", id);
}

function dayFolder_(fecha) {
  var name = isoDate_(fecha) || Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
  var cache = CacheService.getScriptCache();
  var key = "day:" + name;
  var known = cache.get(key);
  if (known) {
    try { return DriveApp.getFolderById(known); } catch (e) { /* se busca de nuevo */ }
  }
  var parent = photoFolder_();
  shareFolderOnce_(parent);
  var it = parent.getFoldersByName(name);
  var folder = it.hasNext() ? it.next() : null;
  if (!folder) {
    var lock = LockService.getScriptLock();
    var held = lock.tryLock(10000);
    try {
      known = cache.get(key);
      if (known) return DriveApp.getFolderById(known);
      it = parent.getFoldersByName(name);
      folder = it.hasNext() ? it.next() : parent.createFolder(name);
      cache.put(key, folder.getId(), CACHE_TTL_SEC);
    } finally {
      if (held) lock.releaseLock();
    }
    return folder;
  }
  cache.put(key, folder.getId(), CACHE_TTL_SEC);
  return folder;
}

function folderUrl_() {
  try {
    return photoFolder_().getUrl();
  } catch (e) {
    return "";
  }
}

/* -------------------- Acceso -------------------- */

function accessSheet_() {
  return ensureSheet_(ACCESS_SHEET_NAME, ACCESS_COLS);
}

function findUser_(pack, dni) {
  var last = pack.sh.getLastRow();
  if (last < 2) return null;
  var ids = pack.sh.getRange(2, pack.map.DNI, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (onlyDni_(ids[i][0]) !== dni) continue;
    var row = i + 2;
    var vals = pack.sh.getRange(row, 1, 1, pack.width).getValues()[0];
    var get = function (name) { return vals[pack.map[name] - 1]; };
    var hash = clean_(get("PASSWORD_HASH"));
    return {
      row: row,
      dni: dni,
      nombre: clean_(get("NOMBRE")).toUpperCase(),
      hash: hash,
      mustChange: !hash || flag_(get("MUST_CHANGE"), false),
      activo: flag_(get("ACTIVO"), true),
      creado: clean_(get("CREADO_EN"))
    };
  }
  return null;
}

function accessName_(dni) {
  if (!dni) return "";
  try {
    var user = findUser_(accessSheet_(), dni);
    return user ? user.nombre : "";
  } catch (e) {
    return "";
  }
}

function writeUser_(pack, row, user) {
  var stamp = limaNow_();
  writeRow_(pack, row, {
    DNI: user.dni,
    NOMBRE: text_(user.nombre, 180),
    PASSWORD_HASH: user.hash || "",
    MUST_CHANGE: user.mustChange ? "TRUE" : "FALSE",
    ACTIVO: user.activo === false ? "FALSE" : "TRUE",
    CREADO_EN: user.creado || stamp,
    UPDATED_AT: stamp,
    ULTIMO_INGRESO: user.ingreso || ""
  });
}

function userOut_(user, extra) {
  var out = {
    ok: true,
    dni: user.dni,
    nombre: user.nombre || "",
    mustChange: !!user.mustChange
  };
  for (var k in extra || {}) out[k] = extra[k];
  return out;
}

function fail_(message, code) {
  return { ok: false, error: message, code: code || "ERROR" };
}

function verificarAcceso_(body) {
  var dni = onlyDni_(body.dni);
  var pass = clean_(body.password || body.pin);
  if (dni.length !== 8) return fail_("DNI inválido", "DNI");
  if (!pass) return fail_("Ingrese la contraseña", "PASS");
  if (tooManyFails_(dni)) return fail_("Demasiados intentos. Espere 10 minutos.", "LOCKED");

  var pack = accessSheet_();
  var user = findUser_(pack, dni);
  if (!user) return fail_("Usuario no registrado. Solicite su alta al administrador.", "NO_USER");
  if (!user.activo) return fail_("Usuario desactivado. Contacte al administrador.", "INACTIVE");
  if (!checkUserPass_(user, pass)) return wrongPass_(dni);

  clearFails_(dni);
  setCell_(pack, user.row, "ULTIMO_INGRESO", limaNow_());
  return userOut_(user, { firstLogin: !user.hash });
}

function setPassword_(body) {
  var dni = onlyDni_(body.dni);
  var pass = clean_(body.password || body.pin);
  var current = clean_(body.currentPassword || body.currentPin);
  var nombre = clean_(body.nombre).toUpperCase();
  if (dni.length !== 8) return fail_("DNI inválido", "DNI");
  if (pass.length < 6) return fail_("La contraseña debe tener al menos 6 caracteres", "SHORT");
  if (pass.length > 64) return fail_("La contraseña es demasiado larga", "LONG");
  if (pass === dni) return fail_("Elija una contraseña distinta a su DNI", "SAME_DNI");
  if (!current) return fail_("Ingrese la contraseña actual", "CURRENT");
  if (pass === current) return fail_("La nueva contraseña debe ser distinta a la actual", "SAME");
  if (tooManyFails_(dni)) return fail_("Demasiados intentos. Espere 10 minutos.", "LOCKED");

  var pack = accessSheet_();
  var user = findUser_(pack, dni);
  if (!user) return fail_("Usuario no registrado. Solicite su alta al administrador.", "NO_USER");
  if (!user.activo) return fail_("Usuario desactivado. Contacte al administrador.", "INACTIVE");
  if (!checkUserPass_(user, current)) return wrongPass_(dni, "Contraseña actual incorrecta");

  clearFails_(dni);
  user.nombre = user.nombre || nombre;
  user.hash = makeHash_(pass);
  user.mustChange = false;
  user.ingreso = limaNow_();
  writeUser_(pack, user.row, user);
  return userOut_(user, { updated: true });
}

function checkUserPass_(user, pass) {
  if (!user.hash) return pass === user.dni;
  return verifyHash_(pass, user.hash);
}

function tooManyFails_(dni) {
  return Number(CacheService.getScriptCache().get("fail:" + dni) || 0) >= MAX_FAILS;
}

function wrongPass_(dni, message) {
  var cache = CacheService.getScriptCache();
  var n = Number(cache.get("fail:" + dni) || 0) + 1;
  cache.put("fail:" + dni, String(n), FAIL_WINDOW_SEC);
  return fail_(message || "DNI o contraseña incorrectos", "BAD_PASS");
}

function clearFails_(dni) {
  CacheService.getScriptCache().remove("fail:" + dni);
}

function makeHash_(pass) {
  var salt = Utilities.getUuid().replace(/-/g, "");
  return "v1$" + HASH_ROUNDS + "$" + salt + "$" + derive_(pass, salt, HASH_ROUNDS);
}

function verifyHash_(pass, stored) {
  var parts = String(stored).split("$");
  if (parts.length !== 4 || parts[0] !== "v1") return false;
  var rounds = Number(parts[1]);
  if (!(rounds > 0 && rounds <= 5000)) return false;
  return sameText_(derive_(pass, parts[2], rounds), parts[3]);
}

function derive_(pass, salt, rounds) {
  var key = Utilities.newBlob(salt).getBytes();
  var bytes = Utilities.newBlob(pass).getBytes();
  for (var i = 0; i < rounds; i++) {
    bytes = Utilities.computeHmacSha256Signature(bytes, key);
  }
  var out = "";
  for (var j = 0; j < bytes.length; j++) {
    out += ("0" + (bytes[j] & 0xff).toString(16)).slice(-2);
  }
  return out;
}

function sameText_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* -------------------- Hojas -------------------- */

var _ss = null;

function spreadsheet_() {
  if (_ss) return _ss;
  _ss = SpreadsheetApp.getActiveSpreadsheet();
  if (_ss) return _ss;
  var id = PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID");
  if (id) return (_ss = SpreadsheetApp.openById(id));
  throw new Error("Abra Apps Script desde la hoja de Google");
}

var _sheets = {};

function ensureSheet_(name, cols) {
  if (_sheets[name]) return _sheets[name];
  var ss = spreadsheet_();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    var first = ss.getSheets()[0];
    if (name === SHEET_NAME && first && first.getLastRow() === 0 && /^(Hoja|Sheet)\s*1$/i.test(first.getName())) {
      sh = first.setName(name);
    } else {
      sh = ss.insertSheet(name);
    }
  }
  ensureCols_(sh, cols.length);

  var lastCol = sh.getLastColumn();
  var hdrs = lastCol ? sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0] : [];
  var byKey = {};
  for (var i = 0; i < hdrs.length; i++) {
    var key = clean_(hdrs[i]).toLowerCase();
    if (key) byKey[key] = i + 1;
  }
  var map = {};
  var width = lastCol;
  var changed = false;
  for (var j = 0; j < cols.length; j++) {
    var col = byKey[cols[j].toLowerCase()];
    if (!col) {
      col = ++width;
      ensureCols_(sh, col);
      sh.getRange(1, col).setValue(cols[j]);
      changed = true;
    }
    map[cols[j]] = col;
  }
  if (changed) paintSheetHead_(sh);
  _sheets[name] = { sh: sh, map: map, width: width };
  return _sheets[name];
}

function ensureCols_(sh, n) {
  var max = sh.getMaxColumns();
  if (n > max) sh.insertColumnsAfter(max, n - max);
}

function nextRow_(sh) {
  var at = Math.max(sh.getLastRow() + 1, 2);
  var max = sh.getMaxRows();
  if (at > max) sh.insertRowsAfter(max, 200);
  return at;
}

function writeRow_(pack, at, values) {
  var row = [];
  for (var i = 0; i < pack.width; i++) row.push("");
  for (var name in values) {
    var col = pack.map[name];
    if (col) row[col - 1] = values[name] == null ? "" : String(values[name]);
  }
  var range = pack.sh.getRange(at, 1, 1, pack.width);
  range.setNumberFormat("@");
  range.setValues([row]);
}

function setCell_(pack, at, name, value) {
  pack.sh.getRange(at, pack.map[name]).setNumberFormat("@").setValue(String(value || ""));
}

function paintSheetHead_(sh) {
  var last = Math.max(sh.getLastColumn(), 1);
  var head = sh.getRange(1, 1, 1, last);
  head.setBackground("#1c3348");
  head.setFontColor("#ffffff");
  head.setFontWeight("bold");
  head.setHorizontalAlignment("center");
  head.setVerticalAlignment("middle");
  sh.setFrozenRows(1);
  sh.setRowHeight(1, 32);
}

/* -------------------- Utilidades -------------------- */

function clean_(v) {
  return v == null ? "" : String(v).trim();
}

function text_(v, max) {
  var s = clean_(v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f]/g, " ");
  return s.slice(0, max || 180);
}

function onlyDni_(raw) {
  var s = clean_(raw).replace(/\D/g, "");
  if (s.length >= 6 && s.length < 8) s = ("00000000" + s).slice(-8);
  return s.length === 8 ? s : "";
}

function flag_(v, fallback) {
  var s = clean_(v).toUpperCase();
  if (!s) return fallback;
  if (/^(TRUE|VERDADERO|1|SI|SÍ|ON|ACTIVO)$/.test(s)) return true;
  if (/^(FALSE|FALSO|0|NO|OFF|INACTIVO)$/.test(s)) return false;
  return fallback;
}

function isoDate_(v) {
  var s = clean_(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}

function pad2_(v) {
  return ("0" + v).slice(-2);
}

function limaNow_() {
  return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm:ss");
}

function errText_(err) {
  return String(err && err.message ? err.message : err);
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* -------------------- Setup y prueba -------------------- */

function setupSheets() {
  var reports = reportSheet_();
  var access = accessSheet_();
  paintSheetHead_(reports.sh);
  paintSheetHead_(access.sh);
  access.sh.getRange(2, access.map.DNI, access.sh.getMaxRows() - 1, 1).setNumberFormat("@");
  photoFolder_();
  Logger.log("Hojas listas: " + SHEET_NAME + " y " + ACCESS_SHEET_NAME);
}

function testPing() {
  Logger.log(doGet({ parameter: { action: "ping" } }).getContent());
}
