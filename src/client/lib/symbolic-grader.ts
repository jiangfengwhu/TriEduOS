import type { SymbolicGradeResult } from "../../shared/types";

type ComputeEngineInstance = {
  parse: (latex: string, options?: { form?: "canonical" | "raw" }) => BoxedExpr;
  box: (expr: unknown) => BoxedExpr;
};

type BoxedExpr = {
  latex: string;
  isEqual: (other: BoxedExpr | number) => boolean | undefined;
  isSame: (other: BoxedExpr) => boolean;
  evaluate: () => BoxedExpr;
  simplify: () => BoxedExpr;
  sub: (other: BoxedExpr) => BoxedExpr;
};

let enginePromise: Promise<ComputeEngineInstance> | null = null;

/**
 * Lazily loads ONLY the lightweight @cortex-js/compute-engine core runtime + latex-syntax
 * in the browser, avoiding the 6.7 MB integration-rules.js bundle completely.
 */
async function getComputeEngine(): Promise<ComputeEngineInstance> {
  if (!enginePromise) {
    enginePromise = Promise.all([
      import("@cortex-js/compute-engine/core"),
      import("@cortex-js/compute-engine/latex-syntax"),
    ]).then(([coreMod, latexMod]) => {
      const ce = new coreMod.ComputeEngine({
        latexSyntax: new latexMod.LatexSyntax(),
      });
      return ce as unknown as ComputeEngineInstance;
    });
  }
  return enginePromise;
}

function stripMathDelimiters(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("$$") && trimmed.endsWith("$$") && trimmed.length > 4) {
    return trimmed.slice(2, -2).trim();
  }
  if (trimmed.startsWith("$") && trimmed.endsWith("$") && trimmed.length > 2) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Evaluates mathematical equivalence (`isEqual`) and structural literal sameness (`isSame`)
 * between a student's LaTeX answer and a reference LaTeX answer using Cortex Compute Engine.
 */
export async function evaluateSymbolicEquivalence(
  studentInput: string,
  referenceInput: string,
  mode: "isEqual" | "isSame" = "isEqual",
): Promise<SymbolicGradeResult> {
  const studentLatex = stripMathDelimiters(studentInput);
  const referenceLatex = stripMathDelimiters(referenceInput);

  if (!studentLatex || !referenceLatex) {
    return {
      isEqual: false,
      isSame: false,
      matched: false,
      mode,
      normalizedStudent: studentLatex,
      normalizedReference: referenceLatex,
      engine: "compute-engine",
    };
  }

  const ce = await getComputeEngine();
  const studentExpr = ce.parse(studentLatex);
  const refExpr = ce.parse(referenceLatex);

  // Raw AST comparison preserves structural form (e.g. 1/2 vs 0.5, x+1 vs 1+x, (x+1)^2 vs x^2+2x+1)
  const studentRaw = ce.parse(studentLatex, { form: "raw" });
  const refRaw = ce.parse(referenceLatex, { form: "raw" });
  const isSame = studentRaw.isSame(refRaw) === true;

  let isEqual = studentExpr.isEqual(refExpr) === true;
  if (!isEqual) {
    try {
      const sExp = ce.box(["Expand", studentExpr]).evaluate().simplify();
      const rExp = ce.box(["Expand", refExpr]).evaluate().simplify();
      isEqual = sExp.isEqual(rExp) === true || sExp.sub(rExp).simplify().isEqual(0) === true;
    } catch {
      // Keep direct isEqual result if expansion fails on non-algebraic expressions
    }
  }

  return {
    isEqual,
    isSame,
    matched: mode === "isSame" ? isSame : isEqual,
    mode,
    normalizedStudent: studentExpr.latex,
    normalizedReference: refExpr.latex,
    engine: "compute-engine",
  };
}
