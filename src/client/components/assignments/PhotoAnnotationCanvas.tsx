import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import imageCompression from "browser-image-compression";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Download,
  Eraser,
  FileText,
  ImageOff,
  Loader2,
  Maximize2,
  PenTool,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Square,
  Star,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { isAbortLikeError } from "@/lib/abort";
import { reportApiError } from "@/lib/errorReporter";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { toast } from "@/components/ui/sonner";
import { buildStorageDownloadUrl, uploadStorageFile } from "@/lib/api";

const LazyInAppPdfViewer = lazy(() => import("@/features/shared/InAppPdfViewer"));

export type PhotoAnnotationTool =
  | "pen"
  | "rect"
  | "ellipse"
  | "check"
  | "cross"
  | "half"
  | "star"
  | "text"
  | "eraser";

export interface PhotoAnnotationPoint {
  x: number;
  y: number;
}

export interface PhotoAnnotationItem {
  id: string;
  type: Exclude<PhotoAnnotationTool, "eraser">;
  color: string;
  width: number;
  points?: PhotoAnnotationPoint[];
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  text?: string;
  scale?: number;
}

export interface PhotoAnnotationPageState {
  items: PhotoAnnotationItem[];
  rotation?: number;
}

export interface PhotoAnnotationDocument {
  version: 1;
  pages: Record<string, PhotoAnnotationPageState>;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif)(?:$|\?)/i;
const PDF_EXT_RE = /\.pdf(?:$|\?)/i;

const COLOR_SWATCHES = [
  { label: "批改红", value: "#dc2626" },
  { label: "荧光橙", value: "#ea580c" },
  { label: "批注蓝", value: "#2563eb" },
  { label: "鼓励绿", value: "#16a34a" },
] as const;

const WIDTH_PRESETS = [
  { label: "细", value: 0.0035 },
  { label: "中", value: 0.006 },
  { label: "粗", value: 0.01 },
] as const;

export function isPdfAttachmentKey(key: string): boolean {
  return PDF_EXT_RE.test(key.trim());
}

export function isImageAttachmentKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (isPdfAttachmentKey(trimmed)) return false;
  if (IMAGE_EXT_RE.test(trimmed)) return true;
  // 无扩展名或对象存储 key 默认按图片尝试展示，加载失败时平滑降级
  return !/\.(docx?|xlsx?|pptx?|zip|rar|7z|mp3|wav|m4a|webm|mp4|txt|csv)$/i.test(trimmed);
}

export function resolveSubmissionAttachmentKeys(
  attachmentKeys?: string[] | null,
  attachmentKey?: string | null,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  if (Array.isArray(attachmentKeys)) {
    for (const raw of attachmentKeys) {
      const k = typeof raw === "string" ? raw.trim() : "";
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(k);
    }
  }
  const single = typeof attachmentKey === "string" ? attachmentKey.trim() : "";
  if (single && !seen.has(single)) {
    out.unshift(single);
  }
  return out;
}

export function createEmptyAnnotationDocument(): PhotoAnnotationDocument {
  return { version: 1, pages: {} };
}

export function parseAnnotationsDocument(raw?: string | null): PhotoAnnotationDocument {
  if (!raw || !raw.trim()) {
    return createEmptyAnnotationDocument();
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return createEmptyAnnotationDocument();
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.pages && typeof obj.pages === "object" && !Array.isArray(obj.pages)) {
      const pages: Record<string, PhotoAnnotationPageState> = {};
      for (const [pageKey, pageVal] of Object.entries(obj.pages as Record<string, unknown>)) {
        if (!pageVal || typeof pageVal !== "object") continue;
        const pv = pageVal as Record<string, unknown>;
        const items = Array.isArray(pv.items)
          ? (pv.items as PhotoAnnotationItem[]).filter((item) => item && typeof item.type === "string")
          : [];
        const rotation = typeof pv.rotation === "number" ? ((pv.rotation % 360) + 360) % 360 : 0;
        pages[pageKey] = { items, rotation };
      }
      return { version: 1, pages };
    }
    if (Array.isArray(obj.items)) {
      return {
        version: 1,
        pages: {
          "0": {
            items: (obj.items as PhotoAnnotationItem[]).filter(
              (item) => item && typeof item.type === "string",
            ),
            rotation: 0,
          },
        },
      };
    }
  } catch {
    // 忽略损坏的旧 JSON，安全降级为空文档
  }
  return createEmptyAnnotationDocument();
}

export function serializeAnnotationsDocument(doc: PhotoAnnotationDocument): string {
  const cleanedPages: Record<string, PhotoAnnotationPageState> = {};
  for (const [key, page] of Object.entries(doc.pages)) {
    if ((page.items && page.items.length > 0) || (page.rotation && page.rotation % 360 !== 0)) {
      cleanedPages[key] = {
        items: page.items ?? [],
        ...(page.rotation ? { rotation: ((page.rotation % 360) + 360) % 360 } : {}),
      };
    }
  }
  return JSON.stringify({ version: 1, pages: cleanedPages });
}

export function countAnnotationsInDocument(doc: PhotoAnnotationDocument): number {
  let total = 0;
  for (const page of Object.values(doc.pages)) {
    total += page.items?.length ?? 0;
  }
  return total;
}

function clamp01(v: number): number {
  if (Number.isNaN(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function nextAnnotationId(): string {
  return `ann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function drawAnnotationItemOnCanvas(
  ctx: CanvasRenderingContext2D,
  item: PhotoAnnotationItem,
  width: number,
  height: number,
): void {
  const baseDim = Math.max(width, height);
  const strokeWidth = Math.max(2, (item.width || 0.006) * baseDim);
  ctx.save();
  ctx.strokeStyle = item.color || "#dc2626";
  ctx.fillStyle = item.color || "#dc2626";
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  switch (item.type) {
    case "pen": {
      const pts = item.points ?? [];
      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc(pts[0].x * width, pts[0].y * height, strokeWidth * 0.6, 0, Math.PI * 2);
        ctx.fill();
      } else if (pts.length > 1) {
        ctx.beginPath();
        ctx.moveTo(pts[0].x * width, pts[0].y * height);
        for (let i = 1; i < pts.length; i += 1) {
          ctx.lineTo(pts[i].x * width, pts[i].y * height);
        }
        ctx.stroke();
      }
      break;
    }
    case "rect": {
      const x = (item.x ?? 0) * width;
      const y = (item.y ?? 0) * height;
      const w = (item.w ?? 0) * width;
      const h = (item.h ?? 0) * height;
      ctx.strokeRect(x, y, w, h);
      break;
    }
    case "ellipse": {
      const x = (item.x ?? 0) * width;
      const y = (item.y ?? 0) * height;
      const w = (item.w ?? 0) * width;
      const h = (item.h ?? 0) * height;
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case "check":
    case "cross":
    case "half":
    case "star": {
      const cx = (item.x ?? 0.5) * width;
      const cy = (item.y ?? 0.5) * height;
      const sz = Math.max(24, baseDim * 0.045 * (item.scale ?? 1));
      ctx.lineWidth = Math.max(3, sz * 0.14);
      if (item.type === "check") {
        ctx.beginPath();
        ctx.moveTo(cx - sz * 0.45, cy);
        ctx.lineTo(cx - sz * 0.1, cy + sz * 0.35);
        ctx.lineTo(cx + sz * 0.5, cy - sz * 0.38);
        ctx.stroke();
      } else if (item.type === "cross") {
        ctx.beginPath();
        ctx.moveTo(cx - sz * 0.36, cy - sz * 0.36);
        ctx.lineTo(cx + sz * 0.36, cy + sz * 0.36);
        ctx.moveTo(cx + sz * 0.36, cy - sz * 0.36);
        ctx.lineTo(cx - sz * 0.36, cy + sz * 0.36);
        ctx.stroke();
      } else if (item.type === "half") {
        ctx.beginPath();
        ctx.moveTo(cx - sz * 0.45, cy + sz * 0.02);
        ctx.lineTo(cx - sz * 0.1, cy + sz * 0.35);
        ctx.lineTo(cx + sz * 0.5, cy - sz * 0.38);
        ctx.moveTo(cx - sz * 0.05, cy - sz * 0.1);
        ctx.lineTo(cx + sz * 0.32, cy + sz * 0.28);
        ctx.stroke();
      } else {
        ctx.beginPath();
        for (let i = 0; i < 10; i += 1) {
          const r = i % 2 === 0 ? sz * 0.45 : sz * 0.2;
          const angle = (Math.PI / 5) * i - Math.PI / 2;
          const px = cx + r * Math.cos(angle);
          const py = cy + r * Math.sin(angle);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case "text": {
      const label = (item.text ?? "").trim();
      if (!label) break;
      const x = (item.x ?? 0.5) * width;
      const y = (item.y ?? 0.5) * height;
      const fontSize = Math.max(18, Math.round(baseDim * 0.028 * (item.scale ?? 1)));
      ctx.font = `700 ${fontSize}px "PingFang SC", "Microsoft YaHei", sans-serif`;
      const metrics = ctx.measureText(label);
      const padX = fontSize * 0.35;
      const padY = fontSize * 0.22;
      const boxW = metrics.width + padX * 2;
      const boxH = fontSize + padY * 2;
      ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
      ctx.fillRect(x - padX, y - fontSize, boxW, boxH);
      ctx.strokeStyle = item.color || "#dc2626";
      ctx.lineWidth = Math.max(1.5, strokeWidth * 0.45);
      ctx.strokeRect(x - padX, y - fontSize, boxW, boxH);
      ctx.fillStyle = item.color || "#dc2626";
      ctx.fillText(label, x, y - padY * 0.4);
      break;
    }
  }
  ctx.restore();
}

export async function renderAnnotatedImageToBlob(
  imageUrl: string,
  items: PhotoAnnotationItem[],
  rotation: number,
): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(imageUrl, { credentials: "include" });
  } catch (err) {
    if (!isAbortLikeError(err)) {
      reportApiError({
        path: imageUrl,
        method: "GET",
        code: "PHOTO_ANNOTATION_IMAGE_NETWORK_ERROR",
        message: err instanceof Error ? err.message : "加载原始答卷图片失败",
        error: err,
      });
    }
    throw err;
  }
  if (!res.ok) {
    if (res.status >= 500) {
      reportApiError({
        path: imageUrl,
        method: "GET",
        status: res.status,
        code: "PHOTO_ANNOTATION_IMAGE_HTTP_ERROR",
        message: `加载原始答卷图片失败 (HTTP ${res.status})`,
        requestId: res.headers.get("x-request-id") ?? undefined,
      });
    }
    throw new Error("加载原始答卷图片失败，无法合成红笔批注图");
  }
  const sourceBlob = await res.blob();
  const objectUrl = URL.createObjectURL(sourceBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("解析答卷图片失败"));
      el.src = objectUrl;
    });

    const maxEdge = 2048;
    const rawW = img.naturalWidth || img.width || 1200;
    const rawH = img.naturalHeight || img.height || 1600;
    const scale = Math.min(1, maxEdge / Math.max(rawW, rawH));
    const drawW = Math.max(1, Math.round(rawW * scale));
    const drawH = Math.max(1, Math.round(rawH * scale));
    const normalizedRot = ((rotation % 360) + 360) % 360;
    const swapped = normalizedRot === 90 || normalizedRot === 270;

    const canvas = document.createElement("canvas");
    canvas.width = swapped ? drawH : drawW;
    canvas.height = swapped ? drawW : drawH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("浏览器不支持 Canvas 合成");
    }

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((normalizedRot * Math.PI) / 180);
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    for (const item of items) {
      drawAnnotationItemOnCanvas(ctx, item, canvas.width, canvas.height);
    }

    const rawPng = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("生成红笔批改图片失败"))),
        "image/jpeg",
        0.9,
      );
    });

    try {
      const compressed = await imageCompression(
        new File([rawPng], "annotated-homework.jpg", { type: "image/jpeg" }),
        {
          maxSizeMB: 1.8,
          maxWidthOrHeight: 2048,
          useWebWorker: false,
          fileType: "image/jpeg",
        },
      );
      return compressed;
    } catch {
      return rawPng;
    }
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function renderSvgAnnotationItem(
  item: PhotoAnnotationItem,
  isEraser: boolean,
  onErase: (id: string) => void,
) {
  const strokeWidth = Math.max(0.25, (item.width || 0.006) * 100);
  const interactiveProps = isEraser
    ? {
        className: "cursor-pointer hover:opacity-50",
        onPointerDown: (e: ReactPointerEvent<SVGElement>) => {
          e.stopPropagation();
          onErase(item.id);
        },
      }
    : {};

  switch (item.type) {
    case "pen": {
      const pts = item.points ?? [];
      if (pts.length === 0) return null;
      if (pts.length === 1) {
        return (
          <circle
            key={item.id}
            cx={pts[0].x * 100}
            cy={pts[0].y * 100}
            r={strokeWidth * 0.65}
            fill={item.color}
            {...interactiveProps}
          />
        );
      }
      const d = pts
        .map((p, idx) => `${idx === 0 ? "M" : "L"} ${(p.x * 100).toFixed(2)} ${(p.y * 100).toFixed(2)}`)
        .join(" ");
      return (
        <path
          key={item.id}
          d={d}
          fill="none"
          stroke={item.color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          {...interactiveProps}
        />
      );
    }
    case "rect": {
      const x = (item.x ?? 0) * 100;
      const y = (item.y ?? 0) * 100;
      const w = (item.w ?? 0) * 100;
      const h = (item.h ?? 0) * 100;
      return (
        <rect
          key={item.id}
          x={w >= 0 ? x : x + w}
          y={h >= 0 ? y : y + h}
          width={Math.abs(w)}
          height={Math.abs(h)}
          fill="none"
          stroke={item.color}
          strokeWidth={strokeWidth}
          rx={0.4}
          {...interactiveProps}
        />
      );
    }
    case "ellipse": {
      const x = (item.x ?? 0) * 100;
      const y = (item.y ?? 0) * 100;
      const w = (item.w ?? 0) * 100;
      const h = (item.h ?? 0) * 100;
      return (
        <ellipse
          key={item.id}
          cx={x + w / 2}
          cy={y + h / 2}
          rx={Math.abs(w / 2)}
          ry={Math.abs(h / 2)}
          fill="none"
          stroke={item.color}
          strokeWidth={strokeWidth}
          {...interactiveProps}
        />
      );
    }
    case "check": {
      const cx = (item.x ?? 0.5) * 100;
      const cy = (item.y ?? 0.5) * 100;
      const s = 3.2 * (item.scale ?? 1);
      return (
        <path
          key={item.id}
          d={`M ${cx - s} ${cy} L ${cx - s * 0.2} ${cy + s * 0.8} L ${cx + s * 1.15} ${cy - s * 0.85}`}
          fill="none"
          stroke={item.color}
          strokeWidth={Math.max(0.65, strokeWidth * 1.25)}
          strokeLinecap="round"
          strokeLinejoin="round"
          {...interactiveProps}
        />
      );
    }
    case "cross": {
      const cx = (item.x ?? 0.5) * 100;
      const cy = (item.y ?? 0.5) * 100;
      const s = 2.4 * (item.scale ?? 1);
      return (
        <path
          key={item.id}
          d={`M ${cx - s} ${cy - s} L ${cx + s} ${cy + s} M ${cx + s} ${cy - s} L ${cx - s} ${cy + s}`}
          fill="none"
          stroke={item.color}
          strokeWidth={Math.max(0.65, strokeWidth * 1.25)}
          strokeLinecap="round"
          {...interactiveProps}
        />
      );
    }
    case "half": {
      const cx = (item.x ?? 0.5) * 100;
      const cy = (item.y ?? 0.5) * 100;
      const s = 3.0 * (item.scale ?? 1);
      return (
        <path
          key={item.id}
          d={`M ${cx - s} ${cy} L ${cx - s * 0.2} ${cy + s * 0.8} L ${cx + s * 1.15} ${cy - s * 0.85} M ${cx - s * 0.1} ${cy - s * 0.2} L ${cx + s * 0.7} ${cy + s * 0.65}`}
          fill="none"
          stroke={item.color}
          strokeWidth={Math.max(0.6, strokeWidth * 1.2)}
          strokeLinecap="round"
          strokeLinejoin="round"
          {...interactiveProps}
        />
      );
    }
    case "star": {
      const cx = (item.x ?? 0.5) * 100;
      const cy = (item.y ?? 0.5) * 100;
      const rOuter = 2.8 * (item.scale ?? 1);
      const rInner = rOuter * 0.45;
      const pts: string[] = [];
      for (let i = 0; i < 10; i += 1) {
        const r = i % 2 === 0 ? rOuter : rInner;
        const a = (Math.PI / 5) * i - Math.PI / 2;
        pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
      }
      return (
        <polygon key={item.id} points={pts.join(" ")} fill={item.color} {...interactiveProps} />
      );
    }
    case "text": {
      const x = (item.x ?? 0.5) * 100;
      const y = (item.y ?? 0.5) * 100;
      const text = (item.text ?? "").trim();
      if (!text) return null;
      return (
        <g key={item.id} {...interactiveProps}>
          <text
            x={x}
            y={y}
            fill={item.color}
            fontSize={3.1 * (item.scale ?? 1)}
            fontWeight="700"
            paintOrder="stroke"
            stroke="#ffffff"
            strokeWidth={0.7}
            strokeLinejoin="round"
          >
            {text}
          </text>
        </g>
      );
    }
  }
}

export interface PhotoAnnotationSavePayload {
  annotatedAttachmentKey: string | null;
  annotationsJson: string;
}

export interface PhotoAnnotationCanvasProps {
  submissionId: string;
  scopeId: string;
  attachmentKeys: string[];
  annotatedAttachmentKey?: string | null;
  annotationsJson?: string | null;
  disabled?: boolean;
  onSaveAnnotation: (payload: PhotoAnnotationSavePayload) => Promise<void>;
}

export function PhotoAnnotationCanvas({
  submissionId,
  scopeId,
  attachmentKeys,
  annotatedAttachmentKey,
  annotationsJson,
  disabled = false,
  onSaveAnnotation,
}: PhotoAnnotationCanvasProps) {
  const [pageIndex, setPageIndex] = useState(0);
  const [doc, setDoc] = useState<PhotoAnnotationDocument>(() =>
    parseAnnotationsDocument(annotationsJson),
  );
  const [undoStack, setUndoStack] = useState<PhotoAnnotationDocument[]>([]);
  const [redoStack, setRedoStack] = useState<PhotoAnnotationDocument[]>([]);
  const [tool, setTool] = useState<PhotoAnnotationTool>("pen");
  const [color, setColor] = useState<string>("#dc2626");
  const [strokeWidth, setStrokeWidth] = useState<number>(0.006);
  const [annotateMode, setAnnotateMode] = useState<boolean>(true);
  const [showSavedComposite, setShowSavedComposite] = useState<boolean>(false);
  const [zoom, setZoom] = useState<number>(1);
  const [fullscreenOpen, setFullscreenOpen] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [failedKeys, setFailedKeys] = useState<Record<string, boolean>>({});
  const [draftItem, setDraftItem] = useState<PhotoAnnotationItem | null>(null);
  const [pendingTextPos, setPendingTextPos] = useState<PhotoAnnotationPoint | null>(null);
  const [pendingTextValue, setPendingTextValue] = useState<string>("");

  const overlayRef = useRef<SVGSVGElement | null>(null);
  const drawingRef = useRef<boolean>(false);

  // 切换答卷时重置画布与历史栈
  useEffect(() => {
    setPageIndex(0);
    setDoc(parseAnnotationsDocument(annotationsJson));
    setUndoStack([]);
    setRedoStack([]);
    setDraftItem(null);
    setPendingTextPos(null);
    setPendingTextValue("");
    setZoom(1);
    setShowSavedComposite(false);
    setFailedKeys({});
  }, [submissionId, annotationsJson]);

  const safePageIndex = Math.min(pageIndex, Math.max(0, attachmentKeys.length - 1));
  const currentKey = attachmentKeys[safePageIndex] ?? "";
  const isPdf = currentKey ? isPdfAttachmentKey(currentKey) : false;
  const pageKey = String(safePageIndex);
  const currentPageState = doc.pages[pageKey] ?? { items: [], rotation: 0 };
  const currentItems = currentPageState.items;
  const currentRotation = currentPageState.rotation ?? 0;

  const totalAnnotations = useMemo(() => countAnnotationsInDocument(doc), [doc]);

  const commitDocChange = useCallback(
    (updater: (prev: PhotoAnnotationDocument) => PhotoAnnotationDocument) => {
      setDoc((prev) => {
        const next = updater(prev);
        setUndoStack((stack) => [...stack.slice(-29), prev]);
        setRedoStack([]);
        return next;
      });
    },
    [],
  );

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setRedoStack((r) => [...r, doc]);
    setUndoStack((u) => u.slice(0, -1));
    setDoc(previous);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u, doc]);
    setRedoStack((r) => r.slice(0, -1));
    setDoc(next);
  };

  const handleClearCurrentPage = () => {
    if (currentItems.length === 0) return;
    commitDocChange((prev) => ({
      ...prev,
      pages: {
        ...prev.pages,
        [pageKey]: { ...currentPageState, items: [] },
      },
    }));
  };

  const handleRotatePage = () => {
    commitDocChange((prev) => {
      const existing = prev.pages[pageKey] ?? { items: [], rotation: 0 };
      return {
        ...prev,
        pages: {
          ...prev.pages,
          [pageKey]: {
            ...existing,
            rotation: ((existing.rotation ?? 0) + 90) % 360,
          },
        },
      };
    });
  };

  const handleEraseItem = (itemId: string) => {
    commitDocChange((prev) => {
      const existing = prev.pages[pageKey] ?? { items: [], rotation: 0 };
      return {
        ...prev,
        pages: {
          ...prev.pages,
          [pageKey]: {
            ...existing,
            items: existing.items.filter((i) => i.id !== itemId),
          },
        },
      };
    });
  };

  const getNormalizedPoint = (e: ReactPointerEvent<SVGSVGElement>): PhotoAnnotationPoint => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0.5, y: 0.5 };
    return {
      x: clamp01((e.clientX - rect.left) / rect.width),
      y: clamp01((e.clientY - rect.top) / rect.height),
    };
  };

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!annotateMode || disabled || isPdf || showSavedComposite) return;
    if (tool === "eraser") return;
    const pt = getNormalizedPoint(e);

    if (tool === "text") {
      setPendingTextPos(pt);
      setPendingTextValue("");
      return;
    }

    if (tool === "check" || tool === "cross" || tool === "half" || tool === "star") {
      const stampItem: PhotoAnnotationItem = {
        id: nextAnnotationId(),
        type: tool,
        color,
        width: strokeWidth,
        x: pt.x,
        y: pt.y,
        scale: 1,
      };
      commitDocChange((prev) => {
        const existing = prev.pages[pageKey] ?? { items: [], rotation: 0 };
        return {
          ...prev,
          pages: {
            ...prev.pages,
            [pageKey]: { ...existing, items: [...existing.items, stampItem] },
          },
        };
      });
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    if (tool === "pen") {
      setDraftItem({
        id: nextAnnotationId(),
        type: "pen",
        color,
        width: strokeWidth,
        points: [pt],
      });
    } else if (tool === "rect" || tool === "ellipse") {
      setDraftItem({
        id: nextAnnotationId(),
        type: tool,
        color,
        width: strokeWidth,
        x: pt.x,
        y: pt.y,
        w: 0,
        h: 0,
      });
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!drawingRef.current || !draftItem) return;
    const pt = getNormalizedPoint(e);
    if (draftItem.type === "pen") {
      setDraftItem((prev) => {
        if (!prev || prev.type !== "pen") return prev;
        const pts = prev.points ?? [];
        const last = pts[pts.length - 1];
        if (last && Math.hypot(last.x - pt.x, last.y - pt.y) < 0.002) {
          return prev;
        }
        return { ...prev, points: [...pts, pt] };
      });
    } else if (draftItem.type === "rect" || draftItem.type === "ellipse") {
      setDraftItem((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          w: pt.x - (prev.x ?? 0),
          h: pt.y - (prev.y ?? 0),
        };
      });
    }
  };

  const finishDrawing = () => {
    if (!drawingRef.current || !draftItem) return;
    drawingRef.current = false;
    const finalized = draftItem;
    setDraftItem(null);
    commitDocChange((prev) => {
      const existing = prev.pages[pageKey] ?? { items: [], rotation: 0 };
      return {
        ...prev,
        pages: {
          ...prev.pages,
          [pageKey]: { ...existing, items: [...existing.items, finalized] },
        },
      };
    });
  };

  const handleConfirmPendingText = () => {
    if (!pendingTextPos) return;
    const trimmed = pendingTextValue.trim();
    if (!trimmed) {
      setPendingTextPos(null);
      return;
    }
    const textItem: PhotoAnnotationItem = {
      id: nextAnnotationId(),
      type: "text",
      color,
      width: strokeWidth,
      x: pendingTextPos.x,
      y: pendingTextPos.y,
      text: trimmed.slice(0, 80),
      scale: 1,
    };
    commitDocChange((prev) => {
      const existing = prev.pages[pageKey] ?? { items: [], rotation: 0 };
      return {
        ...prev,
        pages: {
          ...prev.pages,
          [pageKey]: { ...existing, items: [...existing.items, textItem] },
        },
      };
    });
    setPendingTextPos(null);
    setPendingTextValue("");
  };

  const handleSave = async () => {
    if (disabled || !currentKey || isPdf) return;
    setSaving(true);
    try {
      const serialized = serializeAnnotationsDocument(doc);
      if (totalAnnotations === 0) {
        await onSaveAnnotation({
          annotatedAttachmentKey: null,
          annotationsJson: serialized,
        });
        toast.success("已清空并保存红笔批注");
        return;
      }

      const imageUrl = buildStorageDownloadUrl(currentKey, "inline");
      const blob = await renderAnnotatedImageToBlob(imageUrl, currentItems, currentRotation);
      const file = new File([blob], `annotated-${submissionId}-p${safePageIndex + 1}.jpg`, {
        type: blob.type || "image/jpeg",
      });
      const uploaded = await uploadStorageFile({
        file,
        category: "homework",
        scopeId: scopeId || "teacher",
      });
      await onSaveAnnotation({
        annotatedAttachmentKey: uploaded.object.key,
        annotationsJson: serialized,
      });
      toast.success("红笔批注图与矢量标注已保存");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存红笔批注失败，请重试");
    } finally {
      setSaving(false);
    }
  };

  if (attachmentKeys.length === 0) {
    return null;
  }

  const activeImageUrl =
    showSavedComposite && annotatedAttachmentKey
      ? buildStorageDownloadUrl(annotatedAttachmentKey, "inline")
      : buildStorageDownloadUrl(currentKey, "inline");
  const activeDownloadUrl =
    showSavedComposite && annotatedAttachmentKey
      ? buildStorageDownloadUrl(annotatedAttachmentKey, "attachment")
      : buildStorageDownloadUrl(currentKey, "attachment");

  const renderCanvasStage = (inFullscreen: boolean) => (
    <div
      className={`relative flex items-center justify-center overflow-auto rounded-sm border border-line-soft bg-paper-soft p-3 ${
        inFullscreen ? "max-h-[74vh] min-h-[420px]" : "max-h-[560px] min-h-[300px]"
      }`}
    >
      {isPdf ? (
        <div className="w-full" data-testid="photo-annotation-inline-pdf">
          <ErrorBoundary
            variant="section"
            scope="photo-annotation-pdf"
            resetKeys={[currentKey, safePageIndex, inFullscreen]}
          >
            <Suspense
              fallback={
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-ink-muted">
                  <Loader2 className="size-5 animate-spin text-ink-you motion-reduce:animate-none" />
                  <span>正在站内加载第 {safePageIndex + 1} 页 PDF 答卷...</span>
                </div>
              }
            >
              <LazyInAppPdfViewer
                url={buildStorageDownloadUrl(currentKey, "inline")}
                downloadUrl={buildStorageDownloadUrl(currentKey, "attachment")}
                filename={`submission-page-${safePageIndex + 1}.pdf`}
                compact={!inFullscreen}
              />
            </Suspense>
          </ErrorBoundary>
        </div>
      ) : failedKeys[activeImageUrl] ? (
        <div className="flex flex-col items-center justify-center gap-2 py-10 text-xs text-ink-muted">
          <ImageOff className="size-8" />
          <span>答卷图片加载失败，可站内重试或下载原件核对</span>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                setFailedKeys((prev) => {
                  const next = { ...prev };
                  delete next[activeImageUrl];
                  return next;
                })
              }
            >
              <RotateCcw className="size-3.5" />
              <span>重试加载</span>
            </Button>
            <Button type="button" size="sm" variant="outline" asChild>
              <a href={activeDownloadUrl} download>
                <Download className="size-3.5" />
                <span>下载原文件</span>
              </a>
            </Button>
          </div>
        </div>
      ) : (
        <div
          className="relative inline-block origin-center transition-transform duration-150 select-none"
          style={{
            transform: `scale(${zoom})`,
          }}
        >
          <img
            src={activeImageUrl}
            alt={`学生答卷第 ${safePageIndex + 1} 页`}
            draggable={false}
            onError={() => setFailedKeys((prev) => ({ ...prev, [activeImageUrl]: true }))}
            className={`block max-w-full rounded-sm object-contain ${
              inFullscreen ? "max-h-[68vh]" : "max-h-[520px]"
            }`}
            style={{
              transform: showSavedComposite ? undefined : `rotate(${currentRotation}deg)`,
            }}
          />

          {!showSavedComposite ? (
            <svg
              ref={overlayRef}
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              data-testid="photo-annotation-svg-overlay"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishDrawing}
              onPointerCancel={finishDrawing}
              className={`absolute inset-0 size-full touch-none ${
                annotateMode && !disabled
                  ? tool === "eraser"
                    ? "cursor-pointer"
                    : "cursor-crosshair"
                  : "pointer-events-none"
              }`}
            >
              {currentItems.map((item) =>
                renderSvgAnnotationItem(item, tool === "eraser", handleEraseItem),
              )}
              {draftItem ? renderSvgAnnotationItem(draftItem, false, handleEraseItem) : null}
            </svg>
          ) : null}

          {pendingTextPos && !showSavedComposite ? (
            <div
              className="absolute z-20 flex items-center gap-1 rounded-md border border-red/40 bg-paper p-1.5 shadow-md"
              style={{
                left: `${Math.min(72, pendingTextPos.x * 100)}%`,
                top: `${Math.min(82, pendingTextPos.y * 100)}%`,
              }}
            >
              <Input
                autoFocus
                value={pendingTextValue}
                onChange={(e) => setPendingTextValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleConfirmPendingText();
                  } else if (e.key === "Escape") {
                    setPendingTextPos(null);
                  }
                }}
                placeholder="输入红笔文字批注..."
                className="h-7 w-40 text-xs"
                data-testid="photo-annotation-text-input"
              />
              <Button
                type="button"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={handleConfirmPendingText}
              >
                确定
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-1.5"
                onClick={() => setPendingTextPos(null)}
              >
                <X className="size-3.5" />
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );

  const renderToolbar = () => (
    <div className="space-y-2 rounded-sm border border-line-soft bg-paper-soft/70 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary" className="tabular-nums text-xs">
            答卷原图 {safePageIndex + 1} / {attachmentKeys.length} 页
          </Badge>
          {totalAnnotations > 0 ? (
            <Badge variant="outline" className="border-red/40 text-xs text-red">
              已标 {totalAnnotations} 处红笔
            </Badge>
          ) : null}
          {annotatedAttachmentKey ? (
            <Button
              type="button"
              size="sm"
              variant={showSavedComposite ? "default" : "outline"}
              className="h-7 text-xs"
              data-testid="photo-annotation-toggle-composite-btn"
              onClick={() => setShowSavedComposite((v) => !v)}
            >
              {showSavedComposite ? "返回红笔编辑" : "查看已保存红笔图"}
            </Button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {attachmentKeys.length > 1 ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2"
                disabled={safePageIndex <= 0}
                onClick={() => setPageIndex((i) => Math.max(0, i - 1))}
                aria-label="上一页"
              >
                <ChevronLeft className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2"
                disabled={safePageIndex >= attachmentKeys.length - 1}
                onClick={() => setPageIndex((i) => Math.min(attachmentKeys.length - 1, i + 1))}
                aria-label="下一页"
              >
                <ChevronRight className="size-3.5" />
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            onClick={handleRotatePage}
            disabled={isPdf || showSavedComposite}
            title="顺时针旋转 90°"
          >
            <RotateCw className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            onClick={() => setZoom((z) => (z >= 1.8 ? 1 : Number((z + 0.35).toFixed(2))))}
            disabled={isPdf}
            title="缩放"
          >
            {zoom > 1.1 ? <ZoomOut className="size-3.5" /> : <ZoomIn className="size-3.5" />}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            onClick={() => setFullscreenOpen(true)}
            title={isPdf ? "全屏站内阅读 PDF" : "全屏批注"}
            data-testid="photo-annotation-fullscreen-btn"
          >
            <Maximize2 className="size-3.5" />
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" asChild>
            <a href={activeDownloadUrl} download title="下载原文件">
              <Download className="size-3.5" />
            </a>
          </Button>
        </div>
      </div>

      {!isPdf && !showSavedComposite ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: "pen", label: "红笔", icon: PenTool },
                { id: "rect", label: "框选", icon: Square },
                { id: "ellipse", label: "圈出", icon: Circle },
                { id: "check", label: "对勾", icon: Check },
                { id: "cross", label: "叉号", icon: X },
                { id: "half", label: "半对", icon: Check },
                { id: "star", label: "星标", icon: Star },
                { id: "text", label: "文字", icon: Type },
                { id: "eraser", label: "橡皮", icon: Eraser },
              ] as const
            ).map((entry) => {
              const Icon = entry.icon;
              const active = annotateMode && tool === entry.id;
              return (
                <Button
                  key={entry.id}
                  type="button"
                  size="sm"
                  variant={active ? "default" : "outline"}
                  className="h-7 gap-1 px-2 text-xs"
                  data-testid={`photo-tool-${entry.id}`}
                  onClick={() => {
                    setAnnotateMode(true);
                    setTool(entry.id);
                  }}
                >
                  <Icon className="size-3" />
                  <span>{entry.label}</span>
                </Button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center gap-1" role="group" aria-label="画笔颜色">
              {COLOR_SWATCHES.map((swatch) => (
                <button
                  key={swatch.value}
                  type="button"
                  aria-label={`选择画笔颜色：${swatch.label}`}
                  aria-pressed={color === swatch.value}
                  title={swatch.label}
                  onClick={() => setColor(swatch.value)}
                  className={`size-5 rounded-full border-2 transition-[transform,border-color] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                    color === swatch.value ? "scale-110 border-ink" : "border-transparent"
                  }`}
                  style={{ backgroundColor: swatch.value }}
                />
              ))}
            </div>
            <div className="flex items-center gap-0.5 rounded-sm border border-line-soft bg-paper px-1 py-0.5" role="group" aria-label="画笔粗细">
              {WIDTH_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  aria-label={`选择画笔粗细：${preset.label}`}
                  aria-pressed={strokeWidth === preset.value}
                  onClick={() => setStrokeWidth(preset.value)}
                  className={`rounded-sm px-1.5 py-0.5 text-xs transition-[background-color,color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                    strokeWidth === preset.value
                      ? "bg-ink text-paper"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-1.5"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              title="撤销"
            >
              <Undo2 className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-1.5"
              disabled={redoStack.length === 0}
              onClick={handleRedo}
              title="重做"
            >
              <Redo2 className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-1.5 text-red hover:text-red"
              disabled={currentItems.length === 0}
              onClick={handleClearCurrentPage}
              title="清空当前页红笔"
            >
              <Trash2 className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={saving || disabled}
              data-testid="photo-annotation-save-btn"
              onClick={() => void handleSave()}
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
              <span>{saving ? "合成保存中..." : "保存红笔批注"}</span>
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="space-y-2.5" data-testid="teacher-photo-annotation-workbench">
      {renderToolbar()}
      {renderCanvasStage(false)}

      {attachmentKeys.length > 1 ? (
        <ScrollCueContainer
          direction="horizontal"
          viewportClassName="flex items-center gap-2 pb-1"
          role="group"
          aria-label="答卷页面缩略图"
        >
          {attachmentKeys.map((key, idx) => {
            const active = idx === safePageIndex;
            const thumbPdf = isPdfAttachmentKey(key);
            const pageCount = doc.pages[String(idx)]?.items.length ?? 0;
            return (
              <button
                key={`${key}-${idx}`}
                type="button"
                aria-label={`切换到第 ${idx + 1} 页${pageCount > 0 ? `（含 ${pageCount} 处红笔批注）` : ""}`}
                aria-pressed={active}
                onClick={() => {
                  setPageIndex(idx);
                  setShowSavedComposite(false);
                }}
                data-testid={`photo-page-thumb-${idx}`}
                className={`relative flex h-14 w-12 shrink-0 flex-col items-center justify-center overflow-hidden rounded-sm border transition-[opacity,border-color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                  active
                    ? "border-red ring-2 ring-red/30"
                    : "border-line-soft opacity-80 hover:opacity-100"
                }`}
              >
                {thumbPdf ? (
                  <FileText className="size-5 text-ink-soft" />
                ) : (
                  <img
                    src={buildStorageDownloadUrl(key, "inline")}
                    alt={`第 ${idx + 1} 页缩略图`}
                    loading="lazy"
                    className="size-full object-cover"
                  />
                )}
                <span className="absolute right-0 bottom-0 left-0 bg-ink/85 text-center text-xs font-bold tabular-nums text-paper">
                  P{idx + 1}
                  {pageCount > 0 ? `·${pageCount}` : ""}
                </span>
              </button>
            );
          })}
        </ScrollCueContainer>
      ) : null}

      <Dialog open={fullscreenOpen} onOpenChange={setFullscreenOpen}>
        <DialogContent className="flex max-h-[94vh] flex-col sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle className="font-hand text-lg text-ink">
              全屏红笔圈画批改 · 第 {safePageIndex + 1} / {attachmentKeys.length} 页
            </DialogTitle>
            <DialogDescription>
              支持触屏/手写笔/鼠标自由红笔、框选、对错印章与文字批注，保存后自动生成红笔批改图供成绩发布后学生对照。
            </DialogDescription>
          </DialogHeader>
          {renderToolbar()}
          {renderCanvasStage(true)}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export interface StudentAnnotatedPhotoComparisonProps {
  annotatedAttachmentKey?: string | null;
  originalAttachmentKeys: string[];
  gradePendingRelease?: boolean;
}

export function StudentAnnotatedPhotoComparison({
  annotatedAttachmentKey,
  originalAttachmentKeys,
  gradePendingRelease = false,
}: StudentAnnotatedPhotoComparisonProps) {
  const [viewMode, setViewMode] = useState<"annotated" | "original" | "split">("annotated");
  const [pageIdx, setPageIdx] = useState(0);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [lightboxTitle, setLightboxTitle] = useState<string>("");

  const hasAnnotated = Boolean(annotatedAttachmentKey && !gradePendingRelease);
  const safeOriginalKeys = originalAttachmentKeys.filter((k) => Boolean(k.trim()));

  if (!hasAnnotated && safeOriginalKeys.length === 0) {
    return null;
  }

  const annotatedUrl = hasAnnotated
    ? buildStorageDownloadUrl(annotatedAttachmentKey as string, "inline")
    : null;
  const annotatedDownloadUrl = hasAnnotated
    ? buildStorageDownloadUrl(annotatedAttachmentKey as string, "attachment")
    : null;
  const safeIdx = Math.min(pageIdx, Math.max(0, safeOriginalKeys.length - 1));
  const currentOriginalKey = safeOriginalKeys[safeIdx] ?? "";
  const currentOriginalUrl = currentOriginalKey
    ? buildStorageDownloadUrl(currentOriginalKey, "inline")
    : null;

  return (
    <>
      <Paper
        stock="paper"
        edge="cut"
        tilt={false}
        seed="student-annotated-comparison"
        data-testid="student-annotated-photo-comparison"
        className="space-y-3 border-red/25 bg-paper p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-hand text-base font-bold text-ink">
              {hasAnnotated ? "老师红笔圈画批改图" : "我的多页答卷原图"}
            </span>
            {hasAnnotated ? (
              <Badge variant="outline" className="border-red/40 text-xs text-red">
                已含红笔批注
              </Badge>
            ) : null}
            {safeOriginalKeys.length > 1 ? (
              <Badge variant="secondary" className="tabular-nums text-xs">
                共 {safeOriginalKeys.length} 页原卷
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {hasAnnotated && currentOriginalUrl ? (
              <div className="flex items-center gap-1 rounded-sm border border-line-soft bg-paper-soft p-0.5">
                <Button
                  type="button"
                  size="sm"
                  variant={viewMode === "annotated" ? "default" : "ghost"}
                  className="h-7 px-2 text-xs"
                  data-testid="student-view-mode-annotated"
                  onClick={() => setViewMode("annotated")}
                >
                  红笔批改图
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={viewMode === "original" ? "default" : "ghost"}
                  className="h-7 px-2 text-xs"
                  data-testid="student-view-mode-original"
                  onClick={() => setViewMode("original")}
                >
                  原始答卷
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={viewMode === "split" ? "default" : "ghost"}
                  className="h-7 px-2 text-xs"
                  data-testid="student-view-mode-split"
                  onClick={() => setViewMode("split")}
                >
                  左右对照
                </Button>
              </div>
            ) : null}
            {annotatedDownloadUrl ? (
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs" asChild>
                <a href={annotatedDownloadUrl} download>
                  <Download className="size-3.5" />
                  <span>下载批改图</span>
                </a>
              </Button>
            ) : null}
          </div>
        </div>

        {hasAnnotated && viewMode === "split" && annotatedUrl && currentOriginalUrl ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-ink-muted">
                原始答卷（第 {safeIdx + 1} 页）
              </p>
              <button
                type="button"
                aria-label={`放大查看原始答卷第 ${safeIdx + 1} 页`}
                onClick={() => {
                  setLightboxUrl(currentOriginalUrl);
                  setLightboxTitle(`原始答卷 · 第 ${safeIdx + 1} 页`);
                }}
                className="block w-full overflow-hidden rounded-sm border border-line-soft bg-paper-soft p-2 text-center transition-[border-color,transform] hover:border-ink-you active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
              >
                <img
                  src={currentOriginalUrl}
                  alt={`原始答卷第 ${safeIdx + 1} 页`}
                  className="mx-auto max-h-80 object-contain"
                />
              </button>
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-red">老师红笔批改图</p>
              <button
                type="button"
                aria-label="放大查看老师红笔批改图"
                onClick={() => {
                  setLightboxUrl(annotatedUrl);
                  setLightboxTitle("老师红笔批改图");
                }}
                className="block w-full overflow-hidden rounded-sm border border-red/30 bg-paper-soft p-2 text-center transition-[border-color,transform] hover:border-red active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
              >
                <img
                  src={annotatedUrl}
                  alt="老师红笔批改图"
                  className="mx-auto max-h-80 object-contain"
                />
              </button>
            </div>
          </div>
        ) : hasAnnotated && viewMode === "annotated" && annotatedUrl ? (
          <button
            type="button"
            aria-label="放大查看老师红笔批改图"
            onClick={() => {
              setLightboxUrl(annotatedUrl);
              setLightboxTitle("老师红笔批改图");
            }}
            className="block w-full overflow-hidden rounded-sm border border-red/25 bg-paper-soft p-2 text-center transition-[border-color,transform] hover:border-red active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
          >
            <img
              src={annotatedUrl}
              alt="老师红笔批改图"
              className="mx-auto max-h-[420px] object-contain"
            />
          </button>
        ) : currentOriginalUrl ? (
          <button
            type="button"
            aria-label={`放大查看原始答卷第 ${safeIdx + 1} 页`}
            onClick={() => {
              setLightboxUrl(currentOriginalUrl);
              setLightboxTitle(`原始答卷 · 第 ${safeIdx + 1} 页`);
            }}
            className="block w-full overflow-hidden rounded-sm border border-line-soft bg-paper-soft p-2 text-center transition-[border-color,transform] hover:border-ink-you active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
          >
            <img
              src={currentOriginalUrl}
              alt={`原始答卷第 ${safeIdx + 1} 页`}
              className="mx-auto max-h-[420px] object-contain"
            />
          </button>
        ) : null}

        {safeOriginalKeys.length > 1 && (!hasAnnotated || viewMode !== "annotated") ? (
          <div className="flex items-center justify-between gap-2 pt-1">
            <ScrollCueContainer
              direction="horizontal"
              className="max-w-full"
              viewportClassName="flex items-center gap-1.5"
              role="group"
              aria-label="原始答卷页码切换"
            >
              {safeOriginalKeys.map((key, idx) => (
                <Button
                  key={`${key}-${idx}`}
                  type="button"
                  size="sm"
                  variant={idx === safeIdx ? "default" : "outline"}
                  className="h-7 shrink-0 px-2.5 text-xs"
                  onClick={() => setPageIdx(idx)}
                >
                  第 {idx + 1} 页
                </Button>
              ))}
            </ScrollCueContainer>
          </div>
        ) : null}
      </Paper>

      <Dialog
        open={Boolean(lightboxUrl)}
        onOpenChange={(open) => {
          if (!open) setLightboxUrl(null);
        }}
      >
        <DialogContent className="flex max-h-[92vh] flex-col sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle className="font-hand text-base text-ink">{lightboxTitle}</DialogTitle>
            <DialogDescription>点击右上角关闭或按 Esc 键退出高清原图预览。</DialogDescription>
          </DialogHeader>
          {lightboxUrl ? (
            <div className="flex max-h-[72vh] flex-1 items-center justify-center overflow-auto rounded-sm border border-line-soft bg-paper-soft p-3">
              <img
                src={lightboxUrl}
                alt={lightboxTitle}
                className="max-h-[68vh] max-w-full object-contain"
              />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
