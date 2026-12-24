import imageCompression from "browser-image-compression";

export interface CropAreaPixels {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProcessedPhotoResult {
  file: File;
  dataUrl: string;
  width: number;
  height: number;
  originalBytes: number;
  compressedBytes: number;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Pure Canvas 2D illumination normalization & shadow removal for photographed
 * paper exercises/homework:
 * 1. Estimates local illumination using an O(N) summed-area table (integral image)
 *    with window radius ~ max(16, min(w, h) / 14).
 * 2. Divides each pixel's RGB channels by local background luminance to remove
 *    uneven desk lamp shadows and gray paper cast.
 * 3. Applies gentle contrast stretch so pencil/ink strokes stay crisp against
 *    a bright white page.
 */
export function enhanceDocumentImageData(imageData: ImageData): ImageData {
  const { width, height, data } = imageData;
  const total = width * height;
  if (total === 0) return imageData;

  const stride = width + 1;
  const integral = new Float64Array((width + 1) * (height + 1));

  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    const rowOff = y * width;
    const intRow = (y + 1) * stride;
    const prevIntRow = y * stride;
    for (let x = 0; x < width; x++) {
      const idx = (rowOff + x) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      rowSum += lum;
      integral[intRow + x + 1] = integral[prevIntRow + x + 1] + rowSum;
    }
  }

  const radius = Math.max(12, Math.min(48, Math.round(Math.min(width, height) / 16)));
  const out = new Uint8ClampedArray(data.length);

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    const r0 = y0 * stride;
    const r1 = (y1 + 1) * stride;
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[r1 + x1 + 1] -
        integral[r0 + x1 + 1] -
        integral[r1 + x0] +
        integral[r0 + x0];
      const localBg = Math.max(40, sum / area);
      const gain = 244 / localBg;

      const idx = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        // Normalize illumination, then apply slight contrast stretch
        let val = data[idx + c] * gain;
        val = (val - 128) * 1.15 + 136;
        out[idx + c] = Math.max(0, Math.min(255, Math.round(val)));
      }
      out[idx + 3] = data[idx + 3];
    }
  }

  return new ImageData(out, width, height);
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Canvas toBlob returned null"));
      },
      mimeType,
      quality,
    );
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Crops, rotates, optionally removes shadows / brightens paper, and compresses
 * a photographed exercise image in a Web Worker (<= 0.4 MB, max edge 1600px).
 */
export async function processCapturedPhoto(options: {
  imageSrc: string;
  cropPixels: CropAreaPixels | null;
  rotation: number;
  enhanceShadowRemoval: boolean;
  filename?: string;
}): Promise<ProcessedPhotoResult> {
  const img = await loadImageElement(options.imageSrc);
  const rad = ((options.rotation % 360) * Math.PI) / 180;
  const sin = Math.abs(Math.sin(rad));
  const cos = Math.abs(Math.cos(rad));
  const rotW = Math.round(img.naturalWidth * cos + img.naturalHeight * sin);
  const rotH = Math.round(img.naturalWidth * sin + img.naturalHeight * cos);

  // Step 1: draw rotated full image
  const rotCanvas = document.createElement("canvas");
  rotCanvas.width = Math.max(1, rotW);
  rotCanvas.height = Math.max(1, rotH);
  const rotCtx = rotCanvas.getContext("2d");
  if (!rotCtx) throw new Error("Canvas 2D context unavailable");

  rotCtx.fillStyle = "#ffffff";
  rotCtx.fillRect(0, 0, rotCanvas.width, rotCanvas.height);
  rotCtx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
  rotCtx.rotate(rad);
  rotCtx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);

  // Step 2: crop & bound max dimension to 1600px before enhancement
  const crop = options.cropPixels ?? {
    x: 0,
    y: 0,
    width: rotCanvas.width,
    height: rotCanvas.height,
  };
  const maxEdge = 1600;
  const scale = Math.min(1, maxEdge / Math.max(crop.width, crop.height, 1));
  const outW = Math.max(1, Math.round(crop.width * scale));
  const outH = Math.max(1, Math.round(crop.height * scale));

  const outCanvas = document.createElement("canvas");
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext("2d");
  if (!outCtx) throw new Error("Canvas 2D context unavailable");

  outCtx.fillStyle = "#ffffff";
  outCtx.fillRect(0, 0, outW, outH);
  outCtx.drawImage(rotCanvas, crop.x, crop.y, crop.width, crop.height, 0, 0, outW, outH);

  // Step 3: optional illumination normalization & shadow removal
  if (options.enhanceShadowRemoval) {
    const imgData = outCtx.getImageData(0, 0, outW, outH);
    const enhanced = enhanceDocumentImageData(imgData);
    outCtx.putImageData(enhanced, 0, 0);
  }

  const rawBlob = await canvasToBlob(outCanvas, "image/jpeg", 0.92);
  const baseName = (options.filename || `capture-${Date.now()}`).replace(/\.[^.]+$/, "");
  const rawFile = new File([rawBlob], `${baseName}.jpg`, { type: "image/jpeg" });

  // Step 4: Web Worker compression via browser-image-compression (<= 0.4 MB)
  let compressedFile: File = rawFile;
  try {
    const compressed = await imageCompression(rawFile, {
      maxSizeMB: 0.4,
      maxWidthOrHeight: 1600,
      useWebWorker: true,
      fileType: "image/webp",
      initialQuality: 0.82,
    });
    const ext = compressed.type === "image/webp" ? "webp" : "jpg";
    compressedFile = new File([compressed], `${baseName}.${ext}`, {
      type: compressed.type || "image/webp",
    });
  } catch {
    // Graceful fallback if Web Worker is restricted in headless/CSP environment
    const fallbackBlob = await canvasToBlob(outCanvas, "image/jpeg", 0.78);
    compressedFile = new File([fallbackBlob], `${baseName}.jpg`, { type: "image/jpeg" });
  }

  const dataUrl = await blobToDataUrl(compressedFile);
  return {
    file: compressedFile,
    dataUrl,
    width: outW,
    height: outH,
    originalBytes: rawBlob.size,
    compressedBytes: compressedFile.size,
  };
}
