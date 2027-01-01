import { reportClientError } from "../errorReporter";
import type {
  TinyAsrCacheBackend,
  TinyAsrCacheEntryInfo,
  TinyAsrCacheStatus,
} from "./types";

function isNotFoundError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { name?: unknown }).name === "NotFoundError");
}

function reportTinyAsrCacheError(
  err: unknown,
  stage: "cache-read" | "cache-write" | "cache-status" | "cache-clear",
  backend: TinyAsrCacheBackend,
  fallback: string,
): void {
  reportClientError({
    error: err,
    errorType: "TinyAsrCacheError",
    message: err instanceof Error ? err.message : `TinyASR ${backend} ${stage} failed`,
    metadata: {
      scope: "tinyasr",
      stage,
      backend,
      fallback,
    },
  });
}

export const TINYASR_CACHE_NAME = "trieduos-tinyasr-models-v1";
export const TINYASR_IDB_NAME = "trieduos-tinyasr-cache-v1";
export const TINYASR_IDB_STORE = "assets";
const OPFS_DIR_NAME = "trieduos-tinyasr-v1";
const CACHE_URL_ORIGIN = "https://tinyasr-cache.trieduos.local/";

function buildCacheRequestUrl(key: string): string {
  return `${CACHE_URL_ORIGIN}${encodeURIComponent(key)}`;
}

function parseCacheKeyFromUrl(url: string): string {
  const raw = url.startsWith(CACHE_URL_ORIGIN) ? url.slice(CACHE_URL_ORIGIN.length) : url;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function sanitizeOpfsFilename(key: string): string {
  return key.replace(/[^a-zA-Z0-9._-]/g, "__");
}

function hasCacheApi(): boolean {
  return (
    typeof globalThis !== "undefined" &&
    "caches" in globalThis &&
    typeof globalThis.caches?.open === "function"
  );
}

function hasOpfs(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.storage?.getDirectory === "function"
  );
}

function hasIndexedDb(): boolean {
  return (
    typeof globalThis !== "undefined" &&
    "indexedDB" in globalThis &&
    typeof globalThis.indexedDB?.open === "function"
  );
}

export function detectTinyAsrCacheBackend(): TinyAsrCacheBackend {
  if (hasCacheApi()) return "cache-api";
  if (hasOpfs()) return "opfs";
  if (hasIndexedDb()) return "indexeddb";
  return "none";
}

interface StoredIdbRecord {
  key: string;
  buffer: ArrayBuffer;
  sizeBytes: number;
  updatedAt: number;
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(TINYASR_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(TINYASR_IDB_STORE)) {
        db.createObjectStore(TINYASR_IDB_STORE, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open TinyASR IndexedDB"));
  });
}

async function idbGet(key: string): Promise<ArrayBuffer | null> {
  const db = await openIdb();
  try {
    return await new Promise<ArrayBuffer | null>((resolve, reject) => {
      const tx = db.transaction(TINYASR_IDB_STORE, "readonly");
      const store = tx.objectStore(TINYASR_IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result as StoredIdbRecord | undefined;
        resolve(record?.buffer ?? null);
      };
      req.onerror = () => reject(req.error ?? new Error("IndexedDB get failed"));
    });
  } finally {
    db.close();
  }
}

async function idbPut(key: string, buffer: ArrayBuffer): Promise<void> {
  const db = await openIdb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(TINYASR_IDB_STORE, "readwrite");
      const store = tx.objectStore(TINYASR_IDB_STORE);
      const record: StoredIdbRecord = {
        key,
        buffer,
        sizeBytes: buffer.byteLength,
        updatedAt: Date.now(),
      };
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error("IndexedDB put failed"));
    });
  } finally {
    db.close();
  }
}

async function idbList(): Promise<TinyAsrCacheEntryInfo[]> {
  const db = await openIdb();
  try {
    return await new Promise<TinyAsrCacheEntryInfo[]>((resolve, reject) => {
      const tx = db.transaction(TINYASR_IDB_STORE, "readonly");
      const store = tx.objectStore(TINYASR_IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result as StoredIdbRecord[] | undefined) ?? [];
        resolve(
          rows.map((row) => ({
            key: row.key,
            sizeBytes: row.sizeBytes ?? row.buffer?.byteLength ?? 0,
            updatedAt: row.updatedAt,
          })),
        );
      };
      req.onerror = () => reject(req.error ?? new Error("IndexedDB list failed"));
    });
  } finally {
    db.close();
  }
}

async function idbClear(): Promise<void> {
  const db = await openIdb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(TINYASR_IDB_STORE, "readwrite");
      const store = tx.objectStore(TINYASR_IDB_STORE);
      const req = store.clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error("IndexedDB clear failed"));
    });
  } finally {
    db.close();
  }
}

type OpfsDirectoryHandleWithEntries = FileSystemDirectoryHandle & {
  entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
};

async function getOpfsDir(create: boolean): Promise<OpfsDirectoryHandleWithEntries | null> {
  if (!hasOpfs()) return null;
  try {
    const root = await navigator.storage.getDirectory();
    return (await root.getDirectoryHandle(OPFS_DIR_NAME, {
      create,
    })) as OpfsDirectoryHandleWithEntries;
  } catch (err) {
    if (create || !isNotFoundError(err)) {
      reportTinyAsrCacheError(err, create ? "cache-write" : "cache-read", "opfs", "indexeddb");
    }
    return null;
  }
}

export async function getCachedBuffer(key: string): Promise<ArrayBuffer | null> {
  const backend = detectTinyAsrCacheBackend();
  if (backend === "cache-api") {
    try {
      const cache = await globalThis.caches.open(TINYASR_CACHE_NAME);
      const res = await cache.match(buildCacheRequestUrl(key));
      if (!res) return null;
      return await res.arrayBuffer();
    } catch (err) {
      reportTinyAsrCacheError(err, "cache-read", "cache-api", "next-cache-backend");
    }
  }

  if (backend === "opfs" || hasOpfs()) {
    try {
      const dir = await getOpfsDir(false);
      if (dir) {
        const fileHandle = await dir.getFileHandle(sanitizeOpfsFilename(key));
        const file = await fileHandle.getFile();
        return await file.arrayBuffer();
      }
    } catch (err) {
      if (!isNotFoundError(err)) {
        reportTinyAsrCacheError(err, "cache-read", "opfs", "indexeddb");
      }
    }
  }

  if (backend === "indexeddb" || hasIndexedDb()) {
    try {
      return await idbGet(key);
    } catch (err) {
      reportTinyAsrCacheError(err, "cache-read", "indexeddb", "network");
      return null;
    }
  }

  return null;
}

export async function putCachedBuffer(key: string, buffer: ArrayBuffer): Promise<boolean> {
  const backend = detectTinyAsrCacheBackend();
  if (backend === "cache-api") {
    try {
      const cache = await globalThis.caches.open(TINYASR_CACHE_NAME);
      const response = new Response(buffer.slice(0), {
        headers: {
          "Content-Type": "application/octet-stream",
          "X-TinyASR-Size": String(buffer.byteLength),
          "X-TinyASR-Updated": String(Date.now()),
        },
      });
      await cache.put(buildCacheRequestUrl(key), response);
      return true;
    } catch (err) {
      reportTinyAsrCacheError(err, "cache-write", "cache-api", "next-cache-backend");
    }
  }

  if (backend === "opfs" || hasOpfs()) {
    try {
      const dir = await getOpfsDir(true);
      if (dir) {
        const fileHandle = await dir.getFileHandle(sanitizeOpfsFilename(key), { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(buffer);
        await writable.close();
        return true;
      }
    } catch (err) {
      reportTinyAsrCacheError(err, "cache-write", "opfs", "indexeddb");
    }
  }

  if (backend === "indexeddb" || hasIndexedDb()) {
    try {
      await idbPut(key, buffer);
      return true;
    } catch (err) {
      reportTinyAsrCacheError(err, "cache-write", "indexeddb", "in-memory");
      return false;
    }
  }

  return false;
}

export async function getTinyAsrCacheStatus(): Promise<TinyAsrCacheStatus> {
  const backend = detectTinyAsrCacheBackend();
  const entries: TinyAsrCacheEntryInfo[] = [];

  if (backend === "cache-api") {
    try {
      const cache = await globalThis.caches.open(TINYASR_CACHE_NAME);
      const keys = await cache.keys();
      for (const req of keys) {
        const res = await cache.match(req);
        if (!res) continue;
        const sizeHeader = Number(res.headers.get("X-TinyASR-Size"));
        const updatedHeader = Number(res.headers.get("X-TinyASR-Updated"));
        let sizeBytes = Number.isFinite(sizeHeader) && sizeHeader > 0 ? sizeHeader : 0;
        if (sizeBytes === 0) {
          const buf = await res.clone().arrayBuffer();
          sizeBytes = buf.byteLength;
        }
        entries.push({
          key: parseCacheKeyFromUrl(req.url),
          sizeBytes,
          updatedAt: Number.isFinite(updatedHeader) && updatedHeader > 0 ? updatedHeader : undefined,
        });
      }
    } catch (err) {
      reportTinyAsrCacheError(err, "cache-status", "cache-api", "empty-status");
    }
  } else if (backend === "opfs") {
    try {
      const dir = await getOpfsDir(false);
      if (dir && typeof dir.entries === "function") {
        for await (const [name, handle] of dir.entries()) {
          if (handle.kind === "file") {
            const file = await (handle as FileSystemFileHandle).getFile();
            entries.push({
              key: name,
              sizeBytes: file.size,
              updatedAt: file.lastModified,
            });
          }
        }
      }
    } catch (err) {
      if (!isNotFoundError(err)) {
        reportTinyAsrCacheError(err, "cache-status", "opfs", "empty-status");
      }
    }
  } else if (backend === "indexeddb") {
    try {
      entries.push(...(await idbList()));
    } catch (err) {
      reportTinyAsrCacheError(err, "cache-status", "indexeddb", "empty-status");
    }
  }

  const totalBytes = entries.reduce((sum, item) => sum + item.sizeBytes, 0);
  return {
    backend,
    entries,
    totalBytes,
  };
}

export async function clearTinyAsrCache(): Promise<void> {
  if (hasCacheApi()) {
    try {
      await globalThis.caches.delete(TINYASR_CACHE_NAME);
    } catch (err) {
      reportTinyAsrCacheError(err, "cache-clear", "cache-api", "ignore");
    }
  }
  if (hasOpfs()) {
    try {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(OPFS_DIR_NAME, { recursive: true });
    } catch (err) {
      if (!isNotFoundError(err)) {
        reportTinyAsrCacheError(err, "cache-clear", "opfs", "ignore");
      }
    }
  }
  if (hasIndexedDb()) {
    try {
      await idbClear();
    } catch (err) {
      reportTinyAsrCacheError(err, "cache-clear", "indexeddb", "ignore");
    }
  }
}

export function formatTinyAsrBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
