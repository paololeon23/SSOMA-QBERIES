export class SignaturePad {
  constructor(canvas, onChange) {
    this.canvas = canvas;
    this.onChange = onChange;
    this.ctx = canvas.getContext("2d");
    this.drawing = false;
    this.dirty = false;
    this.points = [];
    this._bind();
    this.resize();
  }

  _bind() {
    const start = (e) => {
      e.preventDefault();
      this.drawing = true;
      try { this.canvas.setPointerCapture(e.pointerId); } catch { /* sin captura */ }
      const p = this._pos(e);
      this.ctx.beginPath();
      this.ctx.moveTo(p.x, p.y);
    };
    const move = (e) => {
      if (!this.drawing) return;
      e.preventDefault();
      const p = this._pos(e);
      this.ctx.lineTo(p.x, p.y);
      this.ctx.stroke();
      this.dirty = true;
    };
    const end = (e) => {
      if (!this.drawing) return;
      e.preventDefault();
      this.drawing = false;
      if (this.dirty) this.onChange?.();
    };
    this.canvas.addEventListener("pointerdown", start);
    this.canvas.addEventListener("pointermove", move);
    this.canvas.addEventListener("pointerup", end);
    this.canvas.addEventListener("pointercancel", end);
    this.canvas.addEventListener("lostpointercapture", end);
  }

  _pos(e) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * this.canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * this.canvas.height,
    };
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const prev = this.dirty ? this.toDataUrl() : "";
    this.canvas.width = Math.max(1, Math.round(rect.width * ratio));
    this.canvas.height = Math.max(1, Math.round(rect.height * ratio));
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.lineCap = "round";
    this.ctx.lineJoin = "round";
    this.ctx.strokeStyle = "#1a2430";
    this.ctx.lineWidth = Math.max(2.2, 2.4 * ratio);
    this.ctx.fillStyle = "#ffffff";
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    if (prev) this.fromDataUrl(prev);
  }

  clear() {
    this.loadId = (this.loadId || 0) + 1;
    this.ctx.fillStyle = "#ffffff";
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.dirty = false;
  }

  isEmpty() {
    return !this.dirty;
  }

  toDataUrl() {
    const scale = Math.min(1, 480 / this.canvas.width);
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(this.canvas.width * scale));
    out.height = Math.max(1, Math.round(this.canvas.height * scale));
    const ctx = out.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(this.canvas, 0, 0, out.width, out.height);
    return out.toDataURL("image/jpeg", 0.7);
  }

  fromDataUrl(dataUrl) {
    if (!dataUrl) return;
    const img = new Image();
    const loadId = (this.loadId = (this.loadId || 0) + 1);
    img.onload = () => {
      if (loadId !== this.loadId) return;
      this.ctx.drawImage(img, 0, 0, this.canvas.width, this.canvas.height);
      this.dirty = true;
    };
    img.src = dataUrl;
  }
}
