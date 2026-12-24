import { readFileSync } from "node:fs";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { compileSafeMathExpression } from "../src/client/lib/math-expression";
import { evaluateSymbolicEquivalence } from "../src/client/lib/symbolic-grader";
import type {
  TextbookAnnotationItem,
  TextbookDocumentDetailResponse,
  TextbookDocumentItem,
} from "../src/shared/types";
import type { Env } from "../src/worker/env";
import { createApp } from "../src/worker/index";
import {
  parseDocumentBytes,
  parseDocxBytes,
  parsePlainTextBytes,
  parsePptxBytes,
} from "../src/worker/services/document-parser";
import { createTestD1Database } from "./helpers/d1-sqlite";

interface AuthResponse {
  user: {
    id: string;
    role: "teacher" | "student" | "parent";
    email: string;
    displayName: string;
  };
  token: string;
}

function buildMinimalPptxBytes(): Uint8Array {
  const slide1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree><p:sp><p:txBody>
        <a:p><a:r><a:t>勾股定理与直角三角形</a:t></a:r></a:p>
        <a:p><a:r><a:t>核心公式：a² + b² = c²</a:t></a:r></a:p>
      </p:txBody></p:sp></p:spTree></p:cSld>
    </p:sld>`;
  const notes1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree><p:sp><p:txBody>
        <a:p><a:r><a:t>教师备注：先让学生用方格纸验证 3-4-5 三角形。</a:t></a:r></a:p>
      </p:txBody></p:sp></p:spTree></p:cSld>
    </p:notes>`;
  const slide2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <p:cSld><p:spTree><p:sp><p:txBody>
        <a:p><a:r><a:t>课堂变式练习</a:t></a:r></a:p>
        <a:p><a:r><a:t>已知斜边 c=13，直角边 a=5，求 b。</a:t></a:r></a:p>
      </p:txBody></p:sp></p:spTree></p:cSld>
    </p:sld>`;
  return zipSync({
    "ppt/slides/slide1.xml": strToU8(slide1Xml),
    "ppt/notesSlides/notesSlide1.xml": strToU8(notes1Xml),
    "ppt/slides/slide2.xml": strToU8(slide2Xml),
  });
}

function buildMinimalDocxBytes(): Uint8Array {
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p>
          <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
          <w:r><w:t>第一章 二次函数图像与性质</w:t></w:r>
        </w:p>
        <w:p>
          <w:r><w:t>抛物线 y = ax² + bx + c 的顶点坐标为 (-b/2a, (4ac-b²)/4a)。</w:t></w:r>
        </w:p>
      </w:body>
    </w:document>`;
  return zipSync({
    "word/document.xml": strToU8(docXml),
  });
}

describe("Loop 10: BYOD Document Parsing, Isolation & Interactive STEM Canvas / Symbolic Grading", () => {
  const closers: Array<() => void> = [];

  function makeTestEnv(overrides: Partial<Env> = {}): Env {
    const { db, close } = createTestD1Database();
    closers.push(close);
    return {
      APP_ENV: "test",
      APP_DOMAIN: "297782.xyz",
      AI_DEFAULT_PROVIDER: "mock",
      DB: db,
      ...overrides,
    };
  }

  afterEach(() => {
    while (closers.length > 0) {
      closers.pop()?.();
    }
  });

  async function loginDemo(
    app: ReturnType<typeof createApp>,
    env: Env,
    role: "teacher" | "student" | "parent",
  ): Promise<AuthResponse> {
    const res = await app.request(
      "/api/auth/demo",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      },
      env,
    );
    expect(res.status).toBe(200);
    return (await res.json()) as AuthResponse;
  }

  async function registerUser(
    app: ReturnType<typeof createApp>,
    env: Env,
    email: string,
    role: "teacher" | "student" | "parent",
    displayName: string,
  ): Promise<AuthResponse> {
    const res = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password: "Password123!",
          role,
          displayName,
        }),
      },
      env,
    );
    expect(res.status).toBe(201);
    return (await res.json()) as AuthResponse;
  }

  describe("Edge Document Parsers (PPTX / DOCX / TXT / Guardrails)", () => {
    it("extracts slides, speaker notes, and outline from PPTX archives", () => {
      const pptx = buildMinimalPptxBytes();
      const parsed = parsePptxBytes(pptx);

      expect(parsed.pageCount).toBe(2);
      expect(parsed.chunks).toHaveLength(2);
      expect(parsed.chunks[0]?.content).toContain("勾股定理");
      expect(parsed.chunks[0]?.notesText).toContain("3-4-5 三角形");
      expect(parsed.chunks[1]?.content).toContain("斜边 c=13");
      expect(parsed.outline.length).toBeGreaterThanOrEqual(2);
    });

    it("extracts headings and body text from DOCX archives", () => {
      const docx = buildMinimalDocxBytes();
      const parsed = parseDocxBytes(docx);

      expect(parsed.chunks.length).toBeGreaterThanOrEqual(1);
      expect(parsed.chunks[0]?.content).toContain("抛物线");
      expect(parsed.outline.some((o) => o.title.includes("二次函数"))).toBe(true);
    });

    it("extracts markdown headings and content from plain text", () => {
      const md = "# 第一节 力的合成\n\n平行四边形定则用于求两个共点力的合力。\n\n## 例题精讲\n\n求 3N 与 4N 垂直合力的大小。";
      const parsed = parsePlainTextBytes(new TextEncoder().encode(md), "forces.md");

      expect(parsed.outline.length).toBeGreaterThanOrEqual(2);
      expect(parsed.chunks[0]?.content).toContain("平行四边形定则");
    });

    it("rejects legacy .doc/.ppt binary formats with a friendly guidance message", async () => {
      await expect(
        parseDocumentBytes(
          new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]),
          "old-handout.ppt",
          "application/vnd.ms-powerpoint",
        ),
      ).rejects.toThrow(/\.pptx|\.pdf/i);
    });
  });

  describe("BYOD Document APIs, R2 textbook-docs Security & AI Context Injection", () => {
    it("allows teacher to upload PPTX to textbook-docs, parse, annotate, OCR-patch, and inject into AI lesson plan", async () => {
      const app = createApp();
      const env = makeTestEnv();
      const teacher = await loginDemo(app, env, "teacher");
      const student = await loginDemo(app, env, "student");

      // Student must NOT be allowed to upload to textbook-docs
      const forbiddenForm = new FormData();
      forbiddenForm.append(
        "file",
        new File([buildMinimalPptxBytes().slice()], "student-hack.pptx", {
          type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        }),
      );
      forbiddenForm.append("category", "textbook-docs");
      forbiddenForm.append("scopeId", "cls_mid_8a");
      const studentUploadRes = await app.request(
        "/api/storage/upload",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${student.token}` },
          body: forbiddenForm,
        },
        env,
      );
      expect(studentUploadRes.status).toBe(403);

      // Teacher uploads PPTX to textbook-docs scoped to cls_mid_8a
      const teacherForm = new FormData();
      teacherForm.append(
        "file",
        new File([buildMinimalPptxBytes().slice()], "pythagorean-slides.pptx", {
          type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        }),
      );
      teacherForm.append("category", "textbook-docs");
      teacherForm.append("scopeId", "cls_mid_8a");
      const uploadRes = await app.request(
        "/api/storage/upload",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${teacher.token}` },
          body: teacherForm,
        },
        env,
      );
      expect(uploadRes.status).toBe(201);
      const uploadJson = (await uploadRes.json()) as { object: { key: string; size: number } };
      expect(uploadJson.object.key).toContain("textbook-docs/cls_mid_8a/");

      // Register & edge-parse the uploaded PPTX
      const parseRes = await app.request(
        "/api/documents/parse",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${teacher.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            r2Key: uploadJson.object.key,
            classId: "cls_mid_8a",
            title: "勾股定理精讲课件",
            filename: "pythagorean-slides.pptx",
            mimeType:
              "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            fileSize: uploadJson.object.size,
          }),
        },
        env,
      );
      expect(parseRes.status).toBe(201);
      const parseJson = (await parseRes.json()) as { document: TextbookDocumentItem };
      expect(parseJson.document.parseStatus).toBe("ready");
      expect(parseJson.document.pageCount).toBe(2);
      const docId = parseJson.document.id;

      // Enrolled student can read the class document & create personal annotations
      const detailRes = await app.request(`/api/documents/${docId}`, {
        headers: { Authorization: `Bearer ${student.token}` },
      }, env);
      expect(detailRes.status).toBe(200);
      const detailJson = (await detailRes.json()) as TextbookDocumentDetailResponse;
      expect(detailJson.chunks).toHaveLength(2);
      expect(detailJson.chunks[0]?.notesText).toContain("3-4-5");

      // Enrolled student can also download the underlying R2 file
      const dlRes = await app.request(
        `/api/storage/download?key=${encodeURIComponent(uploadJson.object.key)}`,
        {
          headers: { Authorization: `Bearer ${student.token}` },
        },
        env,
      );
      expect(dlRes.status).toBe(200);

      // Unenrolled student from another registration must be blocked with 403
      const outsider = await registerUser(
        app,
        env,
        "outsider-student@example.com",
        "student",
        "校外学生",
      );
      const outsiderDocRes = await app.request(`/api/documents/${docId}`, {
        headers: { Authorization: `Bearer ${outsider.token}` },
      }, env);
      expect(outsiderDocRes.status).toBe(403);

      const outsiderDlRes = await app.request(
        `/api/storage/download?key=${encodeURIComponent(uploadJson.object.key)}`,
        {
          headers: { Authorization: `Bearer ${outsider.token}` },
        },
        env,
      );
      expect(outsiderDlRes.status).toBe(403);

      // Student adds a highlight annotation and then deletes it
      const annRes = await app.request(
        `/api/documents/${docId}/annotations`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${student.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            pageNumber: 1,
            highlightText: "a² + b² = c²",
            noteContent: "直角三角形三边关系",
            color: "amber",
          }),
        },
        env,
      );
      expect(annRes.status).toBe(201);
      const annJson = (await annRes.json()) as { annotation: TextbookAnnotationItem };
      expect(annJson.annotation.highlightText).toBe("a² + b² = c²");

      const delAnnRes = await app.request(
        `/api/documents/${docId}/annotations/${annJson.annotation.id}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${student.token}` },
        },
        env,
      );
      expect(delAnnRes.status).toBe(200);

      // Vision OCR page persistence endpoint works cleanly
      const ocrRes = await app.request(
        `/api/documents/${docId}/ocr-page`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${teacher.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            pageNumber: 1,
            extractedText: "扫描补充：勾股数 (3,4,5) 与 (5,12,13)",
          }),
        },
        env,
      );
      expect(ocrRes.status).toBe(200);

      // AI lesson plan generation accepts attachmentKeys and succeeds with injected courseware context
      const aiRes = await app.request(
        "/api/teacher/lesson-plans/generate",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${teacher.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            provider: "mock",
            locale: "zh-CN",
            subject: "数学",
            topic: "勾股定理",
            gradeLevel: 8,
            stage: "middle",
            attachmentKeys: [uploadJson.object.key],
          }),
        },
        env,
      );
      expect(aiRes.status).toBe(200);
    });
  });

  describe("Symbolic Equivalence Grading (@cortex-js/compute-engine core + latex-syntax)", () => {
    it("accurately distinguishes mathematical equivalence (isEqual) vs exact structural form (isSame)", async () => {
      const fracVsDecEq = await evaluateSymbolicEquivalence("\\frac{1}{2}", "0.5", "isEqual");
      expect(fracVsDecEq.isEqual).toBe(true);
      expect(fracVsDecEq.isSame).toBe(false);
      expect(fracVsDecEq.matched).toBe(true);

      const fracVsDecSame = await evaluateSymbolicEquivalence("\\frac{1}{2}", "0.5", "isSame");
      expect(fracVsDecSame.matched).toBe(false);

      const commutativeEq = await evaluateSymbolicEquivalence("x + 1", "1 + x", "isEqual");
      expect(commutativeEq.isEqual).toBe(true);
      expect(commutativeEq.isSame).toBe(false);

      const expandedEq = await evaluateSymbolicEquivalence(
        "(x + 1)^2",
        "x^2 + 2x + 1",
        "isEqual",
      );
      expect(expandedEq.isEqual).toBe(true);
      expect(expandedEq.isSame).toBe(false);

      const identicalSame = await evaluateSymbolicEquivalence("x + 1", "x + 1", "isSame");
      expect(identicalSame.isSame).toBe(true);
      expect(identicalSame.matched).toBe(true);

      const unequal = await evaluateSymbolicEquivalence("x + 1", "x + 2", "isEqual");
      expect(unequal.isEqual).toBe(false);
      expect(unequal.matched).toBe(false);
    });
  });

  describe("Safe Math Expression Compiler (Mafs) & Commercial License Redlines", () => {
    it("compiles and evaluates mathematical expressions safely without eval", () => {
      const fn = compileSafeMathExpression("2*x^2 - sin(0) + 1");
      expect(fn({ x: 3 })).toBeCloseTo(19, 6);
      expect(() => compileSafeMathExpression("window.alert(1)")).toThrow();
      expect(() => compileSafeMathExpression("process.exit(1)")).toThrow();
    });

    it("enforces forbidden dependency redlines and documents JSXGraph MIT election", () => {
      const pkg = JSON.parse(
        readFileSync(path.resolve(process.cwd(), "package.json"), "utf-8"),
      ) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = Object.keys({
        ...(pkg.dependencies ?? {}),
        ...(pkg.devDependencies ?? {}),
      }).map((k) => k.toLowerCase());

      for (const forbidden of ["geogebra", "tldraw", "pymupdf", "officeparser"]) {
        expect(allDeps.some((d) => d.includes(forbidden))).toBe(false);
      }

      const licenseDoc = readFileSync(
        path.resolve(process.cwd(), "docs/OSS_LICENSES.md"),
        "utf-8",
      );
      expect(licenseDoc).toContain("jsxgraph");
      expect(licenseDoc).toContain("MIT");
    });
  });
});
