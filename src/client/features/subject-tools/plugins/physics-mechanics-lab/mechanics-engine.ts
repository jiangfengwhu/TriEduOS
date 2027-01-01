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
