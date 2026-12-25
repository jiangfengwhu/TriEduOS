import { XMLParser } from "fast-xml-parser";
import { unzipSync } from "fflate";
import type { BatchImportStudentRowInput } from "../../shared/types";

export {
  clearPendingCodeFromBrowser,
  localDatetimeInputToUtcIso,
  PENDING_JOIN_CODE_KEY,
  PENDING_LINK_CODE_KEY,
  readPendingLinkCodeFromStorage,
  resolveAuthDeepLinkLock,
  utcIsoToLocalDatetimeInput,
  type AuthDeepLinkLock,
} from "./invite-codes";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ParsedRosterRowError {
  row: number;
  email: string;
  displayName?: string;
  reason: "INVALID_EMAIL" | "DUPLICATE_EMAIL";
}

export interface ParsedRosterResult {
  items: BatchImportStudentRowInput[];
  invalidRows: ParsedRosterRowError[];
  totalRows: number;
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && (ch === "," || ch === ";" || ch === "\t")) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isHeaderCell(cell: string): boolean {
  const lower = cell.trim().toLowerCase();
  return (
    lower === "email" ||
    lower === "e-mail" ||
    lower === "邮箱" ||
    lower === "学生邮箱" ||
    lower === "电子邮件" ||
    lower === "name" ||
    lower === "student" ||
    lower === "姓名" ||
    lower === "学生姓名"
  );
}

function buildParsedResultFromMatrix(rows: string[][]): ParsedRosterResult {
  const items: BatchImportStudentRowInput[] = [];
  const invalidRows: ParsedRosterRowError[] = [];
  const seen = new Set<string>();
  let totalRows = 0;

  let emailCol = -1;
  let nameCol = -1;
  let startIdx = 0;

  if (rows.length > 0) {
    const first = rows[0];
    const hasHeader = first.some((cell) => isHeaderCell(cell));
    if (hasHeader) {
      startIdx = 1;
      first.forEach((cell, idx) => {
        const lower = cell.trim().toLowerCase();
        if (
          emailCol === -1 &&
          (lower.includes("email") || lower.includes("邮箱") || lower.includes("邮件"))
        ) {
          emailCol = idx;
        } else if (
          nameCol === -1 &&
          (lower.includes("name") || lower.includes("姓名") || lower.includes("学生"))
        ) {
          nameCol = idx;
        }
      });
    }
  }

  for (let i = startIdx; i < rows.length; i++) {
    const cols = rows[i].map((c) => c.trim());
    if (cols.every((c) => !c)) continue;
    const rowNum = i + 1;
    totalRows += 1;

    let rawEmail = "";
    let displayName = "";

    if (emailCol >= 0) {
      rawEmail = cols[emailCol] ?? "";
      displayName = nameCol >= 0 ? (cols[nameCol] ?? "") : "";
    } else {
      const detectedIdx = cols.findIndex((c) => c.includes("@"));
      if (detectedIdx >= 0) {
        rawEmail = cols[detectedIdx];
        const other = cols.find((c, idx) => idx !== detectedIdx && c.length > 0);
        if (other) displayName = other;
      } else {
        rawEmail = cols[0] ?? "";
        displayName = cols[1] ?? "";
      }
    }

    const normalizedEmail = rawEmail.trim().toLowerCase();
    if (!EMAIL_RE.test(normalizedEmail)) {
      invalidRows.push({
        row: rowNum,
        email: rawEmail.trim(),
        displayName: displayName || undefined,
        reason: "INVALID_EMAIL",
      });
      continue;
    }
    if (seen.has(normalizedEmail)) {
      invalidRows.push({
        row: rowNum,
        email: normalizedEmail,
        displayName: displayName || undefined,
        reason: "DUPLICATE_EMAIL",
      });
      continue;
    }
    seen.add(normalizedEmail);
    items.push({
      row: rowNum,
      email: normalizedEmail,
      displayName: displayName || undefined,
    });
  }

  return { items, invalidRows, totalRows };
}

export function parseCsvRosterText(rawText: string): ParsedRosterResult {
  const cleaned = rawText.replace(/^\uFEFF/, "");
  const lines = cleaned.split(/\r?\n/);
  const matrix = lines
    .map((line) => splitCsvLine(line))
    .filter((cols) => cols.some((c) => c.length > 0));
  return buildParsedResultFromMatrix(matrix);
}

function columnRefToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Za-z]/g, "").toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

function extractSharedStringText(si: unknown): string {
  if (typeof si === "string" || typeof si === "number") return String(si);
  if (!si || typeof si !== "object") return "";
  const obj = si as Record<string, unknown>;
  if (typeof obj.t === "string" || typeof obj.t === "number") return String(obj.t);
  if (obj.t && typeof obj.t === "object" && "#text" in (obj.t as Record<string, unknown>)) {
    return String((obj.t as Record<string, unknown>)["#text"] ?? "");
  }
  if (Array.isArray(obj.r)) {
    return obj.r.map((run) => extractSharedStringText(run)).join("");
  }
  if (obj.r && typeof obj.r === "object") {
    return extractSharedStringText(obj.r);
  }
  return "";
}

/**
 * Zero-new-dependency .xlsx parser powered by existing fflate + fast-xml-parser dependencies.
 * Reads sharedStrings.xml and the first worksheet XML into a row matrix.
 */
export function parseXlsxRosterBuffer(buffer: Uint8Array): ParsedRosterResult {
  const files = unzipSync(buffer);
  const decoder = new TextDecoder("utf-8");
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    parseTagValue: false,
    trimValues: false,
  });

  // 1. Parse shared strings table if present
  const sharedStrings: string[] = [];
  const ssFile = files["xl/sharedStrings.xml"];
  if (ssFile) {
    const ssXml = decoder.decode(ssFile);
    const ssDoc = parser.parse(ssXml) as { sst?: { si?: unknown } };
    const siList = ssDoc?.sst?.si;
    if (Array.isArray(siList)) {
      for (const si of siList) sharedStrings.push(extractSharedStringText(si));
    } else if (siList !== undefined) {
      sharedStrings.push(extractSharedStringText(siList));
    }
  }

  // 2. Find first worksheet XML
  const sheetKey =
    Object.keys(files)
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort()[0] ?? null;

  if (!sheetKey) {
    return { items: [], invalidRows: [], totalRows: 0 };
  }

  const sheetXml = decoder.decode(files[sheetKey]);
  const sheetDoc = parser.parse(sheetXml) as {
    worksheet?: { sheetData?: { row?: unknown } };
  };
  const rawRows = sheetDoc?.worksheet?.sheetData?.row;
  const rowArray = Array.isArray(rawRows) ? rawRows : rawRows ? [rawRows] : [];

  const matrix: string[][] = [];
  for (const r of rowArray) {
    if (!r || typeof r !== "object") continue;
    const rawCells = (r as { c?: unknown }).c;
    const cellArray = Array.isArray(rawCells) ? rawCells : rawCells ? [rawCells] : [];
    const rowValues: string[] = [];
    for (const c of cellArray) {
      if (!c || typeof c !== "object") continue;
      const cell = c as Record<string, unknown>;
      const ref = typeof cell["@_r"] === "string" ? cell["@_r"] : "";
      const colIdx = ref ? columnRefToIndex(ref) : rowValues.length;
      const cellType = typeof cell["@_t"] === "string" ? cell["@_t"] : "";
      let value = "";
      if (cellType === "s") {
        const idx = Number(cell.v);
        if (Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length) {
          value = sharedStrings[idx];
        }
      } else if (cellType === "inlineStr") {
        value = extractSharedStringText(cell.is);
      } else if (cell.v !== undefined && cell.v !== null) {
        value = String(cell.v);
      }
      while (rowValues.length <= colIdx) rowValues.push("");
      rowValues[colIdx] = value.trim();
    }
    if (rowValues.some((v) => v.length > 0)) {
      matrix.push(rowValues);
    }
  }

  return buildParsedResultFromMatrix(matrix);
}
