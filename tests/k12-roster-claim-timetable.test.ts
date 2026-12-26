import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AuthScreen } from "../src/client/components/AuthScreen";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import {
  decodeTextBufferAuto,
  inferRosterHeaderAndMapping,
  isLegacyXlsFile,
  parseCsvRosterBuffer,
  parseRosterSheet,
  parseWorkbookFromXlsxBuffer,
} from "../src/client/lib/roster-import";
import {
  parseTimetableCsvText,
  parseTimetableSheet,
  parseTimetableXlsxWorkbook,
  parseWeekdayStrict,
} from "../src/client/lib/timetable-import";
import { ThemeProvider } from "../src/client/theme/context";
import type { SchoolClassSummary } from "../src/shared/types";

function buildMultiSheetXlsx(sheets: Array<{ name: string; target: string; xml: string }>): Uint8Array {
  const workbookSheets = sheets
    .map((sheet, idx) => `<sheet name="${sheet.name}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`)
    .join("");
  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${workbookSheets}</sheets>
</workbook>`;

  const rels = sheets
    .map(
      (sheet, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${sheet.target}"/>`,
    )
    .join("");
  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${rels}
</Relationships>`;

  const files: Record<string, Uint8Array> = {
    "xl/workbook.xml": strToU8(workbookXml),
    "xl/_rels/workbook.xml.rels": strToU8(relsXml),
  };

  for (const sheet of sheets) {
    files[`xl/${sheet.target}`] = strToU8(sheet.xml);
  }

  return zipSync(files);
}

const mockClasses: SchoolClassSummary[] = [
  {
    id: "cls_1",
    stage: "middle",
    className: "初一(1)班",
    classNameEn: "Grade 7 Class 1",
    gradeLevel: 7,
    subject: "数学",
    academicYear: "2026-2027",
    studentCount: 40,
  },
  {
    id: "cls_9_1",
    stage: "middle",
    className: "初三(1)班",
    classNameEn: "Grade 9 Class 1",
    gradeLevel: 9,
    subject: "化学",
    academicYear: "2026-2027",
    studentCount: 42,
  },
];

describe("K12 免邮箱花名册解析、认领与二维矩阵课表导入器", () => {
  describe("1. 花名册多格式与编码兼容 (roster-import)", () => {
    it("自动识别 UTF-8 与 GB18030/GBK 编码 CSV（无乱码）", () => {
      const utf8Bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...strToU8("姓名,学号\n张三,202601")]);
      const utf8Decoded = decodeTextBufferAuto(utf8Bytes);
      expect(utf8Decoded.encoding).toBe("utf-8");
      expect(utf8Decoded.text).toContain("张三,202601");

      // GBK/GB18030 bytes for "姓名,学号\n张伟,2026001"
      const gbkBytes = new Uint8Array([
        0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0xd1, 0xa7, 0xba, 0xc5, 0x0a,
        0xd5, 0xc5, 0xce, 0xb0, 0x2c, 0x32, 0x30, 0x32, 0x36, 0x30, 0x30, 0x31,
      ]);
      const gbkDecoded = decodeTextBufferAuto(gbkBytes);
      expect(gbkDecoded.encoding).toBe("gb18030");
      expect(gbkDecoded.text).toContain("姓名,学号");
      expect(gbkDecoded.text).toContain("张伟,2026001");
    });

    it("准确识别旧版 .xls 二进制格式以便阻断并提示另存为 .xlsx", () => {
      expect(isLegacyXlsFile("初一花名册.xls")).toBe(true);
      expect(isLegacyXlsFile("ROSTER.XLS")).toBe(true);
      expect(isLegacyXlsFile("初一花名册.xlsx")).toBe(false);
      expect(isLegacyXlsFile("roster.csv")).toBe(false);
    });

    it("解析多工作表 .xlsx、跳过顶部合并标题行并自动映射免邮箱列", () => {
      const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>说明页</t></is></c></row>
  </sheetData>
</worksheet>`;

      const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells>
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>2026秋季初一(3)班学生花名册</t></is></c></row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>学生姓名</t></is></c>
      <c r="B2" t="inlineStr"><is><t>学号</t></is></c>
      <c r="C2" t="inlineStr"><is><t>家长手机号</t></is></c>
    </row>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>李明</t></is></c>
      <c r="B3" t="inlineStr"><is><t>20260301</t></is></c>
      <c r="C3" t="inlineStr"><is><t>13800138001</t></is></c>
    </row>
    <row r="4">
      <c r="A4" t="inlineStr"><is><t>王芳</t></is></c>
      <c r="B4" t="inlineStr"><is><t>20260302</t></is></c>
      <c r="C4" t="inlineStr"><is><t>13900139002</t></is></c>
    </row>
  </sheetData>
</worksheet>`;

      const xlsx = buildMultiSheetXlsx([
        { name: "填表说明", target: "worksheets/sheet1.xml", xml: sheet1Xml },
        { name: "初一3班", target: "worksheets/sheet2.xml", xml: sheet2Xml },
      ]);

      const workbook = parseWorkbookFromXlsxBuffer(xlsx);
      expect(workbook.sheets.length).toBe(2);
      expect(workbook.sheets[1].name).toBe("初一3班");

      const inferred = inferRosterHeaderAndMapping(workbook.sheets[1].rows, workbook.sheets[1].mergeRanges);
      expect(inferred.headerRowIndex).toBe(1);
      expect(inferred.mapping.nameCol).toBe(0);
      expect(inferred.mapping.studentNoCol).toBe(1);
      expect(inferred.mapping.parentPhoneCol).toBe(2);
      expect(inferred.mapping.emailCol).toBe(-1);

      const extracted = parseRosterSheet(workbook.sheets[1].rows, {
        mergeRanges: workbook.sheets[1].mergeRanges,
      });
      expect(extracted.items.length).toBe(2);
      expect(extracted.invalidRows.length).toBe(0);
      expect(extracted.items[0]).toMatchObject({
        displayName: "李明",
        studentNo: "20260301",
        parentPhone: "13800138001",
      });
      expect(extracted.items[0].email).toBe("");
    });

    it("检测无唯一标识的纯重名行并支持 warn / skip / create 策略", () => {
      const csvBytes = strToU8(["姓名,学号", "张伟,", "张伟,", "李娜,2026003"].join("\n"));

      const warned = parseCsvRosterBuffer(csvBytes, { duplicateNameStrategy: "warn" });
      expect(warned.duplicateNameWarnings.length).toBe(1);
      expect(warned.duplicateNameWarnings[0].displayName).toBe("张伟");
      expect(warned.items.length).toBe(3);

      const skipped = parseCsvRosterBuffer(csvBytes, { duplicateNameStrategy: "skip" });
      expect(skipped.items.length).toBe(2);
      expect(skipped.duplicateNameWarnings.length).toBe(1);

      const created = parseCsvRosterBuffer(csvBytes, { duplicateNameStrategy: "create" });
      expect(created.items.length).toBe(3);
      expect(created.items.filter((i) => i.displayName === "张伟").every((i) => i.allowDuplicateName)).toBe(true);
    });
  });

  describe("2. 二维矩阵课表与中文星期严格校验 (timetable-import)", () => {
    it("严格解析中文与英文星期并拒绝非法星期值（绝不静默回退到 Mon）", () => {
      expect(parseWeekdayStrict("周一")).toBe("Mon");
      expect(parseWeekdayStrict("星期二")).toBe("Tue");
      expect(parseWeekdayStrict("周三")).toBe("Wed");
      expect(parseWeekdayStrict("星期四")).toBe("Thu");
      expect(parseWeekdayStrict("周五")).toBe("Fri");
      expect(parseWeekdayStrict("周六")).toBe("Sat");
      expect(parseWeekdayStrict("星期日")).toBe("Sun");
      expect(parseWeekdayStrict("星期天")).toBe("Sun");
      expect(parseWeekdayStrict("Wed")).toBe("Wed");
      expect(parseWeekdayStrict("周八")).toBeNull();
      expect(parseWeekdayStrict("星期九")).toBeNull();
      expect(parseWeekdayStrict("invalid")).toBeNull();
    });

    it("解析 Excel 复制粘贴的 Tab 分隔二维矩阵课表", () => {
      const tsv = [
        "节次\t时间\t周一\t星期二\t周三",
        "第1节\t08:00-08:45\t语文 (301)\t数学\t英语",
        "第2节\t08:55-09:40\t数学\t物理 实验室2\t",
      ].join("\n");

      const result = parseTimetableCsvText(tsv, {
        targetClassId: "cls_1",
        classes: mockClasses,
      });

      expect(result.format).toBe("matrix");
      expect(result.errors.length).toBe(0);
      expect(result.slots.length).toBe(5);
      expect(result.slots[0]).toMatchObject({
        classId: "cls_1",
        dayOfWeek: "Mon",
        startTime: "08:00",
        endTime: "08:45",
        subject: "语文",
        room: "(301)",
      });
      expect(result.slots[1]).toMatchObject({
        dayOfWeek: "Tue",
        subject: "数学",
      });
      expect(result.slots[4]).toMatchObject({
        dayOfWeek: "Tue",
        startTime: "08:55",
        endTime: "09:40",
        subject: "物理",
        room: "实验室2",
      });
    });

    it("在明细表模式中阻断非法星期 '周八' 与非法时间区间并精确报告行号", () => {
      const csv = [
        "星期,开始时间,结束时间,科目,班级,教室",
        "周一,08:00,08:45,数学,初一(1)班,101",
        "周八,09:00,09:45,语文,初一(1)班,101",
        "周二,10:00,09:30,英语,初一(1)班,102",
      ].join("\n");

      const result = parseTimetableCsvText(csv, {
        classes: mockClasses,
      });

      expect(result.slots.length).toBe(1);
      expect(result.errors.length).toBe(2);
      expect(result.errors[0]).toMatchObject({ row: 3, code: "INVALID_DAY" });
      expect(result.errors[1]).toMatchObject({ row: 4, code: "INVALID_TIME_RANGE" });
    });

    it("解析多工作表 .xlsx 二维矩阵课表", () => {
      const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>时间</t></is></c>
      <c r="B1" t="inlineStr"><is><t>星期一</t></is></c>
      <c r="C1" t="inlineStr"><is><t>星期五</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>08:00-08:45</t></is></c>
      <c r="B2" t="inlineStr"><is><t>化学</t></is></c>
      <c r="C2" t="inlineStr"><is><t>生物</t></is></c>
    </row>
  </sheetData>
</worksheet>`;

      const xlsx = buildMultiSheetXlsx([
        { name: "初三1班课表", target: "worksheets/sheet1.xml", xml: sheetXml },
      ]);
      const workbook = parseTimetableXlsxWorkbook(xlsx);
      const result = parseTimetableSheet(workbook.sheets[0].rows, {
        targetClassId: "cls_9_1",
        classes: mockClasses,
      });

      expect(result.errors.length).toBe(0);
      expect(result.slots.length).toBe(2);
      expect(result.slots[0].dayOfWeek).toBe("Mon");
      expect(result.slots[1].dayOfWeek).toBe("Fri");
    });
  });

  describe("3. AuthScreen 学生免邮箱认领与家长手机号扫码注册", () => {
    it("在学生认领模式下渲染入班码、姓名与学号输入框且不要求邮箱", () => {
      const html = renderToStaticMarkup(
        createElement(
          ThemeProvider,
          null,
          createElement(
            I18nProvider,
            null,
            createElement(
              ConfirmProvider,
              null,
              createElement(AuthScreen, {
                onAuthenticated: () => {},
                initialMode: "claim",
                pendingJoinCode: "JOIN2026",
              }),
            ),
          ),
        ),
      );

      expect(html).toContain("免邮箱认领学生账号");
      expect(html).toContain("JOIN2026");
      expect(html).toContain("入班码 / 学校代码");
    });

    it("家长通过 linkCode 扫码进入时默认采用手机号免邮箱注册并支持切换到邮箱", () => {
      const html = renderToStaticMarkup(
        createElement(
          ThemeProvider,
          null,
          createElement(
            I18nProvider,
            null,
            createElement(
              ConfirmProvider,
              null,
              createElement(AuthScreen, {
                onAuthenticated: () => {},
                pendingLinkCode: "FAM8899",
              }),
            ),
          ),
        ),
      );

      expect(html).toContain("FAM8899");
      expect(html).toContain("手机号免邮箱注册");
      expect(html).toContain("家长手机号");
    });
  });
});
