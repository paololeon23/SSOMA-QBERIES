function stopStream(stream) {
  if (!stream) return;
  stream.getTracks().forEach((t) => {
    try { t.stop(); } catch { /* ignore */ }
  });
}

async function openCamera() {
  const md = navigator.mediaDevices;
  if (!md?.getUserMedia) throw new Error("sin_camara");
  const attempts = [
    { audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } },
    { audio: false, video: { facingMode: { ideal: "environment" } } },
    { audio: false, video: true },
  ];
  let lastErr;
  for (const conf of attempts) {
    try {
      return await md.getUserMedia(conf);
    } catch (err) {
      lastErr = err;
      const name = err?.name || "";
      if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") throw err;
    }
  }
  throw lastErr || new Error("sin_camara");
}

const PHOTO_MAX_SIDE = 800;
const PHOTO_QUALITY = 0.62;

export function compressDataUrl(dataUrl, maxSide = PHOTO_MAX_SIDE, quality = PHOTO_QUALITY) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => reject(new Error("imagen"));
    img.src = dataUrl;
  });
}

export async function fileToJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    return await compressDataUrl(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export class PhotoCamera {
  constructor() {
    this.stream = null;
    this.videoEl = null;
    this.gen = 0;
  }

  async start(videoEl) {
    await this.stop();
    const gen = this.gen;
    const stream = await openCamera();
    if (gen !== this.gen || !videoEl.isConnected) {
      stopStream(stream);
      return;
    }
    this.stream = stream;
    this.videoEl = videoEl;
    videoEl.srcObject = stream;
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.setAttribute("playsinline", "true");
    videoEl.setAttribute("webkit-playsinline", "true");
    try {
      await videoEl.play();
    } catch {
      await new Promise((r) => requestAnimationFrame(r));
      await videoEl.play();
    }
  }

  capture() {
    const video = this.videoEl;
    if (!video || !video.videoWidth) throw new Error("sin_foto");
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", PHOTO_QUALITY);
  }

  async stop() {
    this.gen += 1;
    stopStream(this.stream);
    this.stream = null;
    if (this.videoEl) {
      try {
        this.videoEl.pause();
        this.videoEl.srcObject = null;
      } catch { /* ignore */ }
    }
    this.videoEl = null;
  }
}
