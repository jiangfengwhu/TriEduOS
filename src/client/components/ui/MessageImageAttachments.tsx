import { Expand, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { ChatImageAttachmentPayload } from "../../../shared/types";

export interface MessageImageAttachmentsProps {
  attachments?: ChatImageAttachmentPayload[];
  inverted?: boolean;
  isEn?: boolean;
}

export function MessageImageAttachments({
  attachments,
  inverted = false,
  isEn = false,
}: MessageImageAttachmentsProps) {
  const [previewItem, setPreviewItem] = useState<ChatImageAttachmentPayload | null>(null);

  useEffect(() => {
    if (!previewItem || typeof window === "undefined") return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setPreviewItem(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [previewItem]);

  const validAttachments = (attachments ?? []).filter(
    (item) =>
      typeof item?.dataUrl === "string" &&
      item.dataUrl.trim().toLowerCase().startsWith("data:image/"),
  );

  if (validAttachments.length === 0) {
    return null;
  }

  return (
    <>
      <div
        data-testid="message-image-attachments"
        className="mb-2 flex flex-wrap gap-2"
      >
        {validAttachments.map((att, idx) => {
          const label = att.name?.trim() || (isEn ? `Image ${idx + 1}` : `图片 ${idx + 1}`);
          return (
            <button
              key={`${label}-${idx}`}
              type="button"
              data-testid={`message-image-thumb-${idx}`}
              onClick={() => setPreviewItem(att)}
              aria-label={isEn ? `Preview ${label}` : `放大查看 ${label}`}
              className={`group relative overflow-hidden rounded-xl border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                inverted
                  ? "border-white/25 bg-black/15 hover:border-white/50"
                  : "border-[var(--surface-border)] bg-[var(--surface-card)] hover:border-[var(--role-border)]"
              }`}
            >
              <img
                src={att.dataUrl}
                alt={label}
                loading="lazy"
                className="h-24 w-28 object-cover sm:h-28 sm:w-32"
              />
              <span className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-90 transition group-hover:opacity-100">
                <Expand className="h-2.5 w-2.5" aria-hidden="true" />
                <span>{isEn ? "Zoom" : "放大"}</span>
              </span>
            </button>
          );
        })}
      </div>

      {previewItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={previewItem.name || (isEn ? "Image preview" : "图片预览")}
          data-testid="message-image-preview-modal"
          onClick={() => setPreviewItem(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(ev) => ev.stopPropagation()}
            className="relative max-h-[90vh] max-w-[92vw] overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-2 shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setPreviewItem(null)}
              aria-label={isEn ? "Close preview" : "关闭预览"}
              className="absolute top-3 right-3 z-10 inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/70 text-white transition hover:bg-black/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
            <img
              src={previewItem.dataUrl}
              alt={previewItem.name || (isEn ? "Image preview" : "图片预览")}
              className="max-h-[82vh] max-w-[86vw] rounded-xl object-contain"
            />
          </div>
        </div>
      )}
    </>
  );
}
