import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import {
  MAX_IMPORT_FILE_BYTES,
  MAX_TEACHER_CSV_IMPORT_ROWS,
  MAX_XLSX_COLS_PER_SHEET,
  MAX_XLSX_ROWS_PER_SHEET,
  MAX_XLSX_SHEETS,
  MAX_XLSX_SINGLE_ENTRY_UNCOMPRESSED_BYTES,
  MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES,
  MAX_XLSX_ZIP_ENTRIES,
  buildStudentImportErrorsCsv,
  buildStudentRosterCsvTemplate,
  buildTeacherCsvFromSheet,
  buildTeacherImportErrorsCsv,
  countCsvDataRows,
  decodeTextBufferAuto,
  escapeCsvCell,
  formatRosterRowErrorReason,
  inferTeacherHeaderAndMapping,
  isLegacyXlsFile,
  parseCsvRosterText,
  parseRosterSheet,
  parseWorkbookFromXlsxBuffer,
} from "../src/client/lib/roster-import";
import { buildParentLinksCsv } from "../src/client/lib/invite-codes";
import { parseTimetableXlsxWorkbook } from "../src/client/lib/timetable-import";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function buildMultiSheetXlsxBuffer(): Uint8Array {
  // Shared strings table
  const sharedStrings = [
    "2026学年高一花名册",
    "姓名",
    "学号",
    "家长手机号",
    "邮箱",
    "林星辰",
    "20260101",
    "13800138001",
    "周子墨",
    "20260102",
    "invalid-email@",
    "2026教职工导入表",
    "教师姓名",
    "电子邮箱",
    "教师工号",
    "任教学科",
    "联系电话",
    "英文名",
    "张敏",
    "zhang.min@school.edu.cn",
    "T2026001",
    "数学;物理",
    "13900139001",
    "Min Zhang",
    "李婷",
    "li.ting@school.edu.cn",
    "T2026002",
    "语文",
    "13900139002",
    "Ting Li",
  ];

  const sstXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    sharedStrings.map((s) => `<si><t>${s}</t></si>`).join("") +
    `</sst>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="学生花名册" sheetId="1" r:id="rId1"/>
    <sheet name="教职工名册" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>`;

  // Sheet 1: Row 1 merged title banner, Row 2 headers, Row 3 valid student, Row 4 invalid email
  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c></row>
    <row r="2">
      <c r="A2" t="s"><v>1</v></c>
      <c r="B2" t="s"><v>2</v></c>
      <c r="C2" t="s"><v>3</v></c>
      <c r="D2" t="s"><v>4</v></c>
    </row>
    <row r="3">
      <c r="A3" t="s"><v>5</v></c>
      <c r="B3" t="s"><v>6</v></c>
      <c r="C3" t="s"><v>7</v></c>
    </row>
    <row r="4">
      <c r="A4" t="s"><v>8</v></c>
      <c r="B4" t="s"><v>9</v></c>
      <c r="D4" t="s"><v>10</v></c>
    </row>
  </sheetData>
  <mergeCells count="1"><mergeCell ref="A1:D1"/></mergeCells>
</worksheet>`;

  // Sheet 2: Row 1 merged banner, Row 2 teacher headers, Row 3-4 teacher rows
  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>11</v></c></row>
    <row r="2">
      <c r="A2" t="s"><v>12</v></c>
      <c r="B2" t="s"><v>13</v></c>
      <c r="C2" t="s"><v>14</v></c>
      <c r="D2" t="s"><v>15</v></c>
      <c r="E2" t="s"><v>16</v></c>
      <c r="F2" t="s"><v>17</v></c>
    </row>
    <row r="3">
      <c r="A3" t="s"><v>18</v></c>
      <c r="B3" t="s"><v>19</v></c>
      <c r="C3" t="s"><v>20</v></c>
      <c r="D3" t="s"><v>21</v></c>
      <c r="E3" t="s"><v>22</v></c>
      <c r="F3" t="s"><v>23</v></c>
    </row>
    <row r="4">
      <c r="A4" t="s"><v>24</v></c>
      <c r="B4" t="s"><v>25</v></c>
      <c r="C4" t="s"><v>26</v></c>
      <c r="D4" t="s"><v>27</v></c>
      <c r="E4" t="s"><v>28</v></c>
      <c r="F4" t="s"><v>29</v></c>
    </row>
  </sheetData>
  <mergeCells count="1"><mergeCell ref="A1:F1"/></mergeCells>
</worksheet>`;

  return zipSync({
    "xl/workbook.xml": strToU8(workbookXml),
    "xl/_rels/workbook.xml.rels": strToU8(relsXml),
    "xl/sharedStrings.xml": strToU8(sstXml),
    "xl/worksheets/sheet1.xml": strToU8(sheet1Xml),
    "xl/worksheets/sheet2.xml": strToU8(sheet2Xml),
  });
}

describe("师生批量导入 Excel 解析、模板下载与异常行导出", () => {
  describe("1. 学生花名册标准 CSV 模板生成", () => {
    it("输出带 UTF-8 BOM 的标准表头与示例行，且可被 parseCsvRosterText 完整解析", () => {
      const tpl = buildStudentRosterCsvTemplate();
      expect(tpl.startsWith("\uFEFF")).toBe(true);
      expect(tpl).toContain("姓名,学号,家长手机号,邮箱");
      const parsed = parseCsvRosterText(tpl);
      expect(parsed.invalidRows).toHaveLength(0);
      expect(parsed.items.length).toBeGreaterThanOrEqual(3);
      expect(parsed.items[0]).toMatchObject({
        displayName: "林星辰",
        studentNo: "20250901",
        parentPhone: "13800138001",
      });
    });
  });

  describe("2. 多工作表 .xlsx 解析与合并单元格标题行跳过", () => {
    it("正确解析多工作表 .xlsx，自动跳过合并标题行并分别解析学生与教职工工作表", () => {
      const buf = buildMultiSheetXlsxBuffer();
      const wb = parseWorkbookFromXlsxBuffer(buf);

      expect(wb.sheets).toHaveLength(2);
      expect(wb.sheets[0].name).toBe("学生花名册");
      expect(wb.sheets[1].name).toBe("教职工名册");

      // 学生工作表：跳过第 1 行合并标题，识别第 2 行为表头
      const studentSheet = wb.sheets[0];
      const studentParsed = parseRosterSheet(studentSheet.rows, {
        mergeRanges: studentSheet.mergeRanges,
      });
      expect(studentParsed.headerRowIndex).toBe(1);
      expect(studentParsed.items).toHaveLength(1);
      expect(studentParsed.items[0]).toMatchObject({
        displayName: "林星辰",
        studentNo: "20260101",
        parentPhone: "13800138001",
      });
      expect(studentParsed.invalidRows).toHaveLength(1);
      expect(studentParsed.invalidRows[0]).toMatchObject({
        row: 4,
        displayName: "周子墨",
        email: "invalid-email@",
        reason: "INVALID_EMAIL",
      });

      // 教职工工作表：自动推断表头并转换为后端标准 CSV
      const staffSheet = wb.sheets[1];
      const inferred = inferTeacherHeaderAndMapping(staffSheet.rows, staffSheet.mergeRanges);
      expect(inferred.headerRowIndex).toBe(1);
      expect(inferred.mapping).toEqual({
        nameCol: 0,
        emailCol: 1,
        employeeNoCol: 2,
        subjectsCol: 3,
        phoneCol: 4,
        nameEnCol: 5,
      });

      const converted = buildTeacherCsvFromSheet(staffSheet.rows, {
        headerRowIndex: inferred.headerRowIndex,
        mapping: inferred.mapping,
      });
      expect(converted.dataRowCount).toBe(2);
      expect(converted.exceedsLimit).toBe(false);
      const lines = converted.csvText.split("\n");
      expect(lines[0]).toBe("姓名,邮箱,工号,任教学科,手机号,英文名");
      expect(lines[1]).toBe("张敏,zhang.min@school.edu.cn,T2026001,数学;物理,13900139001,Min Zhang");
      expect(lines[2]).toBe("李婷,li.ting@school.edu.cn,T2026002,语文,13900139002,Ting Li");
    });
  });

  describe("3. GB18030 编码自动回退与旧版 .xls 拦截", () => {
    it("decodeTextBufferAuto 自动识别 GB18030 编码中文 CSV 与 UTF-8 BOM CSV", () => {
      // "姓名,学号\n林星辰,202601" 的 GB18030 字节序列
      // 姓: D0 D5, 名: C3 FB, 学: D1 A7, 号: BA C5
      const gbBytes = new Uint8Array([
        0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0xd1, 0xa7, 0xba, 0xc5, 0x0a,
        0x41, 0x6c, 0x69, 0x63, 0x65, 0x2c, 0x32, 0x30, 0x32, 0x36,
      ]);
      const decodedGb = decodeTextBufferAuto(gbBytes);
      expect(decodedGb.encoding).toBe("gb18030");
      expect(decodedGb.text).toBe("姓名,学号\nAlice,2026");

      const utf8BomBytes = new Uint8Array([
        0xef, 0xbb, 0xbf,
        ...new TextEncoder().encode("姓名,学号\n林星辰,202601"),
      ]);
      const decodedUtf8 = decodeTextBufferAuto(utf8BomBytes);
      expect(decodedUtf8.encoding).toBe("utf-8");
      expect(decodedUtf8.text).toBe("姓名,学号\n林星辰,202601");
    });

    it("isLegacyXlsFile 准确拦截旧版 .xls 文件并放行 .xlsx / .csv", () => {
      expect(isLegacyXlsFile("花名册.xls")).toBe(true);
      expect(isLegacyXlsFile("ROSTER.XLS")).toBe(true);
      expect(isLegacyXlsFile("花名册.xlsx")).toBe(false);
      expect(isLegacyXlsFile("花名册.csv")).toBe(false);
    });
  });

  describe("4. 手动列映射覆盖与教职工 200 行单批上限检测", () => {
    it("支持通过手动列映射覆盖非标准表头列序", () => {
      const customRows = [
        ["自定义列1", "自定义列2", "自定义列3"],
        ["2026099", "王明", "13800138999"],
      ];
      const parsed = parseRosterSheet(customRows, {
        headerRowIndex: 0,
        mapping: {
          nameCol: 1,
          studentNoCol: 0,
          parentPhoneCol: 2,
          emailCol: -1,
        },
      });
      expect(parsed.items).toHaveLength(1);
      expect(parsed.items[0]).toMatchObject({
        displayName: "王明",
        studentNo: "2026099",
        parentPhone: "13800138999",
      });
    });

    it("检测教职工数据超过 200 行上限并正确计数", () => {
      const rows: string[][] = [["姓名", "邮箱"]];
      for (let i = 1; i <= MAX_TEACHER_CSV_IMPORT_ROWS + 1; i++) {
        rows.push([`教师${i}`, `t${i}@school.edu.cn`]);
      }
      const res = buildTeacherCsvFromSheet(rows, {
        headerRowIndex: 0,
        mapping: {
          nameCol: 0,
          emailCol: 1,
          employeeNoCol: -1,
          subjectsCol: -1,
          phoneCol: -1,
          nameEnCol: -1,
        },
      });
      expect(res.dataRowCount).toBe(MAX_TEACHER_CSV_IMPORT_ROWS + 1);
      expect(res.exceedsLimit).toBe(true);
      expect(countCsvDataRows(res.csvText)).toBe(MAX_TEACHER_CSV_IMPORT_ROWS + 1);
    });
  });

  describe("5. 学生与教职工异常行 CSV 导出（UTF-8 BOM 与 RFC 4180 转义）", () => {
    it("escapeCsvCell 正确转义逗号、双引号与换行", () => {
      expect(escapeCsvCell("普通文本")).toBe("普通文本");
      expect(escapeCsvCell("张,三")).toBe('"张,三"');
      expect(escapeCsvCell('称呼"老王"')).toBe('"称呼""老王"""');
      expect(escapeCsvCell("第一行\n第二行")).toBe('"第一行\n第二行"');
    });

    it("buildStudentImportErrorsCsv 导出带 UTF-8 BOM、行号、中文原因与 RFC 4180 转义", () => {
      const csv = buildStudentImportErrorsCsv([
        {
          row: 4,
          displayName: '周,子"墨"',
          email: "bad@email",
          reason: "INVALID_EMAIL",
        },
        {
          row: 6,
          displayName: "陈雨桐",
          email: "20260101",
          reason: "DUPLICATE_STUDENT_NO",
        },
      ]);
      expect(csv.startsWith("\uFEFF")).toBe(true);
      const lines = csv.replace(/^\uFEFF/, "").split("\n");
      expect(lines[0]).toBe("行号,姓名,邮箱或学号,错误原因");
      expect(lines[1]).toBe(`4,"周,子""墨""",bad@email,${formatRosterRowErrorReason("INVALID_EMAIL")}`);
      expect(lines[2]).toBe(`6,陈雨桐,20260101,${formatRosterRowErrorReason("DUPLICATE_STUDENT_NO")}`);
    });

    it("buildTeacherImportErrorsCsv 仅导出异常与重复行并正确转义逗号与双引号", () => {
      const csv = buildTeacherImportErrorsCsv([
        {
          rowNumber: 2,
          displayName: "张敏",
          email: "zhang.min@school.edu.cn",
          employeeNo: "T001",
          status: "valid",
        },
        {
          rowNumber: 3,
          displayName: '李, "四"',
          email: "invalid-mail",
          employeeNo: "T002",
          status: "invalid",
          reason: "邮箱格式无效, 需包含@",
        },
        {
          rowNumber: 4,
          displayName: "王五",
          email: "dup@school.edu.cn",
          employeeNo: "T003",
          status: "duplicate",
          reason: "邮箱已存在",
        },
      ]);
      expect(csv.startsWith("\uFEFF")).toBe(true);
      const lines = csv.replace(/^\uFEFF/, "").split("\n");
      expect(lines).toHaveLength(3);
      expect(lines[0]).toBe("行号,姓名,邮箱,工号,状态,失败原因");
      expect(lines[1]).toBe('3,"李, ""四""",invalid-mail,T002,格式异常,"邮箱格式无效, 需包含@"');
      expect(lines[2]).toBe("4,王五,dup@school.edu.cn,T003,重复跳过,邮箱已存在");
    });
  });

  describe("6. 前端弹窗组件契约校验", () => {
    it("TeacherClassesView 接入 .xlsx/.csv 上传、模板下载、列映射与异常行导出，并保留既有粘贴与临时学号兜底", () => {
      const src = readClient("features/teacher/TeacherClassesView.tsx");
      expect(src).toContain('accept=".xlsx,.csv,.tsv,.txt"');
      expect(src).toContain("parseWorkbookFromXlsxBuffer");
      expect(src).toContain("decodeTextBufferAuto");
      expect(src).toContain("isLegacyXlsFile");
      expect(src).toContain("parseRosterSheet");
      expect(src).toContain("parseCsvRosterText");
      expect(src).toContain("buildStudentRosterCsvTemplate");
      expect(src).toContain("buildStudentImportErrorsCsv");
      expect(src).toContain('data-testid="roster-download-template-btn"');
      expect(src).toContain('data-testid="roster-import-file-input"');
      expect(src).toContain('data-testid="roster-invalid-rows-alert"');
      expect(src).toContain('data-testid="roster-export-invalid-btn"');
    });

    it("SchoolStaffManagementPanel 接入 .xlsx/.csv 上传、自动解码、列映射、200 行超限预警与异常行导出", () => {
      const src = readClient("features/teacher/SchoolStaffManagementPanel.tsx");
      expect(src).toContain('accept=".xlsx,.csv,.tsv,.txt"');
      expect(src).toContain("parseWorkbookFromXlsxBuffer");
      expect(src).toContain("decodeTextBufferAuto");
      expect(src).toContain("isLegacyXlsFile");
      expect(src).toContain("inferTeacherHeaderAndMapping");
      expect(src).toContain("buildTeacherCsvFromSheet");
      expect(src).toContain("buildTeacherImportErrorsCsv");
      expect(src).toContain("MAX_TEACHER_CSV_IMPORT_ROWS");
      expect(src).toContain("MAX_IMPORT_FILE_BYTES");
      expect(src).toContain('data-testid="staff-import-file-input"');
      expect(src).toContain('data-testid="staff-import-row-limit-alert"');
      expect(src).toContain('data-testid="staff-export-errors-btn"');
    });

    it("三个前端文件上传入口均在读取 arrayBuffer 前校验 file.size <= MAX_IMPORT_FILE_BYTES", () => {
      const targets = [
        "features/teacher/TeacherClassesView.tsx",
        "features/teacher/SchoolStaffManagementPanel.tsx",
        "features/teacher/TeacherAttendanceTimetableView.tsx",
      ];
      for (const relPath of targets) {
        const src = readClient(relPath);
        const sizeCheckIdx = src.indexOf("file.size > MAX_IMPORT_FILE_BYTES");
        const arrayBufIdx = src.indexOf("file.arrayBuffer()");
        expect(sizeCheckIdx).toBeGreaterThan(-1);
        expect(arrayBufIdx).toBeGreaterThan(sizeCheckIdx);
      }
    });
  });

  describe("7. CSV 公式注入中和与 +86 手机号二次导入兼容性", () => {
    it("escapeCsvCell 中和 = + - @ \\t \\r 及前导空白+公式符号并保留 RFC 4180 转义", () => {
      expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
      expect(escapeCsvCell("+8613800138001")).toBe("'+8613800138001");
      expect(escapeCsvCell("-2+3")).toBe("'-2+3");
      expect(escapeCsvCell("@SUM(1,2)")).toBe("\"'@SUM(1,2)\"");
      expect(escapeCsvCell("\t=1+1")).toBe("'\t=1+1");
      expect(escapeCsvCell("\r=1+1")).toBe("\"'\\r=1+1\"".replace("\\r", "\r"));
      expect(escapeCsvCell("   =CMD|' /C calc'!A0")).toBe("'   =CMD|' /C calc'!A0");
      expect(escapeCsvCell("  +1+1")).toBe("'  +1+1");
      expect(escapeCsvCell("  -10")).toBe("'  -10");
      expect(escapeCsvCell("  @IMPORTXML(\"http://x\")")).toBe("\"'  @IMPORTXML(\"\"http://x\"\")\"");
    });

    it("学生与教职工异常行 CSV 以及家长绑定码 CSV 均中和前导空白公式载荷", () => {
      const studentCsv = buildStudentImportErrorsCsv([
        {
          row: 2,
          displayName: "  =HYPERLINK(\"http://evil\",\"click\")",
          email: "+1+1@bad",
          reason: "INVALID_EMAIL",
        },
      ]);
      const studentLine = studentCsv.replace(/^\uFEFF/, "").split("\n")[1];
      expect(studentLine).toContain("\"'  =HYPERLINK(\"\"http://evil\"\",\"\"click\"\")\"");
      expect(studentLine).toContain("'+1+1@bad");

      const teacherCsv = buildTeacherImportErrorsCsv([
        {
          rowNumber: 3,
          displayName: " =1+1",
          email: "@bad-email",
          employeeNo: "-T001",
          status: "invalid",
          reason: "\t恶意原因",
        },
      ]);
      const teacherLine = teacherCsv.replace(/^\uFEFF/, "").split("\n")[1];
      expect(teacherLine).toBe("3,' =1+1,'@bad-email,'-T001,格式异常,'\t恶意原因");

      const parentCsv = buildParentLinksCsv(
        [
          {
            studentId: "stu_formula",
            displayName: "   =CMD|' /C calc'!A0",
            displayNameEn: "Test",
            code: "FAM1234",
            maxUses: 2,
            useCount: 0,
            remainingUses: 2,
            expiresAt: "2027-01-01T00:00:00Z",
            reused: false,
          },
        ],
        { stu_formula: "-2026001" },
        "https://eduos.example.com",
      );
      expect(parentCsv).toContain("'   =CMD|' /C calc'!A0,'-2026001,FAM1234");
    });

    it("带 +86 前缀手机号经 escapeCsvCell 中和导出后可兼容二次导入", () => {
      const neutralizedPhone = escapeCsvCell("+8613800138001");
      expect(neutralizedPhone).toBe("'+8613800138001");
      const neutralizedStudentNo = escapeCsvCell("-202601");
      expect(neutralizedStudentNo).toBe("'-202601");

      const reuploadCsv = [
        "姓名,学号,家长手机号",
        `林星辰,${neutralizedStudentNo},${neutralizedPhone}`,
        "周子墨,202602,+86 139-0013-9002",
      ].join("\n");

      const parsed = parseCsvRosterText(reuploadCsv);
      expect(parsed.invalidRows).toHaveLength(0);
      expect(parsed.items).toHaveLength(2);
      expect(parsed.items[0]).toMatchObject({
        displayName: "林星辰",
        studentNo: "-202601",
        parentPhone: "+8613800138001",
      });
      expect(parsed.items[1]).toMatchObject({
        displayName: "周子墨",
        studentNo: "202602",
        parentPhone: "+86 139-0013-9002",
      });

      // 教职工 .xlsx -> 后端 CSV 转换不破坏合法 +86 手机号
      const teacherCsv = buildTeacherCsvFromSheet(
        [
          ["姓名", "邮箱", "手机号"],
          ["张敏", "zhang@school.edu.cn", "+8613900139001"],
        ],
        {
          headerRowIndex: 0,
          mapping: {
            nameCol: 0,
            emailCol: 1,
            employeeNoCol: -1,
            subjectsCol: -1,
            phoneCol: 2,
            nameEnCol: -1,
          },
        },
      );
      expect(teacherCsv.csvText.split("\n")[1]).toBe("张敏,zhang@school.edu.cn,,,+8613900139001,");
    });
  });

  describe("8. .xlsx 解压白名单、ZIP 炸弹与稀疏行列坐标边界保护", () => {
    it("拒绝超过单文件体积上限的 .xlsx 缓冲区", () => {
      const oversized = new Uint8Array(MAX_IMPORT_FILE_BYTES + 1);
      expect(() => parseWorkbookFromXlsxBuffer(oversized)).toThrow(/超过大小上限/);
    });

    it("拒绝超过 ZIP 条目数上限的工作簿压缩包", () => {
      const entries: Record<string, Uint8Array> = {};
      for (let i = 1; i <= MAX_XLSX_ZIP_ENTRIES + 1; i++) {
        entries[`xl/worksheets/sheet${i}.xml`] = strToU8("<worksheet><sheetData/></worksheet>");
      }
      const buf = zipSync(entries);
      expect(() => parseWorkbookFromXlsxBuffer(buf)).toThrow(/压缩条目/);
    });

    it("拦截高压缩比单条目与累计解压超限的 ZIP 炸弹（含课表透传）", () => {
      const singleBombPayload = " ".repeat(MAX_XLSX_SINGLE_ENTRY_UNCOMPRESSED_BYTES + 1024);
      const singleBombZip = zipSync(
        {
          "xl/worksheets/sheet1.xml": strToU8(
            `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><!--${singleBombPayload}--></worksheet>`,
          ),
        },
        { level: 9 },
      );
      expect(singleBombZip.byteLength).toBeLessThan(MAX_IMPORT_FILE_BYTES);
      expect(() => parseWorkbookFromXlsxBuffer(singleBombZip)).toThrow(/单个条目解压体积超限/);
      expect(() => parseTimetableXlsxWorkbook(singleBombZip)).toThrow(/单个条目解压体积超限/);

      // 累计解压超限：3 个各 8 MB 的白名单工作表（单个 <= 10 MB，累计 24 MB > 20 MB）
      const eightMb = " ".repeat(8 * 1024 * 1024);
      const totalBombZip = zipSync(
        {
          "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData/><!--${eightMb}--></worksheet>`),
          "xl/worksheets/sheet2.xml": strToU8(`<worksheet><sheetData/><!--${eightMb}--></worksheet>`),
          "xl/worksheets/sheet3.xml": strToU8(`<worksheet><sheetData/><!--${eightMb}--></worksheet>`),
        },
        { level: 9 },
      );
      expect(totalBombZip.byteLength).toBeLessThan(MAX_IMPORT_FILE_BYTES);
      expect(3 * 8 * 1024 * 1024).toBeGreaterThan(MAX_XLSX_TOTAL_UNCOMPRESSED_BYTES);
      expect(() => parseWorkbookFromXlsxBuffer(totalBombZip)).toThrow(/解压后总体积超限/);
    });

    it("白名单过滤器忽略无关大体积媒体条目并保留无 workbook.xml 的最小 .xlsx 兜底", () => {
      const hugeNonWhitelist = new Uint8Array(12 * 1024 * 1024); // 全 0，高压缩比
      const minimalSheet = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>姓名</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>林星辰</t></is></c></row>
  </sheetData>
</worksheet>`;
      const zip = zipSync(
        {
          "xl/media/unused-big-image.bin": hugeNonWhitelist,
          "xl/worksheets/sheet1.xml": strToU8(minimalSheet),
        },
        { level: 9 },
      );
      const wb = parseWorkbookFromXlsxBuffer(zip);
      expect(wb.sheets).toHaveLength(1);
      expect(wb.sheets[0].name).toBe("Sheet1");
      expect(wb.sheets[0].rows).toEqual([["姓名"], ["林星辰"]]);
    });

    it("拒绝超过工作表数量上限的工作簿", () => {
      const entries: Record<string, Uint8Array> = {};
      for (let i = 1; i <= MAX_XLSX_SHEETS + 1; i++) {
        entries[`xl/worksheets/sheet${i}.xml`] = strToU8("<worksheet><sheetData/></worksheet>");
      }
      const zip = zipSync(entries);
      expect(() => parseWorkbookFromXlsxBuffer(zip)).toThrow(/工作表数量超过上限/);
    });

    it("拦截 XFD1048576 与超界行/列稀疏坐标防止无界数组扩容", () => {
      const buildSparseSheetZip = (rowXml: string) =>
        zipSync({
          "xl/worksheets/sheet1.xml": strToU8(
            `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>${rowXml}</sheetData></worksheet>`,
          ),
        });

      // XFD1048576 经典稀疏坐标攻击
      const xfdZip = buildSparseSheetZip(
        `<row r="1048576"><c r="XFD1048576"><v>boom</v></c></row>`,
      );
      expect(() => parseWorkbookFromXlsxBuffer(xfdZip)).toThrow(/行数超过上限/);
      expect(() => parseTimetableXlsxWorkbook(xfdZip)).toThrow(/行数超过上限/);

      // 超过最大行上限（20001 行）
      const overRowZip = buildSparseSheetZip(
        `<row r="${MAX_XLSX_ROWS_PER_SHEET + 1}"><c r="A${MAX_XLSX_ROWS_PER_SHEET + 1}"><v>1</v></c></row>`,
      );
      expect(() => parseWorkbookFromXlsxBuffer(overRowZip)).toThrow(/行数超过上限/);

      // 单元格坐标行号超界（无 row r 属性）
      const overCellRowZip = buildSparseSheetZip(
        `<row><c r="A${MAX_XLSX_ROWS_PER_SHEET + 1}"><v>1</v></c></row>`,
      );
      expect(() => parseWorkbookFromXlsxBuffer(overCellRowZip)).toThrow(/行坐标超过上限/);

      // 超过最大列上限（第 201 列 GS1，0-based = 200 === MAX_XLSX_COLS_PER_SHEET）
      expect(MAX_XLSX_COLS_PER_SHEET).toBe(200);
      const overColZip = buildSparseSheetZip(`<row r="1"><c r="GS1"><v>1</v></c></row>`);
      expect(() => parseWorkbookFromXlsxBuffer(overColZip)).toThrow(/列数超过上限/);
    });
  });
});
