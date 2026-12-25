import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AuthScreen } from "../src/client/components/AuthScreen";
import { ParentLinkChildCard } from "../src/client/components/parent/ParentLinkChildCard";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import {
  localDatetimeInputToUtcIso,
  parseCsvRosterText,
  parseXlsxRosterBuffer,
  resolveAuthDeepLinkLock,
  utcIsoToLocalDatetimeInput,
} from "../src/client/lib/roster-import";
import { ThemeProvider } from "../src/client/theme/context";

describe("Wave 15-A QR Join, Batch Invites & A11y", () => {
  it("resolveAuthDeepLinkLock locks student register for joinCode and parent register for linkCode", () => {
    const joinLock = resolveAuthDeepLinkLock("ABC123", null);
    expect(joinLock.kind).toBe("join");
    expect(joinLock.code).toBe("ABC123");
    expect(joinLock.lockedRole).toBe("student");
    expect(joinLock.defaultMode).toBe("register");

    const linkLock = resolveAuthDeepLinkLock(null, "LINK99");
    expect(linkLock.kind).toBe("link");
    expect(linkLock.code).toBe("LINK99");
    expect(linkLock.lockedRole).toBe("parent");
    expect(linkLock.defaultMode).toBe("register");

    const none = resolveAuthDeepLinkLock("", "   ");
    expect(none.kind).toBeNull();
    expect(none.lockedRole).toBeNull();
    expect(none.defaultMode).toBe("login");
  });

  it("parseCsvRosterText parses headers, names, invalid rows, and duplicate emails", () => {
    const csv = [
      "学生姓名,学生邮箱",
      "张小明,Xiaoming@Example.com",
      "李小红,xiaohong@example.com",
      "重复同学,xiaoming@example.com",
      "错误格式,not-an-email",
    ].join("\n");

    const parsed = parseCsvRosterText(csv);
    expect(parsed.totalRows).toBe(4);
    expect(parsed.items.length).toBe(2);
    expect(parsed.items[0].email).toBe("xiaoming@example.com");
    expect(parsed.items[0].displayName).toBe("张小明");
    expect(parsed.items[1].email).toBe("xiaohong@example.com");
    expect(parsed.items[1].displayName).toBe("李小红");

    expect(parsed.invalidRows.length).toBe(2);
    expect(parsed.invalidRows[0].reason).toBe("DUPLICATE_EMAIL");
    expect(parsed.invalidRows[0].row).toBe(4);
    expect(parsed.invalidRows[1].reason).toBe("INVALID_EMAIL");
    expect(parsed.invalidRows[1].row).toBe(5);
  });

  it("parseXlsxRosterBuffer parses real OOXML .xlsx zip workbook without extra dependencies", () => {
    const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>姓名</t></si>
  <si><t>邮箱</t></si>
  <si><t>王小刚</t></si>
  <si><t>xiaogang@school.edu</t></si>
  <si><t>赵小美</t></si>
  <si><t>bad-email</t></si>
</sst>`;

    const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>2</v></c>
      <c r="B2" t="s"><v>3</v></c>
    </row>
    <row r="3">
      <c r="A3" t="s"><v>4</v></c>
      <c r="B3" t="s"><v>5</v></c>
    </row>
  </sheetData>
</worksheet>`;

    const zipped = zipSync({
      "xl/sharedStrings.xml": strToU8(sharedStringsXml),
      "xl/worksheets/sheet1.xml": strToU8(sheetXml),
    });

    const parsed = parseXlsxRosterBuffer(zipped);
    expect(parsed.items.length).toBe(1);
    expect(parsed.items[0].email).toBe("xiaogang@school.edu");
    expect(parsed.items[0].displayName).toBe("王小刚");
    expect(parsed.invalidRows.length).toBe(1);
    expect(parsed.invalidRows[0].reason).toBe("INVALID_EMAIL");
  });

  it("utcIsoToLocalDatetimeInput and localDatetimeInputToUtcIso round-trip cleanly", () => {
    const originalIso = "2026-09-15T08:30:00.000Z";
    const localStr = utcIsoToLocalDatetimeInput(originalIso);
    expect(localStr).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    const roundTripped = localDatetimeInputToUtcIso(localStr);
    expect(roundTripped).toBe(originalIso);
    expect(utcIsoToLocalDatetimeInput(null)).toBe("");
    expect(localDatetimeInputToUtcIso("   ")).toBeNull();
  });

  it("AuthScreen renders locked student join-code banner and parent link-code banner", () => {
    const joinHtml = renderToStaticMarkup(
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
              pendingJoinCode: "JOIN2026",
              onClearInviteCode: () => {},
            }),
          ),
        ),
      ),
    );
    expect(joinHtml).toContain("JOIN2026");
    expect(joinHtml).toContain("auth-invite-banner");
    expect(joinHtml).toContain("auth-role-locked-badge");
    expect(joinHtml).toContain("清除邀请码");

    const linkHtml = renderToStaticMarkup(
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
              pendingLinkCode: "PARENT88",
              onClearInviteCode: () => {},
            }),
          ),
        ),
      ),
    );
    expect(linkHtml).toContain("PARENT88");
    expect(linkHtml).toContain("auth-invite-banner");
    expect(linkHtml).toContain("auth-role-locked-badge");
  });

  it("ParentLinkChildCard prefills link code from initialLinkCode prop", () => {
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
            createElement(ParentLinkChildCard, {
              initialLinkCode: "FAM-7788",
              onChildLinked: () => {},
              compact: true,
            }),
          ),
        ),
      ),
    );
    expect(html).toContain('value="FAM-7788"');
  });
});
