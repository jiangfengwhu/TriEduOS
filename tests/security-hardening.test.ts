import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  buildSafeJsxGraphElementAttrs,
  MAX_JSXGRAPH_ELEMENTS,
  validateAndSanitizeJsxGraphConfig,
} from "../src/client/components/stem/jsxGraphSanitizer";
import RichContentMarkdown, {
  isSafeHref,
} from "../src/client/components/ui/RichContentMarkdown";

describe("Security Hardening: JSXGraph Runtime Whitelist & Pure SVG Guard", () => {
  it("rejects malicious JSXGraph text element and non-whitelisted element types", () => {
    const xssTextPayload = {
      title: "Geometry",
      elements: [
        {
          type: "text",
          parents: [0, 0, '<img src=x onerror="alert(1)">'],
        },
      ],
    };
    const textResult = validateAndSanitizeJsxGraphConfig(xssTextPayload);
    expect(textResult.ok).toBe(false);

    for (const disallowedType of [
      "html",
      "input",
      "button",
      "checkbox",
      "slider",
      "functiongraph",
      "image",
      "foreignobject",
    ]) {
      const res = validateAndSanitizeJsxGraphConfig({
        elements: [{ type: disallowedType, parents: [0, 0] }],
      });
      expect(res.ok, `type "${disallowedType}" must be rejected`).toBe(false);
    }
  });

  it("rejects HTML injection in attrs.name, event handlers, and functions", () => {
    const htmlNameRes = validateAndSanitizeJsxGraphConfig({
      elements: [
        {
          type: "point",
          id: "A",
          parents: [1, 2],
          attrs: { name: "<img src=x onerror=alert(1)>" },
        },
      ],
    });
    expect(htmlNameRes.ok).toBe(false);

    const eventHandlerRes = validateAndSanitizeJsxGraphConfig({
      elements: [
        {
          type: "point",
          id: "A",
          parents: [1, 2],
          attrs: { name: "A", onclick: "alert(1)" },
        },
      ],
    });
    expect(eventHandlerRes.ok).toBe(false);

    const fnAttrRes = validateAndSanitizeJsxGraphConfig({
      elements: [
        {
          type: "point",
          id: "A",
          parents: [1, 2],
          attrs: { name: "A", color: (() => "#fff") as unknown },
        },
      ],
    });
    expect(fnAttrRes.ok).toBe(false);
  });

  it("rejects prototype pollution keys at root, element, and attrs levels", () => {
    const rootProto = JSON.parse('{"__proto__":{"polluted":true},"preset":"circle-tangent"}');
    expect(validateAndSanitizeJsxGraphConfig(rootProto).ok).toBe(false);

    const attrsProto = JSON.parse(
      '{"elements":[{"type":"point","id":"A","parents":[0,0],"attrs":{"__proto__":{"polluted":true}}}]}',
    );
    expect(validateAndSanitizeJsxGraphConfig(attrsProto).ok).toBe(false);

    const constructorKey = JSON.parse(
      '{"elements":[{"type":"point","id":"A","parents":[0,0],"attrs":{"constructor":{"prototype":{"polluted":true}}}}]}',
    );
    expect(validateAndSanitizeJsxGraphConfig(constructorKey).ok).toBe(false);

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("enforces elements length cap and rejects JessieCode string parents or undeclared ids", () => {
    const tooMany = Array.from({ length: MAX_JSXGRAPH_ELEMENTS + 1 }, (_, i) => ({
      type: "point",
      id: `P${i}`,
      parents: [i % 5, i % 3],
    }));
    expect(validateAndSanitizeJsxGraphConfig({ elements: tooMany }).ok).toBe(false);

    const jessieCodeParent = validateAndSanitizeJsxGraphConfig({
      elements: [
        {
          type: "point",
          id: "A",
          parents: ["function(){ alert(1); return 0; }", 0],
        },
      ],
    });
    expect(jessieCodeParent.ok).toBe(false);

    const undeclaredRef = validateAndSanitizeJsxGraphConfig({
      elements: [
        {
          type: "segment",
          parents: ["UndeclaredA", "UndeclaredB"],
        },
      ],
    });
    expect(undeclaredRef.ok).toBe(false);
  });

  it("accepts valid geometry presets and whitelisted geometric primitives with safe attrs", () => {
    for (const preset of ["triangle-circumcircle", "circle-tangent", "parabola-focus"] as const) {
      const res = validateAndSanitizeJsxGraphConfig({
        title: `Preset ${preset}`,
        preset,
        boundingbox: [-5, 5, 5, -5],
        axis: true,
        grid: true,
        height: 320,
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.config.preset).toBe(preset);
      }
    }

    const customRes = validateAndSanitizeJsxGraphConfig({
      title: "三角形外接圆与中线",
      boundingbox: [-6, 6, 6, -6],
      elements: [
        { type: "point", id: "A", parents: [-2, -1], attrs: { name: "A", color: "#4f46e5", size: 3 } },
        { type: "point", id: "B", parents: [3, -1], attrs: { name: "B", color: "#4f46e5" } },
        { type: "point", id: "C", parents: [0, 3], attrs: { name: "C", color: "#4f46e5" } },
        {
          type: "polygon",
          id: "Tri",
          parents: ["A", "B", "C"],
          attrs: {
            borders: { strokeColor: "#4f46e5", strokeWidth: 2 },
            fillColor: "#6366f1",
            fillOpacity: 0.12,
            unknownSafeAttr: "stripped",
          },
        },
        { type: "circumcircle", parents: ["A", "B", "C"], attrs: { strokeColor: "#059669", dash: 2 } },
        { type: "midpoint", id: "M", parents: ["A", "B"], attrs: { name: "M", color: "#0ea5e9" } },
        { type: "segment", parents: ["C", "M"], attrs: { strokeColor: "#0ea5e9", dash: 1 } },
      ],
    });

    expect(customRes.ok).toBe(true);
    if (customRes.ok) {
      expect(customRes.config.elements).toHaveLength(7);
      const polyAttrs = customRes.config.elements?.[3].attrs;
      expect(polyAttrs?.fillColor).toBe("#6366f1");
      expect(polyAttrs?.unknownSafeAttr).toBeUndefined();
    }

    const safeElementAttrs = buildSafeJsxGraphElementAttrs({ name: "A", color: "#4f46e5" });
    expect(safeElementAttrs.display).toBe("internal");
    expect(safeElementAttrs.parse).toBe(false);
    expect(safeElementAttrs.useMathJax).toBe(false);
    expect(safeElementAttrs.useKatex).toBe(false);
  });

  it("enforces internal SVG display, parse:false, and useMathJax:false in JsxGraphGeometryCanvas", () => {
    const src = readFileSync(
      path.resolve(process.cwd(), "src/client/components/stem/JsxGraphGeometryCanvas.tsx"),
      "utf8",
    );
    expect(src).toContain('display: "internal"');
    expect(src).toContain("parse: false");
    expect(src).toContain("useMathJax: false");
    expect(src).toContain("validateAndSanitizeJsxGraphConfig");
    expect(src).not.toContain("innerHTML");
  });
});

describe("Security Hardening: Markdown Sanitization & isSafeHref", () => {
  it("blocks protocol-relative // and /\\ URLs and dangerous schemes in isSafeHref", () => {
    expect(isSafeHref("//evil.example/phish")).toBe(false);
    expect(isSafeHref("  //evil.example/phish")).toBe(false);
    expect(isSafeHref("///evil.example/phish")).toBe(false);
    expect(isSafeHref("/\\evil.example/phish")).toBe(false);
    expect(isSafeHref("javascript:alert(1)")).toBe(false);
    expect(isSafeHref("JAVASCRIPT:alert(1)")).toBe(false);
    expect(isSafeHref("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeHref("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeHref("")).toBe(false);
    expect(isSafeHref(undefined)).toBe(false);

    expect(isSafeHref("/assignments/1")).toBe(true);
    expect(isSafeHref("#section-1")).toBe(true);
    expect(isSafeHref("https://example.com/docs")).toBe(true);
    expect(isSafeHref("http://example.com")).toBe(true);
    expect(isSafeHref("mailto:teacher@trieduos.edu")).toBe(true);
  });

  it("downgrades unsafe links, strips raw HTML payloads, preserves KaTeX math, and blocks malicious jsxgraph blocks", () => {
    const md = [
      "[phish](//evil.example/phish)",
      "[backslash](/\\evil.example/phish)",
      "[xss](javascript:alert(1))",
      "[safe-internal](/assignments/1)",
      "[safe-external](https://example.com)",
      '<script>alert("xss")</script>',
      '<img src="x" onerror="alert(1)" />',
      "勾股定理：$a^2 + b^2 = c^2$，以及禁用宏 $\\href{javascript:alert(1)}{click}$。",
      "```jsxgraph",
      '{"elements":[{"type":"text","parents":[0,0,"<img src=x onerror=alert(1)>"]}]}',
      "```",
    ].join("\n\n");

    const html = renderToStaticMarkup(createElement(RichContentMarkdown, { processed: md }));

    // Unsafe links must not render as <a> with href
    expect(html).not.toContain('href="//evil.example/phish"');
    expect(html).not.toContain('href="/\\evil.example/phish"');
    expect(html).not.toContain('href="/%5Cevil.example/phish"');
    expect(html).not.toMatch(/href\s*=\s*["']\s*javascript:/i);
    expect(html).toContain("<span>phish</span>");
    expect(html).toContain("<span>backslash</span>");
    expect(html).toContain("<span>xss</span>");

    // Safe links remain clickable
    expect(html).toContain('href="/assignments/1"');
    expect(html).toContain('href="https://example.com"');

    // Raw HTML payloads must not render executable tags or event handlers
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("onerror=");

    // KaTeX math renders properly with MathML & katex classes
    expect(html).toContain("katex");
    expect(html).toContain("<math");

    // Malicious JSXGraph block renders read-only security fallback
    expect(html).toContain("几何画布配置未通过安全校验");
  });
});
