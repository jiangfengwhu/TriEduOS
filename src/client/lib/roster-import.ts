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
const PHONE_RE = /^[+\d][\d\s\-()]{5,24}$/;
const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

/** Unified client-side safety limits for roster & timetable file imports. */
export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_XLSX_ZIP_ENTRIES = 64;
export const MAX_XLSX_SINGLE_ENTRY_UNCOMPRESSED_BYTES = 10 * 1024 * 1024;
export const MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
export const MAX_XLSX_SHEETS = 20;
export const MAX_XLSX_ROWS_PER_SHEET = 20_000;
export const MAX_XLSX_COLS_PER_SHEET = 200;
export const MAX_XLSX_CELLS_PER_SHEET = 200_000;

function normalizeImportedPhone(raw: string): string {
  return raw.trim().replace(/^'\s*(?=[+\d])/, "");
}

function normalizeImportedStudentNo(raw: string): string {
  return raw.trim().replace(/^'(?=[+-])/, "");
}

export interface MergeRange {
  startRow: number;
  endRow: number;
  startCol: number;
  endCol: number;
}

export interface ParsedWorkbookSheet {
  name: string;
  path: string;
  rows: string[][];
  mergeRanges: MergeRange[];
}

export interface ParsedWorkbook {
  sheets: ParsedWorkbookSheet[];
  encoding?: "utf-8" | "gb18030";
}

export interface RosterColumnMapping {
  nameCol: number;
  studentNoCol: number;
  parentPhoneCol: number;
  emailCol: number;
}

export type DuplicateNameStrategy = "warn" | "skip" | "create";

export interface DuplicateNameWarning {
  displayName: string;
  rows: number[];
}

export interface ParsedRosterRowError {
  row: number;
  email: string;
  displayName?: string;
  reason:
    | "INVALID_EMAIL"
    | "DUPLICATE_EMAIL"
    | "MISSING_NAME"
    | "INVALID_PHONE"
    | "DUPLICATE_STUDENT_NO"
    | "DUPLICATE_NAME_CONFIRM_REQUIRED";
}

export interface MissingStudentNoRow {
  row: number;
  displayName: string;
  parentPhone?: string;
}

export interface ParsedRosterResult {
  items: BatchImportStudentRowInput[];
  invalidRows: ParsedRosterRowError[];
  duplicateNameWarnings: DuplicateNameWarning[];
  missingStudentNoRows: MissingStudentNoRow[];
  totalRows: number;
  headerRowIndex: number;
  mapping: RosterColumnMapping;
  headers: string[];
  encoding?: "utf-8" | "gb18030";
}

export interface ParseRosterSheetOptions {
  headerRowIndex?: number | null;
  mapping?: Partial<RosterColumnMapping>;
  mergeRanges?: MergeRange[];
  duplicateNameStrategy?: DuplicateNameStrategy;
  encoding?: "utf-8" | "gb18030";
}

export function isLegacyXlsFile(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase();
  return lower.endsWith(".xls") && !lower.endsWith(".xlsx");
}

/**
 * Decodes raw CSV/TSV bytes by checking UTF-8 BOM and strict UTF-8 validity first,
 * falling back to GB18030 (superset of GBK) for Windows Excel Chinese exports.
 */
export function decodeTextBufferAuto(buffer: Uint8Array): {
  text: string;
  encoding: "utf-8" | "gb18030";
} {
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xef &&
    buffer[1] === 0xbb &&
    buffer[2] === 0xbf
  ) {
    const text = new TextDecoder("utf-8").decode(buffer).replace(/^\uFEFF/, "");
    return { text, encoding: "utf-8" };
  }
  try {
    const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
    return { text: strictUtf8.decode(buffer).replace(/^\uFEFF/, ""), encoding: "utf-8" };
  } catch {
    const gbDecoder = new TextDecoder("gb18030");
    return { text: gbDecoder.decode(buffer).replace(/^\uFEFF/, ""), encoding: "gb18030" };
  }
}

export function splitCsvLine(line: string): string[] {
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

export function parseCsvMatrix(rawText: string): string[][] {
  const cleaned = rawText.replace(/^\uFEFF/, "");
  const lines = cleaned.split(/\r?\n/);
  const matrix: string[][] = [];
  for (const line of lines) {
    const cols = splitCsvLine(line);
    if (cols.some((c) => c.length > 0)) {
      matrix.push(cols);
    }
  }
  return matrix;
}

function classifyHeaderCell(cell: string): keyof RosterColumnMapping | null {
  const lower = cell.trim().toLowerCase().replace(/\s+/g, "");
  if (!lower) return null;
  if (
    lower.includes("email") ||
    lower.includes("e-mail") ||
    lower.includes("邮箱") ||
    lower.includes("邮件")
  ) {
    return "emailCol";
  }
  if (
    lower.includes("学号") ||
    lower.includes("考号") ||
    lower.includes("studentno") ||
    lower.includes("student_no") ||
    lower.includes("studentid") ||
    lower.includes("student_id") ||
    lower === "no" ||
    lower === "id"
  ) {
    return "studentNoCol";
  }
  if (
    lower.includes("手机") ||
    lower.includes("电话") ||
    lower.includes("家长联系") ||
    lower.includes("联系方式") ||
    lower.includes("phone") ||
    lower.includes("mobile") ||
    lower.includes("tel")
  ) {
    return "parentPhoneCol";
  }
  if (
    lower === "name" ||
    lower === "student" ||
    lower === "studentname" ||
    lower === "displayname" ||
    lower.includes("姓名") ||
    lower.includes("学生名称") ||
    lower === "学生"
  ) {
    return "nameCol";
  }
  return null;
}

function isMergedBannerRow(rowIdx: number, row: string[], mergeRanges: MergeRange[]): boolean {
  const nonEmptyCount = row.filter((c) => c.trim().length > 0).length;
  if (nonEmptyCount > 1) return false;
  return mergeRanges.some(
    (m) => rowIdx >= m.startRow && rowIdx <= m.endRow && m.endCol - m.startCol >= 1,
  );
}

/**
 * Scans the first 10 rows to infer the best header row and column mapping
 * for Name, Student ID, Parent Phone, and Email.
 */
export function inferRosterHeaderAndMapping(
  rows: string[][],
  mergeRanges: MergeRange[] = [],
): { headerRowIndex: number; mapping: RosterColumnMapping; headers: string[] } {
  const scanLimit = Math.min(rows.length, 10);
  let bestRowIdx = -1;
  let bestScore = 0;
  let bestMapping: RosterColumnMapping = {
    nameCol: -1,
    studentNoCol: -1,
    parentPhoneCol: -1,
    emailCol: -1,
  };

  for (let r = 0; r < scanLimit; r++) {
    const row = rows[r];
    if (!row || row.every((c) => !c.trim())) continue;
    if (isMergedBannerRow(r, row, mergeRanges)) continue;

    const mapping: RosterColumnMapping = {
      nameCol: -1,
      studentNoCol: -1,
      parentPhoneCol: -1,
      emailCol: -1,
    };
    let score = 0;
    row.forEach((cell, idx) => {
      const kind = classifyHeaderCell(cell);
      if (kind && mapping[kind] === -1) {
        mapping[kind] = idx;
        score += kind === "nameCol" ? 3 : 2;
      }
    });
    if (score > bestScore) {
      bestScore = score;
      bestRowIdx = r;
      bestMapping = mapping;
    }
  }

  if (bestRowIdx >= 0) {
    return {
      headerRowIndex: bestRowIdx,
      mapping: bestMapping,
      headers: rows[bestRowIdx] ?? [],
    };
  }

  return {
    headerRowIndex: -1,
    mapping: bestMapping,
    headers: rows[0] ?? [],
  };
}

export function parseRosterSheet(
  rows: string[][],
  options: ParseRosterSheetOptions = {},
): ParsedRosterResult {
  const mergeRanges = options.mergeRanges ?? [];
  const inferred = inferRosterHeaderAndMapping(rows, mergeRanges);

  const headerRowIndex =
    options.headerRowIndex !== undefined && options.headerRowIndex !== null
      ? options.headerRowIndex
      : inferred.headerRowIndex;

  const baseMapping: RosterColumnMapping =
    headerRowIndex === inferred.headerRowIndex
      ? inferred.mapping
      : headerRowIndex >= 0 && headerRowIndex < rows.length
        ? inferRosterHeaderAndMapping([rows[headerRowIndex]], []).mapping
        : inferred.mapping;

  const mapping: RosterColumnMapping = {
    nameCol: options.mapping?.nameCol !== undefined ? options.mapping.nameCol : baseMapping.nameCol,
    studentNoCol:
      options.mapping?.studentNoCol !== undefined
        ? options.mapping.studentNoCol
        : baseMapping.studentNoCol,
    parentPhoneCol:
      options.mapping?.parentPhoneCol !== undefined
        ? options.mapping.parentPhoneCol
        : baseMapping.parentPhoneCol,
    emailCol:
      options.mapping?.emailCol !== undefined ? options.mapping.emailCol : baseMapping.emailCol,
  };

  const headers = headerRowIndex >= 0 ? (rows[headerRowIndex] ?? []) : (rows[0] ?? []);
  const startIdx = headerRowIndex >= 0 ? headerRowIndex + 1 : 0;
  const strategy: DuplicateNameStrategy = options.duplicateNameStrategy ?? "warn";

  const rawParsed: Array<{
    rowNum: number;
    displayName: string;
    studentNo: string;
    parentPhone: string;
    rawEmail: string;
  }> = [];

  for (let i = startIdx; i < rows.length; i++) {
    const cols = rows[i].map((c) => c.trim());
    if (cols.every((c) => !c)) continue;
    const rowNum = i + 1;

    let displayName = "";
    let studentNo = "";
    let parentPhone = "";
    let rawEmail = "";

    const hasAnyMapped =
      mapping.nameCol >= 0 ||
      mapping.emailCol >= 0 ||
      mapping.studentNoCol >= 0 ||
      mapping.parentPhoneCol >= 0;

    if (hasAnyMapped) {
      displayName = mapping.nameCol >= 0 ? (cols[mapping.nameCol] ?? "") : "";
      studentNo =
        mapping.studentNoCol >= 0 ? normalizeImportedStudentNo(cols[mapping.studentNoCol] ?? "") : "";
      parentPhone =
        mapping.parentPhoneCol >= 0 ? normalizeImportedPhone(cols[mapping.parentPhoneCol] ?? "") : "";
      rawEmail = mapping.emailCol >= 0 ? (cols[mapping.emailCol] ?? "") : "";
    } else {
      // Fallback heuristic for headerless pasted lists
      const detectedEmailIdx = cols.findIndex((c) => c.includes("@"));
      if (detectedEmailIdx >= 0) {
        rawEmail = cols[detectedEmailIdx];
        const other = cols.find((c, idx) => idx !== detectedEmailIdx && c.length > 0);
        if (other) displayName = other;
      } else if (cols.length >= 2) {
        displayName = cols[0] ?? "";
        const second = cols[1] ?? "";
        const normalizedSecondPhone = normalizeImportedPhone(second);
        if (second.includes("@")) {
          rawEmail = second;
        } else if (
          PHONE_RE.test(normalizedSecondPhone) &&
          normalizedSecondPhone.replace(/\D/g, "").length >= 11
        ) {
          parentPhone = normalizedSecondPhone;
        } else {
          studentNo = normalizeImportedStudentNo(second);
        }
        if (cols[2]) {
          const normalizedThirdPhone = normalizeImportedPhone(cols[2]);
          if (cols[2].includes("@")) rawEmail = cols[2];
          else if (PHONE_RE.test(normalizedThirdPhone)) parentPhone = normalizedThirdPhone;
        }
      } else {
        // Single column: if it looks like an email treat as email, otherwise name
        const first = cols[0] ?? "";
        if (first.includes("@")) {
          rawEmail = first;
        } else {
          displayName = first;
        }
      }
    }

    rawParsed.push({ rowNum, displayName, studentNo, parentPhone, rawEmail });
  }

  // Detect bare-name duplicates (rows with only displayName, no email/studentNo/parentPhone)
  const bareNameRows = new Map<string, number[]>();
  for (const r of rawParsed) {
    if (r.displayName && !r.rawEmail && !r.studentNo && !r.parentPhone) {
      const list = bareNameRows.get(r.displayName) ?? [];
      list.push(r.rowNum);
      bareNameRows.set(r.displayName, list);
    }
  }
  const duplicateNameWarnings: DuplicateNameWarning[] = [];
  const dupBareNameSet = new Set<string>();
  for (const [name, rowNums] of bareNameRows.entries()) {
    if (rowNums.length > 1) {
      duplicateNameWarnings.push({ displayName: name, rows: rowNums });
      dupBareNameSet.add(name);
    }
  }

  const items: BatchImportStudentRowInput[] = [];
  const invalidRows: ParsedRosterRowError[] = [];
  const missingStudentNoRows: MissingStudentNoRow[] = [];
  const seenEmails = new Set<string>();
  const seenStudentNos = new Set<string>();
  const seenBareNames = new Set<string>();

  for (const r of rawParsed) {
    const normalizedEmail = r.rawEmail.trim().toLowerCase();

    // If email is provided, validate email strictly (preserves backward compatibility)
    if (normalizedEmail !== "") {
      if (!EMAIL_RE.test(normalizedEmail)) {
        invalidRows.push({
          row: r.rowNum,
          email: r.rawEmail.trim(),
          displayName: r.displayName || undefined,
          reason: "INVALID_EMAIL",
        });
        continue;
      }
      if (seenEmails.has(normalizedEmail)) {
        invalidRows.push({
          row: r.rowNum,
          email: normalizedEmail,
          displayName: r.displayName || undefined,
          reason: "DUPLICATE_EMAIL",
        });
        continue;
      }
      seenEmails.add(normalizedEmail);
      items.push({
        row: r.rowNum,
        email: normalizedEmail,
        displayName: r.displayName || undefined,
        studentNo: r.studentNo || undefined,
        parentPhone: r.parentPhone || undefined,
      });
      continue;
    }

    // Email-less K12 row: displayName is required
    if (!r.displayName) {
      invalidRows.push({
        row: r.rowNum,
        email: "",
        reason: "MISSING_NAME",
      });
      continue;
    }

    if (r.parentPhone && !PHONE_RE.test(r.parentPhone)) {
      invalidRows.push({
        row: r.rowNum,
        email: r.displayName,
        displayName: r.displayName,
        reason: "INVALID_PHONE",
      });
      continue;
    }

    if (r.studentNo) {
      if (seenStudentNos.has(r.studentNo)) {
        invalidRows.push({
          row: r.rowNum,
          email: r.studentNo,
          displayName: r.displayName,
          reason: "DUPLICATE_STUDENT_NO",
        });
        continue;
      }
      seenStudentNos.add(r.studentNo);
    }

    const isBareDup = !r.studentNo && !r.parentPhone && dupBareNameSet.has(r.displayName);
    if (isBareDup) {
      if (strategy === "skip") {
        if (seenBareNames.has(r.displayName)) {
          continue;
        }
        seenBareNames.add(r.displayName);
      } else if (strategy === "warn") {
        // Still keep in items with allowDuplicateName=false; caller/UI sees duplicateNameWarnings and blocks until confirmed.
      }
    }

    if (!r.studentNo) {
      missingStudentNoRows.push({
        row: r.rowNum,
        displayName: r.displayName,
        parentPhone: r.parentPhone || undefined,
      });
    }

    items.push({
      row: r.rowNum,
      email: "",
      displayName: r.displayName,
      studentNo: r.studentNo || undefined,
      parentPhone: r.parentPhone || undefined,
      allowDuplicateName: isBareDup && strategy === "create" ? true : undefined,
    });
  }

  return {
    items,
    invalidRows,
    duplicateNameWarnings,
    missingStudentNoRows,
    totalRows: rawParsed.length,
    headerRowIndex,
    mapping,
    headers,
    encoding: options.encoding,
  };
}

/**
 * Generates collision-free temporary student numbers for email-less roster rows
 * that are missing a student number, ensuring every imported student can claim
 * and sign in via Student ID + Class Code.
 */
export function assignTemporaryStudentNos(
  items: BatchImportStudentRowInput[],
  options?: {
    prefix?: string;
    existingStudentNos?: Iterable<string>;
  },
): { items: BatchImportStudentRowInput[]; generatedCount: number } {
  const rawPrefix = (options?.prefix ?? "TMP").trim().replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const prefix = rawPrefix || "TMP";
  const used = new Set<string>();
  if (options?.existingStudentNos) {
    for (const no of options.existingStudentNos) {
      const trimmed = no.trim();
      if (trimmed) used.add(trimmed.toUpperCase());
    }
  }
  for (const item of items) {
    const trimmed = (item.studentNo ?? "").trim();
    if (trimmed) used.add(trimmed.toUpperCase());
  }

  let seq = 1;
  let generatedCount = 0;
  const nextItems = items.map((item) => {
    const hasEmail = Boolean(item.email && item.email.trim());
    const hasStudentNo = Boolean(item.studentNo && item.studentNo.trim());
    if (hasEmail || hasStudentNo) {
      return item;
    }
    let candidate = "";
    do {
      candidate = `${prefix}${String(seq).padStart(3, "0")}`;
      seq += 1;
    } while (used.has(candidate.toUpperCase()));
    used.add(candidate.toUpperCase());
    generatedCount += 1;
    return {
      ...item,
      studentNo: candidate,
    };
  });

  return { items: nextItems, generatedCount };
}

export function parseCsvRosterText(
  rawText: string,
  options?: ParseRosterSheetOptions,
): ParsedRosterResult {
  const matrix = parseCsvMatrix(rawText);
  return parseRosterSheet(matrix, options);
}

export function parseCsvRosterBuffer(
  buffer: Uint8Array,
  options?: ParseRosterSheetOptions,
): ParsedRosterResult & { matrix: string[][] } {
  const { text, encoding } = decodeTextBufferAuto(buffer);
  const matrix = parseCsvMatrix(text);
  const parsed = parseRosterSheet(matrix, { ...options, encoding });
  return { ...parsed, matrix };
}

function columnRefToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Za-z]/g, "").toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!m) return null;
  return {
    col: columnRefToIndex(m[1]),
    row: Math.max(0, Number(m[2]) - 1),
  };
}

function parseMergeRef(ref: string): MergeRange | null {
  const parts = ref.split(":");
  if (parts.length !== 2) return null;
  const start = parseCellRef(parts[0]);
  const end = parseCellRef(parts[1]);
  if (!start || !end) return null;
  return {
    startRow: Math.min(start.row, end.row),
    endRow: Math.max(start.row, end.row),
    startCol: Math.min(start.col, end.col),
    endCol: Math.max(start.col, end.col),
  };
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

function normalizeZipTargetPath(target: string): string {
  const cleaned = target.replace(/^\/+/, "");
  if (cleaned.startsWith("xl/")) return cleaned;
  if (cleaned.startsWith("../")) return cleaned.replace(/^\.\.\//, "");
  return `xl/${cleaned}`;
}

function isAllowedXlsxZipEntry(entryName: string): boolean {
  if (!entryName || entryName.startsWith("/") || entryName.includes("\\") || entryName.includes("..")) {
    return false;
  }
  return (
    entryName === "xl/workbook.xml" ||
    entryName === "xl/_rels/workbook.xml.rels" ||
    entryName === "xl/sharedStrings.xml" ||
    /^xl\/worksheets\/[^/]+\.xml$/i.test(entryName)
  );
}

function parseWorksheetXml(
  sheetXml: string,
  sharedStrings: string[],
  parser: XMLParser,
): { rows: string[][]; mergeRanges: MergeRange[] } {
  const sheetDoc = parser.parse(sheetXml) as {
    worksheet?: {
      sheetData?: { row?: unknown };
      mergeCells?: { mergeCell?: unknown };
    };
  };

  const mergeRanges: MergeRange[] = [];
  const rawMerges = sheetDoc?.worksheet?.mergeCells?.mergeCell;
  const mergeArray = Array.isArray(rawMerges) ? rawMerges : rawMerges ? [rawMerges] : [];
  for (const m of mergeArray) {
    if (m && typeof m === "object") {
      const ref = (m as Record<string, unknown>)["@_ref"];
      if (typeof ref === "string") {
        const parsed = parseMergeRef(ref);
        if (parsed) mergeRanges.push(parsed);
      }
    }
  }

  const rawRows = sheetDoc?.worksheet?.sheetData?.row;
  const rowArray = Array.isArray(rawRows) ? rawRows : rawRows ? [rawRows] : [];

  const rowsByIndex = new Map<number, string[]>();
  let maxRowIdx = -1;
  let seqRow = 0;
  let nonEmptyCellCount = 0;

  for (const r of rowArray) {
    if (!r || typeof r !== "object") continue;
    const rowObj = r as Record<string, unknown>;
    const rowAttr = Number(rowObj["@_r"]);
    const rowIdx = Number.isInteger(rowAttr) && rowAttr > 0 ? rowAttr - 1 : seqRow;
    if (rowIdx >= MAX_XLSX_ROWS_PER_SHEET) {
      throw new Error(
        `Excel 工作表行数超过上限（最多支持 ${MAX_XLSX_ROWS_PER_SHEET} 行），请拆分后重试`,
      );
    }
    seqRow = rowIdx + 1;
    if (rowIdx > maxRowIdx) maxRowIdx = rowIdx;

    const rawCells = rowObj.c;
    const cellArray = Array.isArray(rawCells) ? rawCells : rawCells ? [rawCells] : [];
    const rowValues: string[] = rowsByIndex.get(rowIdx) ?? [];
    for (const c of cellArray) {
      if (!c || typeof c !== "object") continue;
      const cell = c as Record<string, unknown>;
      const ref = typeof cell["@_r"] === "string" ? cell["@_r"] : "";
      const cellPos = ref ? parseCellRef(ref) : null;
      if (cellPos && cellPos.row >= MAX_XLSX_ROWS_PER_SHEET) {
        throw new Error(
          `Excel 工作表行坐标超过上限（最多支持 ${MAX_XLSX_ROWS_PER_SHEET} 行），请拆分后重试`,
        );
      }
      const colIdx = cellPos ? cellPos.col : ref ? columnRefToIndex(ref) : rowValues.length;
      if (colIdx >= MAX_XLSX_COLS_PER_SHEET) {
        throw new Error(
          `Excel 工作表列数超过上限（最多支持 ${MAX_XLSX_COLS_PER_SHEET} 列），请精简后重试`,
        );
      }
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
      const trimmed = value.trim();
      if (trimmed !== "") {
        nonEmptyCellCount += 1;
        if (nonEmptyCellCount > MAX_XLSX_CELLS_PER_SHEET) {
          throw new Error(
            `Excel 工作表非空单元格数量超过上限（最多支持 ${MAX_XLSX_CELLS_PER_SHEET} 个），请拆分后重试`,
          );
        }
      }
      while (rowValues.length <= colIdx) rowValues.push("");
      rowValues[colIdx] = trimmed;
    }
    rowsByIndex.set(rowIdx, rowValues);
  }

  const matrix: string[][] = [];
  for (let i = 0; i <= maxRowIdx; i++) {
    matrix.push(rowsByIndex.get(i) ?? []);
  }
  // Trim trailing completely empty rows while preserving top row indices for accurate mergeRanges & row numbers
  while (matrix.length > 0 && matrix[matrix.length - 1].every((c) => !c)) {
    matrix.pop();
  }

  return { rows: matrix, mergeRanges };
}

/**
 * Zero-new-dependency multi-sheet .xlsx parser powered by existing fflate + fast-xml-parser.
 * Reads xl/workbook.xml + xl/_rels/workbook.xml.rels + xl/sharedStrings.xml + mergeCells.
 */
export function parseWorkbookFromXlsxBuffer(buffer: Uint8Array): ParsedWorkbook {
  const maxFileMb = Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024));
  const maxSingleEntryMb = Math.round(MAX_XLSX_SINGLE_ENTRY_UNCOMPRESSED_BYTES / (1024 * 1024));
  const maxTotalUncompressedMb = Math.round(MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES / (1024 * 1024));

  if (buffer.byteLength > MAX_IMPORT_FILE_BYTES) {
    throw new Error(`导入文件超过大小上限（最大 ${maxFileMb} MB），请拆分或精简后重试`);
  }

  let zipEntries = 0;
  let declaredUncompressedBytes = 0;
  const files = unzipSync(buffer, {
    filter(entry) {
      zipEntries += 1;
      if (zipEntries > MAX_XLSX_ZIP_ENTRIES) {
        throw new Error(
          `Excel 文件包含过多压缩条目（超过 ${MAX_XLSX_ZIP_ENTRIES} 个上限），已拒绝解析`,
        );
      }
      if (!isAllowedXlsxZipEntry(entry.name)) {
        return false;
      }
      const entrySize = entry.originalSize ?? 0;
      if (entrySize > MAX_XLSX_SINGLE_ENTRY_UNCOMPRESSED_BYTES) {
        throw new Error(
          `Excel 文件单个条目解压体积超限（最大 ${maxSingleEntryMb} MB），已拒绝解析`,
        );
      }
      declaredUncompressedBytes += entrySize;
      if (declaredUncompressedBytes > MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error(
          `Excel 文件解压后总体积超限（最大 ${maxTotalUncompressedMb} MB），已拒绝解析`,
        );
      }
      return true;
    },
  });

  let actualUncompressedBytes = 0;
  for (const data of Object.values(files)) {
    if (data.byteLength > MAX_XLSX_SINGLE_ENTRY_UNCOMPRESSED_BYTES) {
      throw new Error(
        `Excel 文件单个条目实际解压体积超限（最大 ${maxSingleEntryMb} MB），已拒绝解析`,
      );
    }
    actualUncompressedBytes += data.byteLength;
    if (actualUncompressedBytes > MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error(
        `Excel 文件实际解压总体积超限（最大 ${maxTotalUncompressedMb} MB），已拒绝解析`,
      );
    }
  }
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

  // 2. Parse workbook relationships (rId -> target path)
  const relMap = new Map<string, string>();
  const relsFile = files["xl/_rels/workbook.xml.rels"];
  if (relsFile) {
    const relsDoc = parser.parse(decoder.decode(relsFile)) as {
      Relationships?: { Relationship?: unknown };
    };
    const rawRels = relsDoc?.Relationships?.Relationship;
    const relList = Array.isArray(rawRels) ? rawRels : rawRels ? [rawRels] : [];
    for (const rel of relList) {
      if (!rel || typeof rel !== "object") continue;
      const rObj = rel as Record<string, unknown>;
      const id = typeof rObj["@_Id"] === "string" ? rObj["@_Id"] : "";
      const target = typeof rObj["@_Target"] === "string" ? rObj["@_Target"] : "";
      if (id && target) {
        relMap.set(id, normalizeZipTargetPath(target));
      }
    }
  }

  // 3. Parse workbook.xml sheet metadata
  const sheetDefs: Array<{ name: string; path: string }> = [];
  const wbFile = files["xl/workbook.xml"];
  if (wbFile) {
    const wbDoc = parser.parse(decoder.decode(wbFile)) as {
      workbook?: { sheets?: { sheet?: unknown } };
    };
    const rawSheets = wbDoc?.workbook?.sheets?.sheet;
    const sheetList = Array.isArray(rawSheets) ? rawSheets : rawSheets ? [rawSheets] : [];
    sheetList.forEach((s, idx) => {
      if (!s || typeof s !== "object") return;
      const sObj = s as Record<string, unknown>;
      const name = typeof sObj["@_name"] === "string" ? sObj["@_name"] : `Sheet${idx + 1}`;
      const rId =
        typeof sObj["@_r:id"] === "string"
          ? sObj["@_r:id"]
          : typeof sObj["@_id"] === "string"
            ? sObj["@_id"]
            : "";
      const path = (rId && relMap.get(rId)) || `xl/worksheets/sheet${idx + 1}.xml`;
      if (files[path]) {
        sheetDefs.push({ name, path });
      }
    });
  }

  // Fallback when workbook.xml is missing (e.g. minimal synthetic .xlsx zips)
  if (sheetDefs.length === 0) {
    const worksheetKeys = Object.keys(files)
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    worksheetKeys.forEach((path, idx) => {
      sheetDefs.push({ name: `Sheet${idx + 1}`, path });
    });
  }

  if (sheetDefs.length > MAX_XLSX_SHEETS) {
    throw new Error(`Excel 工作表数量超过上限（最多支持 ${MAX_XLSX_SHEETS} 个工作表），请精简后重试`);
  }

  const sheets: ParsedWorkbookSheet[] = sheetDefs.map((def) => {
    const { rows, mergeRanges } = parseWorksheetXml(decoder.decode(files[def.path]), sharedStrings, parser);
    return {
      name: def.name,
      path: def.path,
      rows,
      mergeRanges,
    };
  });

  return { sheets, encoding: "utf-8" };
}

/**
 * Backward-compatible single-call .xlsx roster parser (defaults to first sheet).
 */
export function parseXlsxRosterBuffer(
  buffer: Uint8Array,
  sheetIndex = 0,
  options?: ParseRosterSheetOptions,
): ParsedRosterResult {
  const wb = parseWorkbookFromXlsxBuffer(buffer);
  const sheet = wb.sheets[sheetIndex] ?? wb.sheets[0];
  if (!sheet) {
    return {
      items: [],
      invalidRows: [],
      duplicateNameWarnings: [],
      missingStudentNoRows: [],
      totalRows: 0,
      headerRowIndex: -1,
      mapping: { nameCol: -1, studentNoCol: -1, parentPhoneCol: -1, emailCol: -1 },
      headers: [],
    };
  }
  return parseRosterSheet(sheet.rows, {
    ...options,
    mergeRanges: sheet.mergeRanges,
    encoding: "utf-8",
  });
}

export const MAX_TEACHER_CSV_IMPORT_ROWS = 200;

function escapeRfc4180CsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Escapes a single CSV cell for spreadsheet export: neutralizes leading formula
 * triggers (=, +, -, @, \t, \r — including after leading whitespace) with a
 * single quote prefix, then applies RFC 4180 quoting.
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? "" : String(value);
  const neutralized =
    CSV_FORMULA_PREFIX_RE.test(str) || CSV_FORMULA_PREFIX_RE.test(str.trimStart())
      ? `'${str}`
      : str;
  return escapeRfc4180CsvCell(neutralized);
}

/**
 * Generates a UTF-8 BOM CSV template for student roster batch import.
 */
export function buildStudentRosterCsvTemplate(): string {
  return [
    "\uFEFF姓名,学号,家长手机号,邮箱",
    "林星辰,20250901,13800138001,",
    "周子墨,20250902,13800138002,",
    "陈雨桐,20250903,,chen.yutong@school.edu.cn",
  ].join("\n");
}

export function formatRosterRowErrorReason(reason: ParsedRosterRowError["reason"]): string {
  switch (reason) {
    case "INVALID_EMAIL":
      return "邮箱格式无效";
    case "DUPLICATE_EMAIL":
      return "邮箱重复";
    case "MISSING_NAME":
      return "缺少学生姓名";
    case "INVALID_PHONE":
      return "家长手机号格式无效";
    case "DUPLICATE_STUDENT_NO":
      return "学号重复";
    case "DUPLICATE_NAME_CONFIRM_REQUIRED":
      return "重名需确认";
    default:
      return reason;
  }
}

/**
 * Serializes invalid student roster rows into a UTF-8 BOM RFC 4180 CSV file
 * containing row numbers and localized error reasons for fix-and-reupload.
 */
export function buildStudentImportErrorsCsv(invalidRows: ParsedRosterRowError[]): string {
  const lines = ["\uFEFF行号,姓名,邮箱或学号,错误原因"];
  for (const row of invalidRows) {
    lines.push(
      [
        escapeCsvCell(row.row),
        escapeCsvCell(row.displayName ?? ""),
        escapeCsvCell(row.email ?? ""),
        escapeCsvCell(formatRosterRowErrorReason(row.reason)),
      ].join(","),
    );
  }
  return lines.join("\n");
}

export interface TeacherColumnMapping {
  nameCol: number;
  emailCol: number;
  employeeNoCol: number;
  subjectsCol: number;
  phoneCol: number;
  nameEnCol: number;
}

function classifyTeacherHeaderCell(cell: string): keyof TeacherColumnMapping | null {
  const lower = cell.trim().toLowerCase().replace(/\s+/g, "");
  if (!lower) return null;
  if (
    lower.includes("英文名") ||
    lower === "nameen" ||
    lower === "displaynameen" ||
    lower === "display_name_en" ||
    lower.includes("englishname")
  ) {
    return "nameEnCol";
  }
  if (
    lower.includes("邮箱") ||
    lower.includes("邮件") ||
    lower.includes("email") ||
    lower.includes("e-mail")
  ) {
    return "emailCol";
  }
  if (
    lower.includes("工号") ||
    lower.includes("employeeno") ||
    lower.includes("employee_no") ||
    lower.includes("staffno") ||
    lower.includes("staff_no")
  ) {
    return "employeeNoCol";
  }
  if (
    lower.includes("学科") ||
    lower.includes("科目") ||
    lower.includes("任教") ||
    lower.includes("subject")
  ) {
    return "subjectsCol";
  }
  if (
    lower.includes("手机") ||
    lower.includes("电话") ||
    lower.includes("联系") ||
    lower.includes("phone") ||
    lower.includes("mobile") ||
    lower.includes("tel")
  ) {
    return "phoneCol";
  }
  if (
    lower === "name" ||
    lower === "teacher" ||
    lower === "displayname" ||
    lower === "display_name" ||
    lower === "教师" ||
    lower.includes("姓名") ||
    lower.includes("教师名称")
  ) {
    return "nameCol";
  }
  return null;
}

/**
 * Scans the first 10 rows of a teacher/staff spreadsheet to infer header row
 * and column mapping compatible with backend `mapTeacherCSVHeaders`.
 */
export function inferTeacherHeaderAndMapping(
  rows: string[][],
  mergeRanges: MergeRange[] = [],
): { headerRowIndex: number; mapping: TeacherColumnMapping; headers: string[] } {
  const scanLimit = Math.min(rows.length, 10);
  let bestRowIdx = -1;
  let bestScore = 0;
  let bestMapping: TeacherColumnMapping = {
    nameCol: -1,
    emailCol: -1,
    employeeNoCol: -1,
    subjectsCol: -1,
    phoneCol: -1,
    nameEnCol: -1,
  };

  for (let r = 0; r < scanLimit; r++) {
    const row = rows[r];
    if (!row || row.every((c) => !c.trim())) continue;
    if (isMergedBannerRow(r, row, mergeRanges)) continue;

    const mapping: TeacherColumnMapping = {
      nameCol: -1,
      emailCol: -1,
      employeeNoCol: -1,
      subjectsCol: -1,
      phoneCol: -1,
      nameEnCol: -1,
    };
    let score = 0;
    row.forEach((cell, idx) => {
      const kind = classifyTeacherHeaderCell(cell);
      if (kind && mapping[kind] === -1) {
        mapping[kind] = idx;
        score += kind === "nameCol" || kind === "emailCol" ? 3 : 2;
      }
    });
    if (score > bestScore) {
      bestScore = score;
      bestRowIdx = r;
      bestMapping = mapping;
    }
  }

  if (bestRowIdx >= 0) {
    return {
      headerRowIndex: bestRowIdx,
      mapping: bestMapping,
      headers: rows[bestRowIdx] ?? [],
    };
  }

  return {
    headerRowIndex: -1,
    mapping: bestMapping,
    headers: rows[0] ?? [],
  };
}

/**
 * Converts a 2D spreadsheet matrix + column mapping into standard CSV text
 * whose first row matches backend `mapTeacherCSVHeaders` (`姓名,邮箱,工号,任教学科,手机号,英文名`).
 */
export function buildTeacherCsvFromSheet(
  rows: string[][],
  options: {
    headerRowIndex: number;
    mapping: TeacherColumnMapping;
  },
): {
  csvText: string;
  dataRowCount: number;
  exceedsLimit: boolean;
} {
  const { headerRowIndex, mapping } = options;
  const startIdx = headerRowIndex >= 0 ? headerRowIndex + 1 : 0;
  const lines: string[] = ["姓名,邮箱,工号,任教学科,手机号,英文名"];
  let dataRowCount = 0;

  for (let i = startIdx; i < rows.length; i++) {
    const cols = rows[i] ?? [];
    if (cols.every((c) => !c.trim())) continue;
    const name = mapping.nameCol >= 0 ? (cols[mapping.nameCol] ?? "").trim() : "";
    const email = mapping.emailCol >= 0 ? (cols[mapping.emailCol] ?? "").trim() : "";
    const employeeNo = mapping.employeeNoCol >= 0 ? (cols[mapping.employeeNoCol] ?? "").trim() : "";
    const subjects = mapping.subjectsCol >= 0 ? (cols[mapping.subjectsCol] ?? "").trim() : "";
    const phone = mapping.phoneCol >= 0 ? (cols[mapping.phoneCol] ?? "").trim() : "";
    const nameEn = mapping.nameEnCol >= 0 ? (cols[mapping.nameEnCol] ?? "").trim() : "";

    if (!name && !email && !employeeNo && !subjects && !phone && !nameEn) {
      continue;
    }

    lines.push(
      [
        escapeRfc4180CsvCell(name),
        escapeRfc4180CsvCell(email),
        escapeRfc4180CsvCell(employeeNo),
        escapeRfc4180CsvCell(subjects),
        escapeRfc4180CsvCell(phone),
        escapeRfc4180CsvCell(nameEn),
      ].join(","),
    );
    dataRowCount += 1;
  }

  return {
    csvText: lines.join("\n"),
    dataRowCount,
    exceedsLimit: dataRowCount > MAX_TEACHER_CSV_IMPORT_ROWS,
  };
}

/**
 * Counts non-blank data rows (excluding the first header row) in a CSV text payload.
 */
export function countCsvDataRows(csvText: string): number {
  if (!csvText.trim()) return 0;
  const matrix = parseCsvMatrix(csvText);
  return Math.max(0, matrix.length - 1);
}

export interface TeacherImportErrorRowInput {
  rowNumber: number;
  displayName: string;
  email: string;
  employeeNo?: string;
  status: "valid" | "created" | "duplicate" | "invalid";
  reason?: string;
}

/**
 * Serializes invalid and duplicate teacher import result rows into a UTF-8 BOM
 * RFC 4180 CSV file for correction and re-upload.
 */
export function buildTeacherImportErrorsCsv(rows: TeacherImportErrorRowInput[]): string {
  const lines = ["\uFEFF行号,姓名,邮箱,工号,状态,失败原因"];
  for (const row of rows) {
    if (row.status !== "invalid" && row.status !== "duplicate") continue;
    const statusLabel = row.status === "duplicate" ? "重复跳过" : "格式异常";
    lines.push(
      [
        escapeCsvCell(row.rowNumber),
        escapeCsvCell(row.displayName),
        escapeCsvCell(row.email),
        escapeCsvCell(row.employeeNo ?? ""),
        escapeCsvCell(statusLabel),
        escapeCsvCell(row.reason ?? ""),
      ].join(","),
    );
  }
  return lines.join("\n");
}

