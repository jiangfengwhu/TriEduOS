import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compileSafeMathExpression } from "../src/client/lib/math-expression";
import { evaluateSymbolicEquivalence } from "../src/client/lib/symbolic-grader";

describe("Loop 10: Interactive STEM Canvas, Symbolic Grading & Commercial License Redlines", () => {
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
