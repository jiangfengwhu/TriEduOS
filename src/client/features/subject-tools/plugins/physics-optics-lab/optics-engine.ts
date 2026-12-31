import type { LensType } from "../../types";

/* ==========================================================================
 * 实验 A：凸透镜 / 凹透镜成像规律引擎（薄透镜公式 1/u + 1/v = 1/f）
 * ========================================================================== */

export interface ThinLensParams {
  lensType: LensType;
  objectDistanceCm: number; // u > 0
  focalLengthCm: number; // |f| > 0
  objectHeightCm: number; // h > 0
}

export interface ThinLensResult {
  signedFocalCm: number;
  noImage: boolean;
  imageDistanceCm: number | null; // v > 0 实像在右侧，v < 0 虚像在左侧
  magnification: number | null; // m = -v / u
  imageHeightCm: number | null; // h' = m * h
  isReal: boolean | null;
  isUpright: boolean | null;
  sizeClass: "magnified" | "equal" | "diminished" | null;
  natureSummaryZh: string;
  applicationZh: string;
}

export function solveThinLens(params: ThinLensParams): ThinLensResult {
  const u = Math.max(0.5, params.objectDistanceCm);
  const fMag = Math.max(1, params.focalLengthCm);
  const h = Math.max(0.5, params.objectHeightCm);
  const f = params.lensType === "convex" ? fMag : -fMag;

  if (params.lensType === "convex" && Math.abs(u - f) < 0.05) {
    return {
      signedFocalCm: f,
      noImage: true,
      imageDistanceCm: null,
      magnification: null,
      imageHeightCm: null,
      isReal: null,
      isUpright: null,
      sizeClass: null,
      natureSummaryZh: "u = f 临界状态：折射光线互相平行，不成像（成像于无穷远）",
      applicationZh: "平行光源 / 探照灯",
    };
  }

  const v = (u * f) / (u - f);
  const m = -v / u;
  const hPrime = m * h;
  const isReal = v > 0;
  const isUpright = m > 0;
  const absM = Math.abs(m);
  const sizeClass: "magnified" | "equal" | "diminished" =
    absM > 1.02 ? "magnified" : absM < 0.98 ? "diminished" : "equal";

  const sizeLabel =
    sizeClass === "magnified" ? "放大" : sizeClass === "diminished" ? "缩小" : "等大";
  const orientationLabel = isUpright ? "正立" : "倒立";
  const realLabel = isReal ? "实像" : "虚像";

  let applicationZh = "光学成像系统";
  if (params.lensType === "concave") {
    applicationZh = "近视眼镜（发散光线，始终成正立缩小虚像）";
  } else if (!isReal) {
    applicationZh = "放大镜（u < f）";
  } else if (sizeClass === "diminished") {
    applicationZh = "照相机（u > 2f）";
  } else if (sizeClass === "equal") {
    applicationZh = "测焦距 / 1:1 复刻（u = 2f）";
  } else {
    applicationZh = "投影仪 / 幻灯机（f < u < 2f）";
  }

  return {
    signedFocalCm: f,
    noImage: false,
    imageDistanceCm: v,
    magnification: m,
    imageHeightCm: hPrime,
    isReal,
    isUpright,
    sizeClass,
    natureSummaryZh: `${orientationLabel} · ${sizeLabel} · ${realLabel}`,
    applicationZh,
  };
}

/* ==========================================================================
 * 实验 B：光的反射与折射（斯涅尔定律 n₁ sinθ₁ = n₂ sinθ₂ 与全反射）
 * ========================================================================== */

export interface OpticalMediumPreset {
  id: "air" | "water" | "glass" | "diamond";
  labelZh: string;
  n: number;
}

export const OPTICAL_MEDIUM_PRESETS: readonly OpticalMediumPreset[] = [
  { id: "air", labelZh: "空气 1.00", n: 1.0 },
  { id: "water", labelZh: "水 1.33", n: 1.33 },
  { id: "glass", labelZh: "普通玻璃 1.50", n: 1.5 },
  { id: "diamond", labelZh: "金刚石 2.42", n: 2.42 },
];

export interface SnellRefractionParams {
  incidentAngleDeg: number; // 0 - 89°
  n1: number;
  n2: number;
}

export interface SnellRefractionResult {
  incidentAngleDeg: number;
  reflectionAngleDeg: number;
  refractedAngleDeg: number | null;
  criticalAngleDeg: number | null;
  isTotalInternalReflection: boolean;
  /** 折射角与入射角的偏折差值（度） */
  deviationDeg: number | null;
}

export function solveSnellRefraction(params: SnellRefractionParams): SnellRefractionResult {
  const theta1Deg = Math.min(89, Math.max(0, params.incidentAngleDeg));
  const n1 = Math.max(1.0, params.n1);
  const n2 = Math.max(1.0, params.n2);
  const theta1Rad = (theta1Deg * Math.PI) / 180;

  const criticalAngleDeg = n1 > n2 ? (Math.asin(n2 / n1) * 180) / Math.PI : null;
  const sinTheta2 = (n1 / n2) * Math.sin(theta1Rad);

  if (n1 > n2 && (sinTheta2 >= 1 - 1e-9 || (criticalAngleDeg !== null && theta1Deg >= criticalAngleDeg - 1e-6))) {
    return {
      incidentAngleDeg: theta1Deg,
      reflectionAngleDeg: theta1Deg,
      refractedAngleDeg: null,
      criticalAngleDeg,
      isTotalInternalReflection: true,
      deviationDeg: null,
    };
  }

  const clampedSin = Math.min(1, Math.max(-1, sinTheta2));
  const refractedAngleDeg = (Math.asin(clampedSin) * 180) / Math.PI;

  return {
    incidentAngleDeg: theta1Deg,
    reflectionAngleDeg: theta1Deg,
    refractedAngleDeg,
    criticalAngleDeg,
    isTotalInternalReflection: false,
    deviationDeg: Math.abs(theta1Deg - refractedAngleDeg),
  };
}
