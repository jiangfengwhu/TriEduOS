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

/* ==========================================================================
 * 实验 C：平面镜与球面镜（凹面镜 / 凸面镜）成像引擎
 * ========================================================================== */

export type MirrorType = "plane" | "concave" | "convex";

export interface MirrorImagingParams {
  mirrorType: MirrorType;
  objectDistanceCm: number; // u > 0
  curvatureRadiusCm: number; // R > 0（平面镜忽略），f = R/2
  objectHeightCm: number; // h > 0
}

export interface MirrorImagingResult {
  mirrorType: MirrorType;
  focalLengthCm: number | null; // 平面镜为 null（∞），凹面镜 +R/2，凸面镜 -R/2
  noImage: boolean;
  /** 像距 v：v > 0 实像（镜前同侧），v < 0 虚像（镜后） */
  imageDistanceCm: number | null;
  magnification: number | null;
  imageHeightCm: number | null;
  isReal: boolean | null;
  isUpright: boolean | null;
  natureSummaryZh: string;
}

export function solveMirrorImaging(params: MirrorImagingParams): MirrorImagingResult {
  const u = Math.max(1, params.objectDistanceCm);
  const R = Math.max(4, params.curvatureRadiusCm);
  const h = Math.max(0.5, params.objectHeightCm);

  if (params.mirrorType === "plane") {
    return {
      mirrorType: "plane",
      focalLengthCm: null,
      noImage: false,
      imageDistanceCm: -u,
      magnification: 1,
      imageHeightCm: h,
      isReal: false,
      isUpright: true,
      natureSummaryZh: "正立 · 等大 · 虚像（像与物关于镜面对称）",
    };
  }

  const f = params.mirrorType === "concave" ? R / 2 : -R / 2;
  if (params.mirrorType === "concave" && Math.abs(u - f) < 0.05) {
    return {
      mirrorType: "concave",
      focalLengthCm: f,
      noImage: true,
      imageDistanceCm: null,
      magnification: null,
      imageHeightCm: null,
      isReal: null,
      isUpright: null,
      natureSummaryZh: "u = f 临界状态：反射光平行射出，不成像（探照灯原理）",
    };
  }

  const v = (u * f) / (u - f);
  const m = -v / u;
  const hPrime = m * h;
  const isReal = v > 0;
  const isUpright = m > 0;
  const absM = Math.abs(m);
  const sizeLabel = absM > 1.02 ? "放大" : absM < 0.98 ? "缩小" : "等大";

  return {
    mirrorType: params.mirrorType,
    focalLengthCm: f,
    noImage: false,
    imageDistanceCm: v,
    magnification: m,
    imageHeightCm: hPrime,
    isReal,
    isUpright,
    natureSummaryZh: `${isUpright ? "正立" : "倒立"} · ${sizeLabel} · ${isReal ? "实像（镜前）" : "虚像（镜后）"}`,
  };
}

/* ==========================================================================
 * 实验 D-1：三棱镜柯西色散（Cauchy Dispersion）
 * ========================================================================== */

export interface PrismGlassPreset {
  id: "crown" | "flint";
  labelZh: string;
  /** 柯西系数 A */
  cauchyA: number;
  /** 柯西系数 B（单位 μm²） */
  cauchyB: number;
}

export const PRISM_GLASS_PRESETS: readonly PrismGlassPreset[] = [
  { id: "crown", labelZh: "冕牌玻璃 (BK7)", cauchyA: 1.5046, cauchyB: 0.0042 },
  { id: "flint", labelZh: "重火石玻璃 (SF10)", cauchyA: 1.701, cauchyB: 0.0138 },
];

export interface SpectralBand {
  id: string;
  labelZh: string;
  wavelengthNm: number;
  colorHex: string;
}

export const VISIBLE_SPECTRUM_7: readonly SpectralBand[] = [
  { id: "red", labelZh: "红", wavelengthNm: 680, colorHex: "#dc2626" },
  { id: "orange", labelZh: "橙", wavelengthNm: 605, colorHex: "#ea580c" },
  { id: "yellow", labelZh: "黄", wavelengthNm: 580, colorHex: "#ca8a04" },
  { id: "green", labelZh: "绿", wavelengthNm: 530, colorHex: "#16a34a" },
  { id: "cyan", labelZh: "青", wavelengthNm: 490, colorHex: "#0891b2" },
  { id: "blue", labelZh: "蓝", wavelengthNm: 450, colorHex: "#2563eb" },
  { id: "violet", labelZh: "紫", wavelengthNm: 405, colorHex: "#7c3aed" },
];

export function cauchyRefractiveIndex(
  wavelengthNm: number,
  cauchyA: number,
  cauchyB: number,
): number {
  const lambdaUm = Math.max(0.35, wavelengthNm / 1000);
  return cauchyA + cauchyB / (lambdaUm * lambdaUm);
}

export interface PrismRayResult {
  id: string;
  labelZh: string;
  wavelengthNm: number;
  colorHex: string;
  n: number;
  r1Deg: number;
  r2Deg: number;
  exitAngleDeg: number | null;
  deviationDeg: number | null;
  isTirInside: boolean;
}

export function solvePrismDispersion(params: {
  apexAngleDeg: number;
  incidentAngleDeg: number;
  glassId: "crown" | "flint";
}): PrismRayResult[] {
  const glass =
    PRISM_GLASS_PRESETS.find((g) => g.id === params.glassId) ?? PRISM_GLASS_PRESETS[0];
  const A = Math.min(75, Math.max(30, params.apexAngleDeg));
  const i1 = Math.min(82, Math.max(15, params.incidentAngleDeg));
  const i1Rad = (i1 * Math.PI) / 180;

  return VISIBLE_SPECTRUM_7.map((band) => {
    const n = cauchyRefractiveIndex(band.wavelengthNm, glass.cauchyA, glass.cauchyB);
    const sinR1 = Math.min(1, Math.sin(i1Rad) / n);
    const r1Deg = (Math.asin(sinR1) * 180) / Math.PI;
    const r2Deg = A - r1Deg;
    const sinI2 = n * Math.sin((r2Deg * Math.PI) / 180);

    if (sinI2 >= 1 - 1e-6 || r2Deg <= 0) {
      return {
        ...band,
        n,
        r1Deg,
        r2Deg,
        exitAngleDeg: null,
        deviationDeg: null,
        isTirInside: true,
      };
    }

    const exitAngleDeg = (Math.asin(sinI2) * 180) / Math.PI;
    const deviationDeg = i1 + exitAngleDeg - A;
    return {
      ...band,
      n,
      r1Deg,
      r2Deg,
      exitAngleDeg,
      deviationDeg,
      isTirInside: false,
    };
  });
}

/* ==========================================================================
 * 实验 D-2：杨氏双缝干涉与真实可见光谱 RGB 映射
 * ========================================================================== */

/**
 * 将可见光波长 λ ∈ [380, 750] nm 转换为近似真实视觉 RGB 十六进制颜色。
 */
export function wavelengthToRgb(wavelengthNm: number): string {
  const wl = Math.min(750, Math.max(380, wavelengthNm));
  let r = 0;
  let g = 0;
  let b = 0;

  if (wl < 440) {
    r = -(wl - 440) / (440 - 380);
    g = 0;
    b = 1;
  } else if (wl < 490) {
    r = 0;
    g = (wl - 440) / (490 - 440);
    b = 1;
  } else if (wl < 510) {
    r = 0;
    g = 1;
    b = -(wl - 510) / (510 - 490);
  } else if (wl < 580) {
    r = (wl - 510) / (580 - 510);
    g = 1;
    b = 0;
  } else if (wl < 645) {
    r = 1;
    g = -(wl - 645) / (645 - 580);
    b = 0;
  } else {
    r = 1;
    g = 0;
    b = 0;
  }

  let factor = 1;
  if (wl < 420) factor = 0.35 + (0.65 * (wl - 380)) / (420 - 380);
  else if (wl > 700) factor = 0.35 + (0.65 * (750 - wl)) / (750 - 700);

  const toHex = (c: number) => {
    const val = Math.round(255 * Math.pow(Math.max(0, c * factor), 0.8));
    return val.toString(16).padStart(2, "0");
  };
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export interface DoubleSlitParams {
  wavelengthNm: number; // 380 - 750 nm
  slitSeparationMm: number; // d (mm)
  screenDistanceM: number; // L (m)
  /** 单缝宽度 a (mm)，用于叠加单缝衍射包络（可选） */
  slitWidthMm?: number;
}

export interface DoubleSlitSample {
  yMm: number;
  intensity: number; // 0 - 1
}

export interface DoubleSlitResult {
  fringeSpacingMm: number; // Δx = Lλ/d (mm)
  colorHex: string;
  samples: DoubleSlitSample[];
}

export function solveDoubleSlitInterference(
  params: DoubleSlitParams,
  screenHalfHeightMm = 12,
  count = 161,
): DoubleSlitResult {
  const lambdaNm = Math.min(750, Math.max(380, params.wavelengthNm));
  const dMm = Math.max(0.05, params.slitSeparationMm);
  const LM = Math.max(0.2, params.screenDistanceM);
  const aMm = Math.max(0.01, params.slitWidthMm ?? dMm * 0.2);

  // Δx (mm) = (L [m] * λ [nm] * 1e-9 [m/nm]) / (d [mm] * 1e-3 [m/mm]) * 1000 [mm/m] = L * λ * 1e-3 / d
  const fringeSpacingMm = (LM * lambdaNm * 1e-3) / dMm;
  const colorHex = wavelengthToRgb(lambdaNm);
  const n = Math.max(21, count);
  const samples: DoubleSlitSample[] = [];

  for (let i = 0; i < n; i += 1) {
    const yMm = -screenHalfHeightMm + (i / (n - 1)) * 2 * screenHalfHeightMm;
    const phi = (Math.PI * yMm) / fringeSpacingMm;
    const interference = Math.cos(phi) ** 2;
    const beta = (Math.PI * aMm * yMm) / (LM * lambdaNm * 1e-3);
    const sinc = Math.abs(beta) < 1e-6 ? 1 : Math.sin(beta) / beta;
    const intensity = interference * (0.25 + 0.75 * sinc * sinc);
    samples.push({ yMm, intensity: Math.min(1, Math.max(0, intensity)) });
  }

  return {
    fringeSpacingMm,
    colorHex,
    samples,
  };
}

/* ==========================================================================
 * 实验 E-1：机械波与驻波（Wave on a String）
 * ========================================================================== */

export type StringWaveMode = "continuous" | "pulse";
export type StringEndBoundary = "fixed" | "free" | "none";

export interface StringWaveParams {
  waveMode: StringWaveMode;
  boundary: StringEndBoundary;
  amplitude: number; // 0.2 - 1.5
  frequencyHz: number; // 0.5 - 4.0 Hz
  waveSpeed: number; // 1.0 - 6.0 m/s
  damping: number; // 0 - 0.5
  stringLengthM: number; // 默认 4 m
}

export interface StringWaveSample {
  xM: number;
  yIncident: number;
  yReflected: number;
  yTotal: number;
}

export interface StringWaveFrame {
  wavelengthM: number;
  samples: StringWaveSample[];
  nodePositionsM: number[];
  antinodePositionsM: number[];
}

export function sampleStringWave(
  params: StringWaveParams,
  timeSec: number,
  count = 121,
): StringWaveFrame {
  const L = Math.max(1, params.stringLengthM);
  const f = Math.max(0.2, params.frequencyHz);
  const v = Math.max(0.5, params.waveSpeed);
  const A = Math.max(0.1, params.amplitude);
  const damp = Math.max(0, params.damping);
  const wavelengthM = v / f;
  const k = (2 * Math.PI) / wavelengthM;
  const omega = 2 * Math.PI * f;
  const reflectSign = params.boundary === "fixed" ? -1 : params.boundary === "free" ? 1 : 0;

  const pulseAt = (s: number) => {
    const sigma = 0.28;
    return A * Math.exp(-((s * s) / (2 * sigma * sigma)));
  };

  const samples: StringWaveSample[] = [];
  const n = Math.max(25, count);
  for (let i = 0; i < n; i += 1) {
    const x = (i / (n - 1)) * L;
    const attInc = Math.exp(-damp * x * 0.25);
    const attRef = Math.exp(-damp * (2 * L - x) * 0.25);
    let yInc = 0;
    let yRef = 0;

    if (params.waveMode === "continuous") {
      yInc = A * attInc * Math.sin(omega * timeSec - k * x);
      if (reflectSign !== 0) {
        yRef = reflectSign * A * attRef * Math.sin(omega * timeSec - k * (2 * L - x));
      }
    } else {
      const cycleT = timeSec % ((2 * L + 1.2) / v);
      const centerInc = v * cycleT;
      yInc = attInc * pulseAt(x - centerInc);
      if (reflectSign !== 0) {
        const centerRef = 2 * L - v * cycleT;
        yRef = reflectSign * attRef * pulseAt(x - centerRef);
      }
    }

    samples.push({
      xM: x,
      yIncident: yInc,
      yReflected: yRef,
      yTotal: yInc + yRef,
    });
  }

  // 连续波存在反射端时标注驻波波节与波腹
  const nodePositionsM: number[] = [];
  const antinodePositionsM: number[] = [];
  if (params.waveMode === "continuous" && reflectSign !== 0) {
    const halfLambda = wavelengthM / 2;
    if (params.boundary === "fixed") {
      // 固定端 x = L 必为波节：L - x = n * λ/2
      for (let m = 0; ; m += 1) {
        const nx = L - m * halfLambda;
        if (nx < 0) break;
        nodePositionsM.push(nx);
        const ax = L - (m + 0.5) * halfLambda;
        if (ax >= 0) antinodePositionsM.push(ax);
      }
    } else {
      // 自由端 x = L 必为波腹：L - x = n * λ/2 为波腹
      for (let m = 0; ; m += 1) {
        const ax = L - m * halfLambda;
        if (ax < 0) break;
        antinodePositionsM.push(ax);
        const nx = L - (m + 0.5) * halfLambda;
        if (nx >= 0) nodePositionsM.push(nx);
      }
    }
  }

  return {
    wavelengthM,
    samples,
    nodePositionsM,
    antinodePositionsM,
  };
}

/* ==========================================================================
 * 实验 E-2：多普勒效应（Doppler Effect）
 * ========================================================================== */

export interface DopplerParams {
  sourceSpeedMs: number; // v_s (m/s)
  waveSpeedMs: number; // v (m/s)，默认声速 340
  sourceFreqHz: number; // f_0 (Hz)
}

export interface DopplerResult {
  machNumber: number;
  isSupersonic: boolean;
  isSonic: boolean;
  /** 观察者在波源前方（波源靠近）接收到的频率 f'，超音速/音速时为 null */
  approachingFreqHz: number | null;
  /** 观察者在波源后方（波源远离）接收到的频率 f' */
  recedingFreqHz: number;
  /** 压缩后的前方波长 λ_front (m) */
  frontWavelengthM: number | null;
  /** 拉伸后的后方波长 λ_back (m) */
  backWavelengthM: number;
  /** 马赫锥半顶角（度，仅超音速时有效） */
  machConeHalfAngleDeg: number | null;
}

export function solveDopplerEffect(params: DopplerParams): DopplerResult {
  const v = Math.max(50, params.waveSpeedMs);
  const vs = Math.max(0, params.sourceSpeedMs);
  const f0 = Math.max(20, params.sourceFreqHz);
  const machNumber = vs / v;
  const isSonic = Math.abs(machNumber - 1) < 0.02;
  const isSupersonic = machNumber >= 1.02;

  const approachingFreqHz =
    machNumber < 0.98 ? f0 * (v / (v - vs)) : null;
  const recedingFreqHz = f0 * (v / (v + vs));
  const frontWavelengthM = machNumber < 0.98 ? (v - vs) / f0 : null;
  const backWavelengthM = (v + vs) / f0;
  const machConeHalfAngleDeg = isSupersonic
    ? (Math.asin(Math.min(1, v / vs)) * 180) / Math.PI
    : null;

  return {
    machNumber,
    isSupersonic,
    isSonic,
    approachingFreqHz,
    recedingFreqHz,
    frontWavelengthM,
    backWavelengthM,
    machConeHalfAngleDeg,
  };
}

