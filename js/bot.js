import { speak, unlockVoice, voiceEnabled, setVoiceEnabled } from "./voice.js";

const HELP = {
  welcome: "Bienvenido al reporte de actos y condiciones inseguras de Q Berries. Toque Entrar y escanee su carnet o escriba su DNI.",
  login: "Escriba su DNI y su contraseña para entrar.",
  home: "Puede crear un reporte nuevo, revisar el historial o enviar los pendientes cuando haya señal.",
  form: "Complete el formato QB GH FOR 148. Marque si es propio o tercero, el lugar, la clasificación, la causa y describa el evento. Puede tomar fotos con la cámara y firmar al final.",
  saved: "El reporte quedó guardado en este celular. Si no hay internet, se enviará solo cuando vuelva la señal.",
  offline: "Está sin internet. Puede seguir llenando el formulario. Todo queda guardado en el celular.",
};

function recognitionEngine() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export function canDictate() {
  return !!recognitionEngine();
}

export function botHelp(key) {
  return HELP[key] || HELP.form;
}

export function botSpeak(text, opts = {}) {
  const phrase = String(text || "").trim();
  if (!phrase) return;
  unlockVoice();
  speak(phrase, opts);
}

export function botSpeakHelp(key, opts = { flush: true }) {
  botSpeak(botHelp(key), opts);
}

export function botToggleVoice() {
  const next = !voiceEnabled();
  setVoiceEnabled(next);
  if (next) botSpeak("Voz activada.", { flush: true });
  return next;
}

export function dictateInto(target, { onDone, onError } = {}) {
  const Rec = recognitionEngine();
  if (!Rec || !target) {
    onError?.("sin_dictado");
    return null;
  }
  const rec = new Rec();
  rec.lang = "es-PE";
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  rec.onresult = (event) => {
    const text = String(event.results?.[0]?.[0]?.transcript || "").trim();
    if (!text) return;
    const prev = String(target.value || "").trim();
    target.value = prev ? `${prev} ${text}` : text;
    target.dispatchEvent(new Event("input", { bubbles: true }));
    onDone?.(text);
  };
  rec.onerror = () => onError?.("dictado");
  rec.onend = () => onDone?.("");
  try {
    rec.start();
  } catch {
    onError?.("dictado");
  }
  return rec;
}
