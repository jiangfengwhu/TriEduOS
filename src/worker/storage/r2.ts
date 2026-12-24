import type { StorageObjectSummary } from "../../shared/types";
import { DEMO_MATERIALS } from "../db/demo-data";

export type StorageCategory =
  | "homework"
  | "lesson-materials"
  | "textbook-docs"
  | "avatars"
  | "announcements"
  | "mistake-photos"
  | "leave-attachments"
  | "messages";

export interface BuildObjectKeyParams {
  schoolId?: string;
  category: StorageCategory;
  scopeId: string;
  filename: string;
  timestamp?: number;
}

export interface UploadObjectInput {
  category: StorageCategory;
  scopeId: string;
  filename: string;
  contentType: string;
  body: ArrayBuffer | Uint8Array | string;
  schoolId?: string;
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB default
const MAX_TEXTBOOK_DOC_BYTES = 25 * 1024 * 1024; // 25 MB for BYOD textbook PDFs/slides

export function getMaxUploadBytesForCategory(category: StorageCategory): number {
  return category === "textbook-docs" ? MAX_TEXTBOOK_DOC_BYTES : MAX_UPLOAD_BYTES;
}

// Local in-memory mirror when R2 binding is absent in unit tests or minimal dev
const fallbackBucket = new Map<
  string,
  { body: Uint8Array; contentType: string; summary: StorageObjectSummary }
>();

export function sanitizeFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() || "file";
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_+/g, "_");
  return cleaned.slice(0, 120) || "file";
}

export function buildStorageKey(params: BuildObjectKeyParams): string {
  const schoolId = (params.schoolId || "sch_triedu_01").replace(/[^a-zA-Z0-9_-]/g, "");
  const scopeId = params.scopeId.replace(/[^a-zA-Z0-9_-]/g, "") || "general";
  const ts = params.timestamp ?? Date.now();
  const safeName = sanitizeFilename(params.filename);
  return `schools/${schoolId}/${params.category}/${scopeId}/${ts}-${safeName}`;
}

export function parseCategoryFromKey(key: string): StorageCategory {
  if (key.includes("/homework/")) return "homework";
  if (key.includes("/textbook-docs/")) return "textbook-docs";
  if (key.includes("/avatars/")) return "avatars";
  if (key.includes("/announcements/")) return "announcements";
  if (key.includes("/mistake-photos/")) return "mistake-photos";
  if (key.includes("/leave-attachments/")) return "leave-attachments";
  if (key.includes("/messages/")) return "messages";
  return "lesson-materials";
}

export class R2StorageService {
  private readonly bucket?: R2Bucket;

  constructor(bucket?: R2Bucket) {
    this.bucket = bucket;
  }

  async upload(input: UploadObjectInput): Promise<StorageObjectSummary> {
    const bytes =
      typeof input.body === "string"
        ? new TextEncoder().encode(input.body)
        : input.body instanceof Uint8Array
          ? input.body
          : new Uint8Array(input.body);

    if (bytes.byteLength === 0) {
      throw new Error("Cannot upload an empty file");
    }
    const maxBytes = getMaxUploadBytesForCategory(input.category);
    if (bytes.byteLength > maxBytes) {
      throw new Error(`File exceeds maximum size of ${maxBytes} bytes`);
    }

    const key = buildStorageKey({
      schoolId: input.schoolId,
      category: input.category,
      scopeId: input.scopeId,
      filename: input.filename,
    });
    const uploadedAt = new Date().toISOString();
    const safeName = sanitizeFilename(input.filename);

    const summary: StorageObjectSummary = {
      key,
      category: input.category,
      filename: safeName,
      size: bytes.byteLength,
      contentType: input.contentType || "application/octet-stream",
      uploadedAt,
    };

    if (this.bucket) {
      await this.bucket.put(key, bytes, {
        httpMetadata: { contentType: summary.contentType },
        customMetadata: {
          filename: safeName,
          category: input.category,
          uploadedAt,
        },
      });
      return summary;
    }

    fallbackBucket.set(key, { body: bytes, contentType: summary.contentType, summary });
    return summary;
  }

  async list(prefix = "schools/sch_triedu_01/"): Promise<StorageObjectSummary[]> {
    if (this.bucket) {
      const listed = await this.bucket.list({ prefix, limit: 50 });
      if (listed.objects.length === 0) {
        return [...DEMO_MATERIALS];
      }
      return listed.objects.map((obj) => ({
        key: obj.key,
        category: parseCategoryFromKey(obj.key),
        filename: obj.customMetadata?.filename || obj.key.split("/").pop() || obj.key,
        size: obj.size,
        contentType: obj.httpMetadata?.contentType || "application/octet-stream",
        uploadedAt: obj.uploaded.toISOString(),
      }));
    }

    const items = [...fallbackBucket.values()]
      .map((entry) => entry.summary)
      .filter((item) => item.key.startsWith(prefix));
    return [...items, ...DEMO_MATERIALS];
  }

  async get(key: string): Promise<{ body: Uint8Array; contentType: string; filename: string } | null> {
    if (this.bucket) {
      const obj = await this.bucket.get(key);
      if (!obj) return null;
      const buf = await obj.arrayBuffer();
      return {
        body: new Uint8Array(buf),
        contentType: obj.httpMetadata?.contentType || "application/octet-stream",
        filename: obj.customMetadata?.filename || key.split("/").pop() || "download",
      };
    }

    const entry = fallbackBucket.get(key);
    if (!entry) return null;
    return {
      body: entry.body,
      contentType: entry.contentType,
      filename: entry.summary.filename,
    };
  }

  async remove(key: string): Promise<void> {
    if (this.bucket) {
      await this.bucket.delete(key);
      return;
    }
    fallbackBucket.delete(key);
  }
}
