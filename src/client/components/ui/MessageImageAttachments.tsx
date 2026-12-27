import { Expand, X } from "lucide-react";
import { useState } from "react";
import type { ChatImageAttachmentPayload } from "../../../shared/types";
import { Dialog } from "./Dialog";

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
              className={`ll-pressable group relative overflow-hidden rounded-[var(--ll-radius-control)] border shadow-[var(--ll-shadow-card)] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer ${
                inverted
                  ? "border-white/25 bg-[rgb(var(--ll-shade)/0.18)] hover:border-white/50"
                  : "border-[var(--ll-border)] bg-[var(--ll-photo)] hover:border-[var(--role-border)]"
              }`}
            >
              <img
                src={att.dataUrl}
                alt={label}
                loading="lazy"
                className="h-24 w-28 object-cover sm:h-28 sm:w-32"
              />
              <span className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex items-center gap-1 rounded-md bg-[rgb(var(--ll-shade)/0.78)] px-1.5 py-0.5 text-xs font-medium text-white opacity-90 transition group-hover:opacity-100">
                <Expand className="h-2.5 w-2.5" aria-hidden="true" />
                <span>{isEn ? "Zoom" : "放大"}</span>
              </span>
            </button>
          );
        })}
      </div>

      <Dialog
        open={Boolean(previewItem)}
        onClose={() => setPreviewItem(null)}
        variant="lightbox"
        dataTestId="message-image-preview-modal"
        ariaLabel={previewItem?.name || (isEn ? "Image preview" : "图片预览")}
        panelClassName="ll-paper-slip relative max-h-[90vh] max-w-[92vw] overflow-hidden rounded-[var(--ll-radius-paper)] border border-[var(--ll-border-strong)] bg-[var(--ll-paper-elevated)] p-2 shadow-[var(--ll-shadow-slip)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)]"
      >
        {previewItem && (
          <>
            <button
              type="button"
              onClick={() => setPreviewItem(null)}
              aria-label={isEn ? "Close preview" : "关闭预览"}
              className="ll-pressable absolute top-3 right-3 z-10 inline-flex h-8 w-8 items-center justify-center rounded-full bg-[rgb(var(--ll-shade)/0.82)] text-white transition hover:bg-[rgb(var(--ll-shade)/0.95)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
            <img
              src={previewItem.dataUrl}
              alt={previewItem.name || (isEn ? "Image preview" : "图片预览")}
              className="max-h-[82vh] max-w-[86vw] rounded-[var(--ll-radius-control)] object-contain"
            />
          </>
        )}
      </Dialog>
    </>
  );
}
