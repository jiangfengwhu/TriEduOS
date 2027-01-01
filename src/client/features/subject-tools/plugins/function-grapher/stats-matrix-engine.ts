/**
 * 统计回归拟合、概率分布（正态/二项）与 2×2 / 3×3 矩阵计算引擎（纯前端零外部依赖）。
 */

/* ==========================================================================
 * 1. 数据表与统计回归拟合（线性 / 二次 / 指数）
 * ========================================================================== */

export interface ScatterPoint {
  id: string;
  x: number;
  y: number;
}

export interface FunctionTableRow {
  x: number;
  y: number | null;
}

export function generateFunctionTable(
  fn: (x: number) => number,
  xStart: number,
  xEnd: number,
  step: number,
  maxRows = 41,
): FunctionTableRow[] {
  if (!Number.isFinite(xStart) || !Number.isFinite(xEnd) || !Number.isFinite(step) || step <= 0) {
    return [];
  }
  const lo = Math.min(xStart, xEnd);
  const hi = Math.max(xStart, xEnd);
  const rows: FunctionTableRow[] = [];
  for (let i = 0; i < maxRows; i += 1) {
    const x = Number((lo + i * step).toFixed(6));
    if (x > hi + 1e-9) break;
    const y = fn(x);
    rows.push({ x, y: Number.isFinite(y) ? y : null });
  }
  return rows;
}

export type RegressionModelType = "linear" | "quadratic" | "exponential";

export type RegressionResult =
  | {
      ok: true;
      type: RegressionModelType;
      coefficients: number[];
      r2: number;
      equation: string;
      evaluate: (x: number) => number;
    }
  | {
      ok: false;
      error: string;
    };

function fmtCoeff(v: number, decimals = 4): string {
  if (!Number.isFinite(v)) return "0";
  const clean = Math.abs(v) < 1e-9 ? 0 : v;
  return Number(clean.toFixed(decimals)).toString();
}

function computeR2(points: readonly { x: number; y: number }[], predict: (x: number) => number): number {
  const n = points.length;
  if (n === 0) return NaN;
  const meanY = points.reduce((s, p) => s + p.y, 0) / n;
  let ssTot = 0;
  let ssRes = 0;
  for (const p of points) {
    const pred = predict(p.x);
    ssTot += (p.y - meanY) ** 2;
    ssRes += (p.y - pred) ** 2;
  }
  if (ssTot < 1e-12) return ssRes < 1e-12 ? 1 : 0;
  return Math.max(0, Math.min(1, 1 - ssRes / ssTot));
}

function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(M[r][col]) > maxAbs) {
        maxAbs = Math.abs(M[r][col]);
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const pivot = M[col][col];
    for (let c = col; c <= n; c += 1) {
      M[col][c] /= pivot;
    }
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let c = col; c <= n; c += 1) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }
  return M.map((row) => row[n]);
}

/**
 * 线性回归：y = m*x + b
 */
export function fitLinearRegression(
  points: readonly { x: number; y: number }[],
): RegressionResult {
  const valid = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (valid.length < 2) {
    return { ok: false, error: "线性回归至少需要 2 组有效数据点" };
  }
  const n = valid.length;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  for (const p of valid) {
    sumX += p.x;
    sumY += p.y;
    sumXX += p.x * p.x;
    sumXY += p.x * p.y;
  }
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-12) {
    return { ok: false, error: "数据点 x 值完全相同，无法拟合线性方程" };
  }
  const m = (n * sumXY - sumX * sumY) / denom;
  const b = (sumY - m * sumX) / n;
  const evaluate = (x: number) => m * x + b;
  const r2 = computeR2(valid, evaluate);
  const signB = b >= 0 ? `+ ${fmtCoeff(b)}` : `- ${fmtCoeff(Math.abs(b))}`;
  return {
    ok: true,
    type: "linear",
    coefficients: [m, b],
    r2,
    equation: `y = ${fmtCoeff(m)}x ${signB}`,
    evaluate,
  };
}

/**
 * 二次回归：y = a*x^2 + b*x + c
 */
export function fitQuadraticRegression(
  points: readonly { x: number; y: number }[],
): RegressionResult {
  const valid = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (valid.length < 3) {
    return { ok: false, error: "二次回归至少需要 3 组有效数据点" };
  }
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  let sy = 0;
  let sxy = 0;
  let sx2y = 0;
  for (const p of valid) {
    const x = p.x;
    const x2 = x * x;
    s0 += 1;
    s1 += x;
    s2 += x2;
    s3 += x2 * x;
    s4 += x2 * x2;
    sy += p.y;
    sxy += x * p.y;
    sx2y += x2 * p.y;
  }
  const sol = solveLinearSystem(
    [
      [s4, s3, s2],
      [s3, s2, s1],
      [s2, s1, s0],
    ],
    [sx2y, sxy, sy],
  );
  if (!sol) {
    return { ok: false, error: "数据点共线或 x 重复过多，无法拟合二次曲线" };
  }
  const [a, b, c] = sol;
  const evaluate = (x: number) => a * x * x + b * x + c;
  const r2 = computeR2(valid, evaluate);
  const signB = b >= 0 ? `+ ${fmtCoeff(b)}x` : `- ${fmtCoeff(Math.abs(b))}x`;
  const signC = c >= 0 ? `+ ${fmtCoeff(c)}` : `- ${fmtCoeff(Math.abs(c))}`;
  return {
    ok: true,
    type: "quadratic",
    coefficients: [a, b, c],
    r2,
    equation: `y = ${fmtCoeff(a)}x² ${signB} ${signC}`,
    evaluate,
  };
}

/**
 * 指数回归：y = a * e^(b*x)（要求全部 y > 0）
 */
export function fitExponentialRegression(
  points: readonly { x: number; y: number }[],
): RegressionResult {
  const valid = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (valid.length < 2) {
    return { ok: false, error: "指数回归至少需要 2 组有效数据点" };
  }
  if (valid.some((p) => p.y <= 0)) {
    return { ok: false, error: "指数回归要求所有数据点的 y 值严格大于 0" };
  }
  const logPts = valid.map((p) => ({ x: p.x, y: Math.log(p.y) }));
  const lin = fitLinearRegression(logPts);
  if (!lin.ok) {
    return { ok: false, error: lin.error };
  }
  const [b, lnA] = lin.coefficients;
  const a = Math.exp(lnA);
  const evaluate = (x: number) => a * Math.exp(b * x);
  const r2 = computeR2(valid, evaluate);
  return {
    ok: true,
    type: "exponential",
    coefficients: [a, b],
    r2,
    equation: `y = ${fmtCoeff(a)} · e^(${fmtCoeff(b)}x)`,
    evaluate,
  };
}

export function fitRegression(
  type: RegressionModelType,
  points: readonly { x: number; y: number }[],
): RegressionResult {
  if (type === "linear") return fitLinearRegression(points);
  if (type === "quadratic") return fitQuadraticRegression(points);
  return fitExponentialRegression(points);
}

/* ==========================================================================
 * 2. 概率分布引擎：正态分布 N(μ, σ²) 与二项分布 B(n, p)
 * ========================================================================== */

/**
 * 高精度误差函数 erf(x)（Abramowitz & Stegun 7.1.26，最大误差 < 1.5e-7）。
 */
export function erfApprox(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const poly = ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t;
  const y = 1 - poly * Math.exp(-ax * ax);
  return sign * y;
}

export function normalPdf(x: number, mean = 0, stdDev = 1): number {
  if (!Number.isFinite(x) || !Number.isFinite(mean) || !Number.isFinite(stdDev) || stdDev <= 0) {
    return NaN;
  }
  const z = (x - mean) / stdDev;
  return Math.exp(-0.5 * z * z) / (stdDev * Math.sqrt(2 * Math.PI));
}

export function normalCdf(x: number, mean = 0, stdDev = 1): number {
  if (!Number.isFinite(x) || !Number.isFinite(mean) || !Number.isFinite(stdDev) || stdDev <= 0) {
    return NaN;
  }
  const z = (x - mean) / (stdDev * Math.SQRT2);
  return 0.5 * (1 + erfApprox(z));
}

export function normalRangeProbability(a: number, b: number, mean = 0, stdDev = 1): number {
  if (stdDev <= 0 || !Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  return Math.max(0, Math.min(1, normalCdf(hi, mean, stdDev) - normalCdf(lo, mean, stdDev)));
}

function logFactorial(n: number): number {
  let acc = 0;
  for (let i = 2; i <= n; i += 1) {
    acc += Math.log(i);
  }
  return acc;
}

export function binomialPmf(k: number, n: number, p: number): number {
  if (
    !Number.isInteger(n) ||
    !Number.isInteger(k) ||
    n < 1 ||
    n > 200 ||
    k < 0 ||
    k > n ||
    !Number.isFinite(p) ||
    p < 0 ||
    p > 1
  ) {
    return 0;
  }
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  const logComb = logFactorial(n) - logFactorial(k) - logFactorial(n - k);
  return Math.exp(logComb + k * Math.log(p) + (n - k) * Math.log(1 - p));
}

export function binomialRangeProbability(a: number, b: number, n: number, p: number): number {
  if (!Number.isInteger(n) || n < 1 || p < 0 || p > 1) return NaN;
  const lo = Math.max(0, Math.ceil(Math.min(a, b)));
  const hi = Math.min(n, Math.floor(Math.max(a, b)));
  let sum = 0;
  for (let k = lo; k <= hi; k += 1) {
    sum += binomialPmf(k, n, p);
  }
  return Math.max(0, Math.min(1, sum));
}

/* ==========================================================================
 * 3. 矩阵计算器引擎（2×2 与 3×3）
 * ========================================================================== */

export type MatrixData = number[][];

export type MatrixResult =
  | { ok: true; matrix: MatrixData }
  | { ok: false; error: string };

export type ScalarMatrixResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

function isValidSquareMatrix(M: MatrixData): boolean {
  const n = M.length;
  if (n !== 2 && n !== 3) return false;
  return M.every((row) => row.length === n && row.every((v) => Number.isFinite(v)));
}

export function matrixAdd(A: MatrixData, B: MatrixData): MatrixResult {
  if (!isValidSquareMatrix(A) || !isValidSquareMatrix(B) || A.length !== B.length) {
    return { ok: false, error: "矩阵维度不匹配或包含非法数值" };
  }
  return {
    ok: true,
    matrix: A.map((row, i) => row.map((val, j) => val + B[i][j])),
  };
}

export function matrixSubtract(A: MatrixData, B: MatrixData): MatrixResult {
  if (!isValidSquareMatrix(A) || !isValidSquareMatrix(B) || A.length !== B.length) {
    return { ok: false, error: "矩阵维度不匹配或包含非法数值" };
  }
  return {
    ok: true,
    matrix: A.map((row, i) => row.map((val, j) => val - B[i][j])),
  };
}

export function matrixScale(A: MatrixData, scalar: number): MatrixResult {
  if (!isValidSquareMatrix(A) || !Number.isFinite(scalar)) {
    return { ok: false, error: "矩阵或标量包含非法数值" };
  }
  return {
    ok: true,
    matrix: A.map((row) => row.map((val) => val * scalar)),
  };
}

export function matrixMultiply(A: MatrixData, B: MatrixData): MatrixResult {
  if (!isValidSquareMatrix(A) || !isValidSquareMatrix(B) || A.length !== B.length) {
    return { ok: false, error: "矩阵维度不匹配或包含非法数值" };
  }
  const n = A.length;
  const out: MatrixData = Array.from({ length: n }, () => Array(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      let sum = 0;
      for (let k = 0; k < n; k += 1) {
        sum += A[i][k] * B[k][j];
      }
      out[i][j] = sum;
    }
  }
  return { ok: true, matrix: out };
}

export function matrixTranspose(A: MatrixData): MatrixResult {
  if (!isValidSquareMatrix(A)) {
    return { ok: false, error: "仅支持 2×2 或 3×3 有效方阵" };
  }
  const n = A.length;
  const out: MatrixData = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => A[j][i]),
  );
  return { ok: true, matrix: out };
}

export function matrixDeterminant(A: MatrixData): ScalarMatrixResult {
  if (!isValidSquareMatrix(A)) {
    return { ok: false, error: "仅支持 2×2 或 3×3 有效方阵" };
  }
  if (A.length === 2) {
    return { ok: true, value: A[0][0] * A[1][1] - A[0][1] * A[1][0] };
  }
  const det =
    A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) -
    A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) +
    A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
  return { ok: true, value: det };
}

export function matrixInverse(A: MatrixData): MatrixResult {
  const detRes = matrixDeterminant(A);
  if (!detRes.ok) return detRes;
  const det = detRes.value;
  if (Math.abs(det) < 1e-10) {
    return { ok: false, error: "矩阵行列式 det(A) = 0，为奇异矩阵，不存在逆矩阵" };
  }
  if (A.length === 2) {
    return {
      ok: true,
      matrix: [
        [A[1][1] / det, -A[0][1] / det],
        [-A[1][0] / det, A[0][0] / det],
      ],
    };
  }
  const c00 = A[1][1] * A[2][2] - A[1][2] * A[2][1];
  const c01 = -(A[1][0] * A[2][2] - A[1][2] * A[2][0]);
  const c02 = A[1][0] * A[2][1] - A[1][1] * A[2][0];

  const c10 = -(A[0][1] * A[2][2] - A[0][2] * A[2][1]);
  const c11 = A[0][0] * A[2][2] - A[0][2] * A[2][0];
  const c12 = -(A[0][0] * A[2][1] - A[0][1] * A[2][0]);

  const c20 = A[0][1] * A[1][2] - A[0][2] * A[1][1];
  const c21 = -(A[0][0] * A[1][2] - A[0][2] * A[1][0]);
  const c22 = A[0][0] * A[1][1] - A[0][1] * A[1][0];

  // 伴随矩阵（代数余子式矩阵的转置）除以 det
  return {
    ok: true,
    matrix: [
      [c00 / det, c10 / det, c20 / det],
      [c01 / det, c11 / det, c21 / det],
      [c02 / det, c12 / det, c22 / det],
    ],
  };
}
