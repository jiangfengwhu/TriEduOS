export interface GravityPreset {
  id: "earth" | "moon" | "mars";
  labelZh: string;
  g: number;
}

export const GRAVITY_PRESETS: readonly GravityPreset[] = [
  { id: "earth", labelZh: "地球 9.8", g: 9.8 },
  { id: "moon", labelZh: "月球 1.62", g: 1.62 },
  { id: "mars", labelZh: "火星 3.71", g: 3.71 },
];

/* ==========================================================================
 * 实验 A：斜面受力与滑动仿真引擎
 * ========================================================================== */

export interface InclinedPlaneParams {
  angleDeg: number;
  massKg: number;
  frictionCoeff: number;
  gravity: number;
  rampLengthM?: number;
}

export interface InclinedPlaneResult {
  gravityN: number;
  parallelForceN: number;
  normalForceN: number;
  maxStaticFrictionN: number;
  frictionForceN: number;
  netForceN: number;
  accelerationMs2: number;
  status: "static" | "sliding";
  velocityMs: number;
  displacementM: number;
  reachedBottom: boolean;
  timeToBottomSec: number | null;
}

export function solveInclinedPlane(
  params: InclinedPlaneParams,
  timeSec = 0,
): InclinedPlaneResult {
  const theta = (params.angleDeg * Math.PI) / 180;
  const rampLengthM = params.rampLengthM ?? 10;
  const g = Math.max(0.1, params.gravity);
  const m = Math.max(0.1, params.massKg);
  const mu = Math.max(0, params.frictionCoeff);

  const gravityN = m * g;
  const parallelForceN = gravityN * Math.sin(theta);
  const normalForceN = gravityN * Math.cos(theta);
  const maxStaticFrictionN = mu * normalForceN;

  if (parallelForceN <= maxStaticFrictionN + 1e-9) {
    return {
      gravityN,
      parallelForceN,
      normalForceN,
      maxStaticFrictionN,
      frictionForceN: parallelForceN,
      netForceN: 0,
      accelerationMs2: 0,
      status: "static",
      velocityMs: 0,
      displacementM: 0,
      reachedBottom: false,
      timeToBottomSec: null,
    };
  }

  const frictionForceN = maxStaticFrictionN;
  const netForceN = parallelForceN - frictionForceN;
  const accelerationMs2 = netForceN / m;
  const timeToBottomSec = Math.sqrt((2 * rampLengthM) / accelerationMs2);
  const t = Math.max(0, timeSec);
  const clampedT = Math.min(t, timeToBottomSec);
  const displacementM = Math.min(rampLengthM, 0.5 * accelerationMs2 * clampedT * clampedT);
  const velocityMs = accelerationMs2 * clampedT;
  const reachedBottom = t >= timeToBottomSec;

  return {
    gravityN,
    parallelForceN,
    normalForceN,
    maxStaticFrictionN,
    frictionForceN,
    netForceN,
    accelerationMs2,
    status: "sliding",
    velocityMs,
    displacementM,
    reachedBottom,
    timeToBottomSec,
  };
}

/* ==========================================================================
 * 实验 B：单摆周期与能量守恒仿真引擎（4 阶 Runge-Kutta 数值积分）
 * ========================================================================== */

export interface PendulumParams {
  lengthM: number;
  massKg: number;
  initialAngleDeg: number;
  damping: number;
  gravity: number;
}

export interface PendulumState {
  thetaRad: number;
  omegaRadS: number;
  timeSec: number;
}

export interface PendulumEnergy {
  kineticJ: number;
  potentialJ: number;
  totalJ: number;
  heightM: number;
  speedMs: number;
}

export function smallAnglePendulumPeriod(lengthM: number, gravity = 9.8): number {
  return 2 * Math.PI * Math.sqrt(Math.max(0.05, lengthM) / Math.max(0.1, gravity));
}

export function stepPendulumRK4(
  current: PendulumState,
  dt: number,
  params: Pick<PendulumParams, "lengthM" | "damping" | "gravity">,
): PendulumState {
  const L = Math.max(0.05, params.lengthM);
  const g = Math.max(0.1, params.gravity);
  const c = Math.max(0, params.damping);

  const accel = (theta: number, omega: number) => -(g / L) * Math.sin(theta) - c * omega;

  const { thetaRad: th, omegaRadS: om } = current;

  const k1Th = om;
  const k1Om = accel(th, om);

  const k2Th = om + 0.5 * dt * k1Om;
  const k2Om = accel(th + 0.5 * dt * k1Th, om + 0.5 * dt * k1Om);

  const k3Th = om + 0.5 * dt * k2Om;
  const k3Om = accel(th + 0.5 * dt * k2Th, om + 0.5 * dt * k2Om);

  const k4Th = om + dt * k3Om;
  const k4Om = accel(th + dt * k3Th, om + dt * k3Om);

  return {
    thetaRad: th + (dt / 6) * (k1Th + 2 * k2Th + 2 * k3Th + k4Th),
    omegaRadS: om + (dt / 6) * (k1Om + 2 * k2Om + 2 * k3Om + k4Om),
    timeSec: current.timeSec + dt,
  };
}

export function computePendulumEnergy(
  state: Pick<PendulumState, "thetaRad" | "omegaRadS">,
  params: Pick<PendulumParams, "lengthM" | "massKg" | "gravity">,
): PendulumEnergy {
  const L = Math.max(0.05, params.lengthM);
  const m = Math.max(0.05, params.massKg);
  const g = Math.max(0.1, params.gravity);
  const heightM = L * (1 - Math.cos(state.thetaRad));
  const speedMs = Math.abs(L * state.omegaRadS);
  const potentialJ = m * g * heightM;
  const kineticJ = 0.5 * m * speedMs * speedMs;
  return {
    kineticJ,
    potentialJ,
    totalJ: kineticJ + potentialJ,
    heightM,
    speedMs,
  };
}

/**
 * 通过 RK4 积分与过零点线性插值精确测算单摆实际摆动周期 T（支持大摆角与阻尼）。
 */
export function measurePendulumPeriodRK4(params: PendulumParams, dt = 0.002): number {
  let state: PendulumState = {
    thetaRad: (params.initialAngleDeg * Math.PI) / 180,
    omegaRadS: 0,
    timeSec: 0,
  };
  const crossings: number[] = [];
  const maxSteps = 20000;
  for (let i = 0; i < maxSteps; i += 1) {
    const next = stepPendulumRK4(state, dt, params);
    if (state.thetaRad > 0 && next.thetaRad <= 0) {
      const frac = state.thetaRad / (state.thetaRad - next.thetaRad);
      crossings.push(state.timeSec + frac * dt);
      if (crossings.length >= 2) {
        return crossings[1] - crossings[0];
      }
    }
    state = next;
  }
  return smallAnglePendulumPeriod(params.lengthM, params.gravity);
}

/* ==========================================================================
 * 实验 C：抛体运动（平抛 / 斜抛）仿真引擎
 * ========================================================================== */

export interface ProjectileParams {
  v0: number;
  angleDeg: number;
  h0: number;
  gravity: number;
  airDragEnabled: boolean;
}

export interface ProjectilePoint {
  t: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
}

export interface ProjectileSummary {
  flightTimeSec: number;
  maxHeightM: number;
  apexXM: number;
  horizontalRangeM: number;
  impactSpeedMs: number;
  points: ProjectilePoint[];
}

export function solveProjectileAnalytic(params: Omit<ProjectileParams, "airDragEnabled">): {
  flightTimeSec: number;
  maxHeightM: number;
  apexXM: number;
  horizontalRangeM: number;
} {
  const g = Math.max(0.1, params.gravity);
  const rad = (params.angleDeg * Math.PI) / 180;
  const vx0 = params.v0 * Math.cos(rad);
  const vy0 = params.v0 * Math.sin(rad);
  const h0 = Math.max(0, params.h0);

  const tApex = Math.max(0, vy0 / g);
  const maxHeightM = h0 + (vy0 > 0 ? (vy0 * vy0) / (2 * g) : 0);
  const apexXM = vx0 * tApex;
  const flightTimeSec = (vy0 + Math.sqrt(vy0 * vy0 + 2 * g * h0)) / g;
  const horizontalRangeM = vx0 * flightTimeSec;

  return {
    flightTimeSec,
    maxHeightM,
    apexXM,
    horizontalRangeM,
  };
}

const PROJECTILE_DRAG_COEFF = 0.018; // k/m (1/m)

export function simulateProjectileTrajectory(
  params: ProjectileParams,
  dt = 0.015,
): ProjectileSummary {
  const g = Math.max(0.1, params.gravity);
  const rad = (params.angleDeg * Math.PI) / 180;
  let x = 0;
  let y = Math.max(0, params.h0);
  let vx = params.v0 * Math.cos(rad);
  let vy = params.v0 * Math.sin(rad);
  let t = 0;

  const dragK = params.airDragEnabled ? PROJECTILE_DRAG_COEFF : 0;
  const accel = (cvx: number, cvy: number): [number, number] => {
    const v = Math.hypot(cvx, cvy);
    return [-dragK * v * cvx, -g - dragK * v * cvy];
  };

  const points: ProjectilePoint[] = [
    { t: 0, x, y, vx, vy, speed: Math.hypot(vx, vy) },
  ];

  // 边界情况：初始高度 h0 <= 0 且初始竖直速度 vy <= 0（如平抛或向下发射），t = 0 即位于地面
  if (y <= 0 && vy <= 0) {
    return {
      flightTimeSec: 0,
      maxHeightM: 0,
      apexXM: 0,
      horizontalRangeM: 0,
      impactSpeedMs: Math.hypot(vx, vy),
      points,
    };
  }

  let maxHeightM = y;
  let apexXM = x;

  const maxSteps = 4000;
  for (let i = 0; i < maxSteps; i += 1) {
    const [ax1, ay1] = accel(vx, vy);
    const k1x = vx;
    const k1y = vy;

    const vx2 = vx + 0.5 * dt * ax1;
    const vy2 = vy + 0.5 * dt * ay1;
    const [ax2, ay2] = accel(vx2, vy2);

    const vx3 = vx + 0.5 * dt * ax2;
    const vy3 = vy + 0.5 * dt * ay2;
    const [ax3, ay3] = accel(vx3, vy3);

    const vx4 = vx + dt * ax3;
    const vy4 = vy + dt * ay3;
    const [ax4, ay4] = accel(vx4, vy4);

    const nx = x + (dt / 6) * (k1x + 2 * vx2 + 2 * vx3 + vx4);
    const ny = y + (dt / 6) * (k1y + 2 * vy2 + 2 * vy3 + vy4);
    const nvx = vx + (dt / 6) * (ax1 + 2 * ax2 + 2 * ax3 + ax4);
    const nvy = vy + (dt / 6) * (ay1 + 2 * ay2 + 2 * ay3 + ay4);
    const nt = t + dt;

    if (ny <= 0) {
      const denom = y - ny;
      const rawFrac = denom > 1e-9 ? y / denom : 1;
      const frac = Math.min(1, Math.max(0, rawFrac));
      const lx = Math.max(0, x + frac * (nx - x));
      const lt = Math.max(0, t + frac * dt);
      const lvx = vx + frac * (nvx - vx);
      const lvy = vy + frac * (nvy - vy);
      points.push({
        t: lt,
        x: lx,
        y: 0,
        vx: lvx,
        vy: lvy,
        speed: Math.hypot(lvx, lvy),
      });
      return {
        flightTimeSec: lt,
        maxHeightM,
        apexXM,
        horizontalRangeM: lx,
        impactSpeedMs: Math.hypot(lvx, lvy),
        points,
      };
    }

    if (ny > maxHeightM) {
      maxHeightM = ny;
      apexXM = nx;
    }

    x = nx;
    y = ny;
    vx = nvx;
    vy = nvy;
    t = nt;
    points.push({ t, x, y, vx, vy, speed: Math.hypot(vx, vy) });
  }

  const last = points[points.length - 1];
  return {
    flightTimeSec: last.t,
    maxHeightM,
    apexXM,
    horizontalRangeM: last.x,
    impactSpeedMs: last.speed,
    points,
  };
}

/* ==========================================================================
 * 实验 D：胡克定律与弹簧振子（Masses & Springs / SHM）
 * ========================================================================== */

export interface SpringOscillatorParams {
  kNm: number; // 劲度系数 k (N/m)
  massKg: number; // 质量 m (kg)
  damping: number; // 阻尼系数 c (N·s/m)
  gravity: number; // 重力加速度 g (m/s²)
  initialDispM: number; // 相对平衡位置的初始拉伸位移 x0 (m)
}

export interface SpringOscillatorState {
  /** 相对静平衡位置的位移 x（向下为正，单位 m） */
  xM: number;
  vMs: number;
  aMs2: number;
  timeSec: number;
}

export interface SpringOscillatorMetrics {
  equilibriumExtM: number; // 静平衡伸长量 Δl0 = mg/k
  totalExtensionM: number; // 弹簧总伸长量 Δl = Δl0 + x
  naturalOmega: number; // ω0 = √(k/m)
  periodSec: number; // T = 2π√(m/k)
  gravityN: number;
  springForceN: number; // 向上弹力大小 k(Δl0 + x)
  netForceN: number; // 向下合力 mg - k(Δl0 + x) - c v = -kx - cv
  kineticJ: number;
  elasticPotentialJ: number; // 0.5 * k * (Δl)^2
  gravitationalPotentialJ: number; // 以平衡位置下方 1m 为参考零点
  totalEnergyJ: number;
}

export function solveSpringStaticEquilibrium(params: Pick<SpringOscillatorParams, "kNm" | "massKg" | "gravity">): {
  equilibriumExtM: number;
  naturalOmega: number;
  periodSec: number;
} {
  const k = Math.max(1, params.kNm);
  const m = Math.max(0.1, params.massKg);
  const g = Math.max(0.1, params.gravity);
  const equilibriumExtM = (m * g) / k;
  const naturalOmega = Math.sqrt(k / m);
  const periodSec = (2 * Math.PI) / naturalOmega;
  return { equilibriumExtM, naturalOmega, periodSec };
}

export function stepSpringRK4(
  current: SpringOscillatorState,
  dt: number,
  params: Pick<SpringOscillatorParams, "kNm" | "massKg" | "damping">,
): SpringOscillatorState {
  const k = Math.max(1, params.kNm);
  const m = Math.max(0.1, params.massKg);
  const c = Math.max(0, params.damping);
  const accel = (x: number, v: number) => (-k * x - c * v) / m;

  const { xM: x, vMs: v } = current;
  const k1x = v;
  const k1v = accel(x, v);

  const k2x = v + 0.5 * dt * k1v;
  const k2v = accel(x + 0.5 * dt * k1x, v + 0.5 * dt * k1v);

  const k3x = v + 0.5 * dt * k2v;
  const k3v = accel(x + 0.5 * dt * k2x, v + 0.5 * dt * k2v);

  const k4x = v + dt * k3v;
  const k4v = accel(x + dt * k3x, v + dt * k3v);

  const nx = x + (dt / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
  const nv = v + (dt / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
  return {
    xM: nx,
    vMs: nv,
    aMs2: accel(nx, nv),
    timeSec: current.timeSec + dt,
  };
}

export function computeSpringMetrics(
  state: SpringOscillatorState,
  params: SpringOscillatorParams,
): SpringOscillatorMetrics {
  const k = Math.max(1, params.kNm);
  const m = Math.max(0.1, params.massKg);
  const g = Math.max(0.1, params.gravity);
  const c = Math.max(0, params.damping);
  const { equilibriumExtM, naturalOmega, periodSec } = solveSpringStaticEquilibrium(params);
  const totalExtensionM = equilibriumExtM + state.xM;
  const gravityN = m * g;
  const springForceN = k * totalExtensionM;
  const netForceN = -k * state.xM - c * state.vMs;

  const kineticJ = 0.5 * m * state.vMs * state.vMs;
  const elasticPotentialJ = 0.5 * k * totalExtensionM * totalExtensionM;
  // 取最低参考面 hRef = 1.5m（位于平衡位置下方），重力势能 mg(hRef - x)
  const hRef = Math.max(1.5, Math.abs(params.initialDispM) + 0.6);
  const gravitationalPotentialJ = Math.max(0, m * g * (hRef - state.xM));
  const totalEnergyJ = kineticJ + elasticPotentialJ + gravitationalPotentialJ;

  return {
    equilibriumExtM,
    totalExtensionM,
    naturalOmega,
    periodSec,
    gravityN,
    springForceN,
    netForceN,
    kineticJ,
    elasticPotentialJ,
    gravitationalPotentialJ,
    totalEnergyJ,
  };
}

export interface SpringWaveformPoint {
  t: number;
  x: number;
  v: number;
  a: number;
}

export function generateSpringWaveforms(
  params: SpringOscillatorParams,
  durationSec = 4,
  samples = 120,
): SpringWaveformPoint[] {
  const count = Math.max(20, Math.min(300, Math.round(samples)));
  const dt = durationSec / (count - 1);
  let cur: SpringOscillatorState = {
    xM: params.initialDispM,
    vMs: 0,
    aMs2: (-params.kNm * params.initialDispM) / Math.max(0.1, params.massKg),
    timeSec: 0,
  };
  const out: SpringWaveformPoint[] = [{ t: 0, x: cur.xM, v: cur.vMs, a: cur.aMs2 }];
  const subSteps = 4;
  for (let i = 1; i < count; i += 1) {
    for (let s = 0; s < subSteps; s += 1) {
      cur = stepSpringRK4(cur, dt / subSteps, params);
    }
    out.push({ t: cur.timeSec, x: cur.xM, v: cur.vMs, a: cur.aMs2 });
  }
  return out;
}

/* ==========================================================================
 * 实验 E：碰撞与动量守恒实验室（Collision Lab 1D / 2D）
 * ========================================================================== */

export interface Collision1DParams {
  m1: number;
  m2: number;
  v1: number;
  v2: number;
  restitution: number; // e ∈ [0, 1]
}

export interface Collision1DResult {
  v1After: number;
  v2After: number;
  pBefore: number;
  pAfter: number;
  momentumDiff: number;
  keBeforeJ: number;
  keAfterJ: number;
  keLossJ: number;
  keLossPct: number;
}

export function solveCollision1D(params: Collision1DParams): Collision1DResult {
  const m1 = Math.max(0.1, params.m1);
  const m2 = Math.max(0.1, params.m2);
  const e = Math.min(1, Math.max(0, params.restitution));
  const { v1, v2 } = params;

  const pBefore = m1 * v1 + m2 * v2;
  const v1After = (pBefore - m2 * e * (v1 - v2)) / (m1 + m2);
  const v2After = (pBefore + m1 * e * (v1 - v2)) / (m1 + m2);
  const pAfter = m1 * v1After + m2 * v2After;

  const keBeforeJ = 0.5 * m1 * v1 * v1 + 0.5 * m2 * v2 * v2;
  const keAfterJ = 0.5 * m1 * v1After * v1After + 0.5 * m2 * v2After * v2After;
  const keLossJ = Math.max(0, keBeforeJ - keAfterJ);
  const keLossPct = keBeforeJ > 1e-9 ? (keLossJ / keBeforeJ) * 100 : 0;

  return {
    v1After,
    v2After,
    pBefore,
    pAfter,
    momentumDiff: Math.abs(pAfter - pBefore),
    keBeforeJ,
    keAfterJ,
    keLossJ,
    keLossPct,
  };
}

export interface Collision2DBall {
  x: number;
  y: number;
  vx: number;
  vy: number;
  mass: number;
  radius: number;
}

export interface Collision2DResult {
  ball1: Collision2DBall;
  ball2: Collision2DBall;
  collided: boolean;
  pxBefore: number;
  pyBefore: number;
  pxAfter: number;
  pyAfter: number;
  keBeforeJ: number;
  keAfterJ: number;
  keLossJ: number;
}

export function resolveCollision2D(
  b1: Collision2DBall,
  b2: Collision2DBall,
  restitution: number,
): Collision2DResult {
  const e = Math.min(1, Math.max(0, restitution));
  const m1 = Math.max(0.1, b1.mass);
  const m2 = Math.max(0.1, b2.mass);
  const pxBefore = m1 * b1.vx + m2 * b2.vx;
  const pyBefore = m1 * b1.vy + m2 * b2.vy;
  const keBeforeJ =
    0.5 * m1 * (b1.vx * b1.vx + b1.vy * b1.vy) +
    0.5 * m2 * (b2.vx * b2.vx + b2.vy * b2.vy);

  const dx = b2.x - b1.x;
  const dy = b2.y - b1.y;
  const dist = Math.hypot(dx, dy);
  const minDist = b1.radius + b2.radius;

  if (dist > minDist || dist < 1e-9) {
    return {
      ball1: { ...b1 },
      ball2: { ...b2 },
      collided: false,
      pxBefore,
      pyBefore,
      pxAfter: pxBefore,
      pyAfter: pyBefore,
      keBeforeJ,
      keAfterJ: keBeforeJ,
      keLossJ: 0,
    };
  }

  const nx = dx / dist;
  const ny = dy / dist;
  const rvx = b2.vx - b1.vx;
  const rvy = b2.vy - b1.vy;
  const velAlongNormal = rvx * nx + rvy * ny;

  if (velAlongNormal >= 0) {
    return {
      ball1: { ...b1 },
      ball2: { ...b2 },
      collided: false,
      pxBefore,
      pyBefore,
      pxAfter: pxBefore,
      pyAfter: pyBefore,
      keBeforeJ,
      keAfterJ: keBeforeJ,
      keLossJ: 0,
    };
  }

  const j = (-(1 + e) * velAlongNormal) / (1 / m1 + 1 / m2);
  const ix = j * nx;
  const iy = j * ny;

  const overlap = minDist - dist;
  const nb1: Collision2DBall = {
    ...b1,
    x: b1.x - nx * overlap * (m2 / (m1 + m2)),
    y: b1.y - ny * overlap * (m2 / (m1 + m2)),
    vx: b1.vx - ix / m1,
    vy: b1.vy - iy / m1,
  };
  const nb2: Collision2DBall = {
    ...b2,
    x: b2.x + nx * overlap * (m1 / (m1 + m2)),
    y: b2.y + ny * overlap * (m1 / (m1 + m2)),
    vx: b2.vx + ix / m2,
    vy: b2.vy + iy / m2,
  };

  const pxAfter = m1 * nb1.vx + m2 * nb2.vx;
  const pyAfter = m1 * nb1.vy + m2 * nb2.vy;
  const keAfterJ =
    0.5 * m1 * (nb1.vx * nb1.vx + nb1.vy * nb1.vy) +
    0.5 * m2 * (nb2.vx * nb2.vx + nb2.vy * nb2.vy);

  return {
    ball1: nb1,
    ball2: nb2,
    collided: true,
    pxBefore,
    pyBefore,
    pxAfter,
    pyAfter,
    keBeforeJ,
    keAfterJ,
    keLossJ: Math.max(0, keBeforeJ - keAfterJ),
  };
}

/* ==========================================================================
 * 实验 F：万有引力与天体轨道 / 圆周运动（Gravity and Orbits，RK4 积分）
 * ========================================================================== */

export interface OrbitState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  timeSec: number;
}

export interface OrbitDiagnostics {
  radius: number;
  speed: number;
  gravityAccel: number;
  angularMomentum: number; // h = x*vy - y*vx（比角动量）
  specificEnergy: number; // ε = v²/2 - μ/r
  eccentricity: number;
  orbitClassZh: "近圆轨道" | "椭圆轨道" | "抛物线逃逸" | "双曲线逃逸";
}

/** 归一化引力常量缩放（便于仿真坐标下 r~100、M~1 时周期约几秒） */
export const ORBIT_MU_UNIT = 12000;

export function computeCircularSpeed(centralMassRatio: number, radius: number): number {
  const mu = Math.max(0.2, centralMassRatio) * ORBIT_MU_UNIT;
  return Math.sqrt(mu / Math.max(20, radius));
}

export function computeEscapeSpeed(centralMassRatio: number, radius: number): number {
  return Math.SQRT2 * computeCircularSpeed(centralMassRatio, radius);
}

export function stepOrbitRK4(
  current: OrbitState,
  dt: number,
  centralMassRatio: number,
): OrbitState {
  const mu = Math.max(0.2, centralMassRatio) * ORBIT_MU_UNIT;
  const accel = (x: number, y: number): [number, number] => {
    const r2 = Math.max(225, x * x + y * y);
    const invR3 = 1 / (r2 * Math.sqrt(r2));
    return [-mu * x * invR3, -mu * y * invR3];
  };

  const { x, y, vx, vy } = current;
  const [ax1, ay1] = accel(x, y);
  const k1x = vx;
  const k1y = vy;

  const x2 = x + 0.5 * dt * k1x;
  const y2 = y + 0.5 * dt * k1y;
  const vx2 = vx + 0.5 * dt * ax1;
  const vy2 = vy + 0.5 * dt * ay1;
  const [ax2, ay2] = accel(x2, y2);

  const x3 = x + 0.5 * dt * vx2;
  const y3 = y + 0.5 * dt * vy2;
  const vx3 = vx + 0.5 * dt * ax2;
  const vy3 = vy + 0.5 * dt * ay2;
  const [ax3, ay3] = accel(x3, y3);

  const x4 = x + dt * vx3;
  const y4 = y + dt * vy3;
  const vx4 = vx + dt * ax3;
  const vy4 = vy + dt * ay3;
  const [ax4, ay4] = accel(x4, y4);

  return {
    x: x + (dt / 6) * (k1x + 2 * vx2 + 2 * vx3 + vx4),
    y: y + (dt / 6) * (k1y + 2 * vy2 + 2 * vy3 + vy4),
    vx: vx + (dt / 6) * (ax1 + 2 * ax2 + 2 * ax3 + ax4),
    vy: vy + (dt / 6) * (ay1 + 2 * ay2 + 2 * ay3 + ay4),
    timeSec: current.timeSec + dt,
  };
}

export function computeOrbitDiagnostics(
  state: OrbitState,
  centralMassRatio: number,
): OrbitDiagnostics {
  const mu = Math.max(0.2, centralMassRatio) * ORBIT_MU_UNIT;
  const radius = Math.max(15, Math.hypot(state.x, state.y));
  const speed = Math.hypot(state.vx, state.vy);
  const gravityAccel = mu / (radius * radius);
  const angularMomentum = state.x * state.vy - state.y * state.vx;
  const specificEnergy = 0.5 * speed * speed - mu / radius;
  const eccSq = Math.max(
    0,
    1 + (2 * specificEnergy * angularMomentum * angularMomentum) / (mu * mu),
  );
  const eccentricity = Math.sqrt(eccSq);

  let orbitClassZh: OrbitDiagnostics["orbitClassZh"] = "椭圆轨道";
  if (eccentricity < 0.05) {
    orbitClassZh = "近圆轨道";
  } else if (eccentricity < 0.98) {
    orbitClassZh = "椭圆轨道";
  } else if (eccentricity <= 1.03) {
    orbitClassZh = "抛物线逃逸";
  } else {
    orbitClassZh = "双曲线逃逸";
  }

  return {
    radius,
    speed,
    gravityAccel,
    angularMomentum,
    specificEnergy,
    eccentricity,
    orbitClassZh,
  };
}

/* ==========================================================================
 * 实验 G：浮力与流体压强（Buoyancy / Under Pressure）
 * ========================================================================== */

export interface DensityPreset {
  id: string;
  labelZh: string;
  densityKgM3: number;
}

export const MATERIAL_DENSITY_PRESETS: readonly DensityPreset[] = [
  { id: "wood", labelZh: "木块 600", densityKgM3: 600 },
  { id: "ice", labelZh: "冰块 917", densityKgM3: 917 },
  { id: "aluminum", labelZh: "铝块 2700", densityKgM3: 2700 },
  { id: "iron", labelZh: "铁块 7870", densityKgM3: 7870 },
];

export const FLUID_DENSITY_PRESETS: readonly DensityPreset[] = [
  { id: "oil", labelZh: "植物油 800", densityKgM3: 800 },
  { id: "water", labelZh: "纯水 1000", densityKgM3: 1000 },
  { id: "brine", labelZh: "浓盐水 1200", densityKgM3: 1200 },
  { id: "mercury", labelZh: "水银 13600", densityKgM3: 13600 },
];

export interface BuoyancyParams {
  objectDensityKgM3: number;
  fluidDensityKgM3: number;
  objectVolumeL: number; // 物体体积（升 L，1 L = 1e-3 m³）
  /** 浸入体积比例（0 = 完全在液面上，1 = 完全浸没） */
  submergedFraction: number;
  /** 物体底面浸入液面下的深度（m，用于流体压强计算） */
  depthM: number;
  gravity: number;
  tankAreaM2?: number;
}

export interface BuoyancyResult {
  objectMassKg: number;
  weightN: number;
  displacedVolumeL: number;
  buoyancyN: number;
  /** 弹簧测力计视重（N）：若物体完全漂浮或已达平衡则可能为 0 */
  apparentWeightN: number;
  /** 液面上升高度（cm） */
  waterRiseCm: number;
  /** 物体底面处流体表压 ΔP = ρgh（kPa） */
  gaugePressureKpa: number;
  /** 物体底面处绝对压强 P = P0 + ρgh（kPa） */
  absolutePressureKpa: number;
  /** 自由释放后的自然沉浮状态 */
  naturalState: "floating" | "suspended" | "sinking";
  naturalStateZh: "漂浮" | "悬浮" | "沉底";
  /** 自由释放时的平衡浸入比例（0–1） */
  equilibriumSubmergedFraction: number;
}

const ATMOSPHERIC_PRESSURE_KPA = 101.325;

export function solveBuoyancy(params: BuoyancyParams): BuoyancyResult {
  const rhoObj = Math.max(50, params.objectDensityKgM3);
  const rhoFluid = Math.max(100, params.fluidDensityKgM3);
  const volM3 = Math.max(0.0005, params.objectVolumeL * 1e-3);
  const g = Math.max(0.1, params.gravity);
  const subFrac = Math.min(1, Math.max(0, params.submergedFraction));
  const tankArea = Math.max(0.02, params.tankAreaM2 ?? 0.08);

  const objectMassKg = rhoObj * volM3;
  const weightN = objectMassKg * g;
  const displacedVolM3 = volM3 * subFrac;
  const displacedVolumeL = displacedVolM3 * 1000;
  const buoyancyN = rhoFluid * g * displacedVolM3;
  const apparentWeightN = Math.max(0, weightN - buoyancyN);
  const waterRiseCm = (displacedVolM3 / tankArea) * 100;

  const depthM = Math.max(0, params.depthM);
  const gaugePressureKpa = (rhoFluid * g * depthM) / 1000;
  const absolutePressureKpa = ATMOSPHERIC_PRESSURE_KPA + gaugePressureKpa;

  let naturalState: BuoyancyResult["naturalState"];
  let naturalStateZh: BuoyancyResult["naturalStateZh"];
  let equilibriumSubmergedFraction: number;

  if (Math.abs(rhoObj - rhoFluid) / rhoFluid < 0.015) {
    naturalState = "suspended";
    naturalStateZh = "悬浮";
    equilibriumSubmergedFraction = 1;
  } else if (rhoObj < rhoFluid) {
    naturalState = "floating";
    naturalStateZh = "漂浮";
    equilibriumSubmergedFraction = Math.min(1, Math.max(0.05, rhoObj / rhoFluid));
  } else {
    naturalState = "sinking";
    naturalStateZh = "沉底";
    equilibriumSubmergedFraction = 1;
  }

  return {
    objectMassKg,
    weightN,
    displacedVolumeL,
    buoyancyN,
    apparentWeightN,
    waterRiseCm,
    gaugePressureKpa,
    absolutePressureKpa,
    naturalState,
    naturalStateZh,
    equilibriumSubmergedFraction,
  };
}

