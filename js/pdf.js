import { clasificacion } from "./config.js";

const PAGE_W = 595.32;
const PAGE_H = 841.92;
const SCALE = 3;
const FORM_BG = "./assets/formato-for-148.png";
const LOGO = "./assets/logo-qberries.png";

const TIPO_BOX = {
  ACTO: [100.5, 286.2, 12.7, 11.5],
  "CONDICIÓN": [167.7, 286.7, 14.9, 13.2],
  INCIDENTE: [256.1, 286.7, 12.8, 11.5],
  ASPECTO: [373.8, 285.6, 14.1, 13.2],
  IMPACTO: [457.2, 285.6, 23.2, 13.2],
};

const CAUSA_BOX = {
  "Orden y Limpieza": [274.0, 337.0, 22.0, 14.4],
  "Herramientas, Materiales y Equipos": [274.0, 354.2, 22.0, 14.4],
  "Ergonomía": [274.0, 371.3, 22.0, 14.4],
  "Productos Peligrosos": [274.0, 388.5, 22.0, 14.7],
  "Segregación de residuos": [274.0, 406.0, 22.0, 15.2],
  Otros: [274.0, 424.0, 22.0, 14.4],
  "Análisis de tareas": [487.4, 337.0, 22.0, 14.4],
  "Equipo de Protección Personal": [487.4, 354.2, 22.0, 14.4],
  "Conducción de vehículos": [487.4, 371.3, 22.0, 14.4],
  Infraestructura: [487.4, 388.5, 22.0, 14.7],
  "Práctica Ambiental Inadecuada": [487.4, 406.0, 22.0, 15.2],
};

const ANEXOS = [
  ["descripcion", "DESCRIPCIÓN DEL EVENTO"],
  ["accion", "ACCIÓN INMEDIATA"],
  ["recomendacion", "RECOMENDACIÓN"],
];

function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth ? img : null);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

const assetCache = new Map();

async function loadAsset(path) {
  if (assetCache.has(path)) return assetCache.get(path);
  let img = null;
  try {
    const hit = typeof caches !== "undefined" ? await caches.match(path, { ignoreSearch: true }) : null;
    const res = hit || (await fetch(path));
    if (res.ok) {
      const url = URL.createObjectURL(await res.blob());
      img = await loadImage(url);
      if (!img) URL.revokeObjectURL(url);
    }
  } catch {
    img = null;
  }
  if (!img) img = await loadImage(path);
  if (img) assetCache.set(path, img);
  return img;
}

function fechaEs(iso) {
  const m = String(iso || "").slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || "");
}

function wrapLines(ctx, text, maxWidth) {
  const words = String(text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines = [];
  let line = "";
  for (let word of words) {
    while (ctx.measureText(word).width > maxWidth && word.length > 1) {
      if (line) {
        lines.push(line);
        line = "";
      }
      let cut = word.length - 1;
      while (cut > 1 && ctx.measureText(word.slice(0, cut)).width > maxWidth) cut -= 1;
      lines.push(word.slice(0, cut));
      word = word.slice(cut);
    }
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawText(ctx, text, x, y, size, { bold = false, align = "left" } = {}) {
  ctx.fillStyle = "#111";
  ctx.font = `${bold ? "700" : "400"} ${size}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(String(text || ""), x, y);
  ctx.textAlign = "left";
}

function drawWrapped(ctx, text, x, y, maxWidth, maxLines, size) {
  const value = String(text || "").trim();
  if (!value) return;
  const room = maxLines * (size + 1.6);
  let fontSize = size;
  let lines;
  let fitLines;
  for (;;) {
    ctx.font = `400 ${fontSize}px Arial, Helvetica, sans-serif`;
    lines = wrapLines(ctx, value, maxWidth);
    fitLines = Math.max(1, Math.floor(room / (fontSize + 1.6)));
    if (lines.length <= fitLines || fontSize <= 5.5) break;
    fontSize -= 0.5;
  }
  const step = fontSize + 1.6;
  const shown = lines.slice(0, fitLines);
  if (lines.length > fitLines) {
    let last = shown[shown.length - 1];
    while (last && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    shown[shown.length - 1] = `${last}…`;
  }
  const top = y - (size - fontSize);
  shown.forEach((line, i) => drawText(ctx, line, x, top + i * step, fontSize));
}

function fitImage(ctx, img, x, y, w, h) {
  if (!img) return;
  const scale = Math.min(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function cropSignature(img) {
  if (!img) return null;
  const src = document.createElement("canvas");
  src.width = img.width;
  src.height = img.height;
  const sctx = src.getContext("2d", { willReadFrequently: true });
  sctx.drawImage(img, 0, 0);
  const pixels = sctx.getImageData(0, 0, src.width, src.height).data;
  let minX = src.width;
  let minY = src.height;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < src.height; y += 1) {
    for (let x = 0; x < src.width; x += 1) {
      const i = (y * src.width + x) * 4;
      if (pixels[i + 3] < 20) continue;
      if (pixels[i] > 242 && pixels[i + 1] > 242 && pixels[i + 2] > 242) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX <= minX || maxY <= minY) return img;
  const pad = 6;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(src.width - 1, maxX + pad);
  maxY = Math.min(src.height - 1, maxY + pad);
  const out = document.createElement("canvas");
  out.width = maxX - minX + 1;
  out.height = maxY - minY + 1;
  out.getContext("2d").drawImage(src, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

function markBox(ctx, box, on) {
  if (!on || !box) return;
  const [x, y, w, h] = box;
  const s = Math.min(w, h) * 0.72;
  const left = x + (w - s) / 2;
  const top = y + (h - s) / 2;
  ctx.strokeStyle = "#111";
  ctx.lineWidth = Math.max(1.3, s * 0.16);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(left + s * 0.08, top + s * 0.54);
  ctx.lineTo(left + s * 0.38, top + s * 0.84);
  ctx.lineTo(left + s * 0.94, top + s * 0.16);
  ctx.stroke();
}

function newPage(scale) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(PAGE_W * scale);
  canvas.height = Math.round(PAGE_H * scale);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

function renderAnexo(anexos) {
  const scale = 2;
  const { canvas, ctx } = newPage(scale);
  ctx.scale(scale, scale);
  const margin = 36;
  const slotH = (PAGE_H - margin * 2) / anexos.length;
  const titleH = 22;
  const maxW = PAGE_W - margin * 2;
  const maxH = slotH - titleH - 14;
  anexos.forEach(({ img, title }, i) => {
    const top = margin + i * slotH;
    drawText(ctx, `ANEXO ${i + 1}: ${title}`, PAGE_W / 2, top + 12, 11, { bold: true, align: "center" });
    const fit = Math.min(maxW / img.width, maxH / img.height);
    const w = img.width * fit;
    const h = img.height * fit;
    ctx.drawImage(img, (PAGE_W - w) / 2, top + titleH, w, h);
  });
  return canvas;
}

async function renderForm(report, scale) {
  const [bg, logo] = await Promise.all([loadAsset(FORM_BG), loadAsset(LOGO)]);
  if (!bg) throw new Error("formato");
  const { canvas, ctx } = newPage(scale);
  ctx.drawImage(bg, 0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);

  ctx.fillStyle = "#000";
  [461.7, 558.3, 635.5].forEach((y) => ctx.fillRect(56.8, y, 481.5, 0.6));
  if (logo) {
    ctx.fillStyle = "#fff";
    ctx.fillRect(58.4, 29.4, 87.8, 65.2);
    fitImage(ctx, logo, 71.3, 33.8, 59.5, 57);
  }

  const firma = cropSignature(await loadImage(report.firma));

  markBox(ctx, [147.7, 108.7, 14.4, 13.2], report.origen === "TERCERO");
  markBox(ctx, [147.7, 130.9, 14.4, 14.4], report.origen === "PROPIO");
  drawWrapped(ctx, report.empresa, 182, 122.5, 348, 2, 9);
  drawText(ctx, fechaEs(report.fecha), 102.5, 183.6, 9, { align: "center" });
  drawWrapped(ctx, report.lugar, 168, 183.6, 362, 1, 9);
  drawWrapped(ctx, report.persona, 64, 221.6, 466, 1, 9);

  const clase = clasificacion(report);
  markBox(ctx, TIPO_BOX[clase.sst], true);
  markBox(ctx, TIPO_BOX[clase.ma], true);
  (report.causas || []).forEach((causa) => markBox(ctx, CAUSA_BOX[causa], true));
  if ((report.causas || []).includes("Otros")) drawWrapped(ctx, String(report.causa_otros || "").slice(0, 50), 305, 435.2, 201, 1, 8);

  drawWrapped(ctx, report.descripcion, 64, 474, 400, 5, 9);
  drawWrapped(ctx, report.accion, 64, 570, 400, 3, 9);
  drawWrapped(ctx, report.recomendacion, 64, 648, 400, 8, 9);

  drawWrapped(ctx, report.reportante, 62, 758.2, 310, 1, 9);
  if (firma) fitImage(ctx, firma, 394, 745.4, 136, 18.2);

  return canvas;
}

async function encodePage(canvas, quality) {
  const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  if (!jpeg || !jpeg.size) throw new Error("canvas");
  const bytes = new Uint8Array(await jpeg.arrayBuffer());
  const page = { bytes, jpeg, width: canvas.width, height: canvas.height };
  canvas.width = 0;
  canvas.height = 0;
  return page;
}

function pagesToPdf(pages) {
  const encoder = new TextEncoder();
  const content = encoder.encode(`q ${PAGE_W.toFixed(2)} 0 0 ${PAGE_H.toFixed(2)} 0 0 cm /Im1 Do Q`);
  const objects = [];
  const add = (body) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = add("");
  const pagesId = add("");
  const kids = pages.map((page) => {
    const imgId = add({
      dict: `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.bytes.length} >>`,
      payload: page.bytes,
    });
    const contentId = add({ dict: `<< /Length ${content.length} >>`, payload: content });
    const pageId = add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contentId} 0 R /Resources << /XObject << /Im1 ${imgId} 0 R >> >> >>`);
    return `${pageId} 0 R`;
  });
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;

  const chunks = [new Uint8Array([...encoder.encode("%PDF-1.4\n%"), 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])];
  const offsets = [0];
  let offset = chunks[0].length;
  objects.forEach((obj, index) => {
    offsets.push(offset);
    let block;
    if (typeof obj === "string") {
      block = encoder.encode(`${index + 1} 0 obj\n${obj}\nendobj\n`);
    } else {
      const head = encoder.encode(`${index + 1} 0 obj\n${obj.dict}\nstream\n`);
      const tail = encoder.encode("\nendstream\nendobj\n");
      block = new Uint8Array(head.length + obj.payload.length + tail.length);
      block.set(head, 0);
      block.set(obj.payload, head.length);
      block.set(tail, head.length + obj.payload.length);
    }
    chunks.push(block);
    offset += block.length;
  });
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  chunks.push(encoder.encode(xref));
  return new Blob(chunks, { type: "application/pdf" });
}

export async function buildReportPdf(report) {
  const data = report || {};
  let first;
  try {
    first = await encodePage(await renderForm(data, SCALE), 0.92);
  } catch (err) {
    if (err?.message === "formato") throw err;
    first = await encodePage(await renderForm(data, 2), 0.9);
  }
  const pages = [first];
  const fotos = data.fotos || {};
  const anexos = [];
  for (const [slot, title] of ANEXOS) {
    const img = await loadImage(fotos[slot]);
    if (img) anexos.push({ img, title });
  }
  if (anexos.length) pages.push(await encodePage(renderAnexo(anexos), 0.88));
  return {
    blob: pagesToPdf(pages),
    previews: pages.map((page) => URL.createObjectURL(page.jpeg)),
  };
}
