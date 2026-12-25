import { Pause, Play, RotateCcw } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n/context";
import type { MatterPhysicsConfig, StemLocale } from "./stemWorkbenchUtils";

export type { MatterPhysicsConfig };

export interface MatterPhysicsStateSnapshot {
  preset: NonNullable<MatterPhysicsConfig["preset"]>;
  angleDeg: number;
  friction: number;
  gravity: number;
  speed: number;
  x: number;
  y: number;
}

export interface MatterPhysicsCanvasProps {
  config: MatterPhysicsConfig;
  locale?: StemLocale;
  onStateChange?: (snapshot: MatterPhysicsStateSnapshot) => void;
}

interface CanvasThemePalette {
  bg: string;
  grid: string;
  staticFill: string;
  staticStroke: string;
  stringStroke: string;
  anchorFill: string;
}

function readCanvasThemePalette(): CanvasThemePalette {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return {
      bg: "#f8fafc",
      grid: "#e2e8f0",
      staticFill: "#cbd5e1",
      staticStroke: "#64748b",
      stringStroke: "#475569",
      anchorFill: "#0f172a",
    };
  }
  const style = window.getComputedStyle(document.documentElement);
  const bg = style.getPropertyValue("--surface-card").trim() || "#f8fafc";
  const grid = style.getPropertyValue("--chart-grid").trim() || "#e2e8f0";
  const staticFill = style.getPropertyValue("--surface-muted").trim() || "#cbd5e1";
  const staticStroke = style.getPropertyValue("--surface-border").trim() || "#64748b";
  const stringStroke = style.getPropertyValue("--ink-secondary").trim() || "#475569";
  const anchorFill = style.getPropertyValue("--ink-primary").trim() || "#0f172a";
  return { bg, grid, staticFill, staticStroke, stringStroke, anchorFill };
}

const MatterPhysicsCanvas = memo(function MatterPhysicsCanvas({
  config,
  locale: localeProp,
  onStateChange,
}: MatterPhysicsCanvasProps) {
  const { locale: contextLocale } = useI18n();
  const isEn = (localeProp ?? contextLocale) === "en";
  const preset = config.preset ?? "inclined-plane";
  const gravity = config.gravity ?? 1;
  const [angleDeg, setAngleDeg] = useState(config.angleDeg ?? 25);
  const [friction, setFriction] = useState(config.friction ?? 0.08);
  const [running, setRunning] = useState(true);
  const [resetTick, setResetTick] = useState(0);
  const [telemetry, setTelemetry] = useState({ speed: 0, x: 0, y: 0 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const runningRef = useRef(running);
  const paletteRef = useRef<CanvasThemePalette>(readCanvasThemePalette());
  const onStateChangeRef = useRef(onStateChange);
  const syncLoopRef = useRef<(() => void) | null>(null);
  const renderFrameRef = useRef<(() => void) | null>(null);
  const lastTelemetryRef = useRef<{ speed: number; x: number; y: number }>({
    speed: 0,
    x: 0,
    y: 0,
  });

  useEffect(() => {
    onStateChangeRef.current = onStateChange;
  }, [onStateChange]);

  useEffect(() => {
    if (typeof config.angleDeg === "number") {
      setAngleDeg(config.angleDeg);
    }
  }, [config.angleDeg]);

  useEffect(() => {
    if (typeof config.friction === "number") {
      setFriction(config.friction);
    }
  }, [config.friction]);

  useEffect(() => {
    onStateChangeRef.current?.({
      preset,
      angleDeg,
      friction,
      gravity,
      speed: telemetry.speed,
      x: telemetry.x,
      y: telemetry.y,
    });
  }, [preset, angleDeg, friction, gravity, telemetry.speed, telemetry.x, telemetry.y]);

  useEffect(() => {
    runningRef.current = running;
    syncLoopRef.current?.();
  }, [running]);

  useEffect(() => {
    paletteRef.current = readCanvasThemePalette();
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      paletteRef.current = readCanvasThemePalette();
      renderFrameRef.current?.();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    return () => observer.disconnect();
  }, []);

  const height = Math.min(420, Math.max(240, config.height ?? 300));
  const width = 560;

  useEffect(() => {
    let cancelled = false;
    let rafId = 0;
    let activeEngine: import("matter-js").Engine | null = null;
    let matterModule: typeof import("matter-js") | null = null;
    let handleVisibilityChange: (() => void) | null = null;

    const stopLoop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const isDocumentVisible = () =>
      typeof document === "undefined" || !document.hidden;

    async function startSimulation() {
      const Matter = await import("matter-js");
      if (cancelled || !canvasRef.current) return;

      matterModule = Matter;
      const engine = Matter.Engine.create({
        gravity: { x: 0, y: gravity, scale: 0.001 },
      });
      activeEngine = engine;
      const world = engine.world;
      const rad = (angleDeg * Math.PI) / 180;

      let trackedBody: Matter.Body | null = null;
      let pendulumConstraint: Matter.Constraint | null = null;

      // Ground & walls
      const ground = Matter.Bodies.rectangle(width / 2, height - 12, width + 40, 24, {
        isStatic: true,
        friction: 0.6,
      });
      const leftWall = Matter.Bodies.rectangle(-10, height / 2, 20, height, { isStatic: true });
      const rightWall = Matter.Bodies.rectangle(width + 10, height / 2, 20, height, {
        isStatic: true,
      });
      Matter.Composite.add(world, [ground, leftWall, rightWall]);

      if (preset === "elastic-collision") {
        const ballA = Matter.Bodies.circle(130, height - 48, 22, {
          restitution: 0.98,
          friction: 0,
          frictionAir: 0.002,
          density: 0.004,
          label: "ballA",
        });
        const ballB = Matter.Bodies.circle(340, height - 48, 26, {
          restitution: 0.98,
          friction: 0,
          frictionAir: 0.002,
          density: 0.006,
          label: "ballB",
        });
        Matter.Body.setVelocity(ballA, { x: 7.5, y: 0 });
        trackedBody = ballA;
        Matter.Composite.add(world, [ballA, ballB]);
      } else if (preset === "pendulum") {
        const anchor = { x: width / 2, y: 40 };
        const length = Math.min(180, height - 100);
        const bobX = anchor.x + Math.sin(rad) * length;
        const bobY = anchor.y + Math.cos(rad) * length;
        const bob = Matter.Bodies.circle(bobX, bobY, 20, {
          frictionAir: 0.002,
          restitution: 0.9,
          label: "bob",
        });
        pendulumConstraint = Matter.Constraint.create({
          pointA: anchor,
          bodyB: bob,
          stiffness: 0.99,
          length,
        });
        trackedBody = bob;
        Matter.Composite.add(world, [bob, pendulumConstraint]);
      } else {
        // Inclined plane + sliding block
        const ramp = Matter.Bodies.rectangle(260, height - 105, 380, 16, {
          isStatic: true,
          angle: rad,
          friction,
          label: "ramp",
        });
        const startX = 140;
        const startY = height - 105 - Math.sin(rad) * 120 - 30;
        const block = Matter.Bodies.rectangle(startX, startY, 44, 32, {
          angle: rad,
          friction,
          frictionStatic: friction * 1.2,
          frictionAir: 0.004,
          restitution: 0.05,
          label: "block",
        });
        trackedBody = block;
        Matter.Composite.add(world, [ramp, block]);
      }

      const canvas = canvasRef.current;
      const ctx = canvas.getContext("2d");
      let frameCount = 0;

      const drawArrow = (
        c: CanvasRenderingContext2D,
        x1: number,
        y1: number,
        x2: number,
        y2: number,
        color: string,
        label: string,
      ) => {
        const angle = Math.atan2(y2 - y1, x2 - x1);
        c.save();
        c.strokeStyle = color;
        c.fillStyle = color;
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(x1, y1);
        c.lineTo(x2, y2);
        c.stroke();
        c.beginPath();
        c.moveTo(x2, y2);
        c.lineTo(x2 - 8 * Math.cos(angle - Math.PI / 6), y2 - 8 * Math.sin(angle - Math.PI / 6));
        c.lineTo(x2 - 8 * Math.cos(angle + Math.PI / 6), y2 - 8 * Math.sin(angle + Math.PI / 6));
        c.closePath();
        c.fill();
        c.font = "bold 11px sans-serif";
        c.fillText(label, x2 + 4, y2 + 4);
        c.restore();
      };

      const renderFrame = () => {
        if (!ctx) return;
        const pal = paletteRef.current;
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = pal.bg;
        ctx.fillRect(0, 0, width, height);

        // Subtle grid
        ctx.strokeStyle = pal.grid;
        ctx.lineWidth = 1;
        for (let gx = 40; gx < width; gx += 40) {
          ctx.beginPath();
          ctx.moveTo(gx, 0);
          ctx.lineTo(gx, height);
          ctx.stroke();
        }
        for (let gy = 40; gy < height; gy += 40) {
          ctx.beginPath();
          ctx.moveTo(0, gy);
          ctx.lineTo(width, gy);
          ctx.stroke();
        }

        // Draw pendulum string
        if (pendulumConstraint && pendulumConstraint.pointA && pendulumConstraint.bodyB) {
          ctx.strokeStyle = pal.stringStroke;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(pendulumConstraint.pointA.x, pendulumConstraint.pointA.y);
          ctx.lineTo(pendulumConstraint.bodyB.position.x, pendulumConstraint.bodyB.position.y);
          ctx.stroke();
          ctx.fillStyle = pal.anchorFill;
          ctx.beginPath();
          ctx.arc(pendulumConstraint.pointA.x, pendulumConstraint.pointA.y, 5, 0, Math.PI * 2);
          ctx.fill();
        }

        // Draw bodies
        for (const body of Matter.Composite.allBodies(world)) {
          ctx.beginPath();
          const verts = body.vertices;
          ctx.moveTo(verts[0].x, verts[0].y);
          for (let i = 1; i < verts.length; i++) {
            ctx.lineTo(verts[i].x, verts[i].y);
          }
          ctx.closePath();
          ctx.fillStyle = body.isStatic
            ? pal.staticFill
            : body.label === "ballB"
              ? "#0ea5e9"
              : "#4f46e5";
          ctx.fill();
          ctx.strokeStyle = body.isStatic ? pal.staticStroke : "#312e81";
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        // Force vectors overlay for inclined plane block
        if (preset === "inclined-plane" && trackedBody) {
          const { x, y } = trackedBody.position;
          // Gravity mg (downward)
          drawArrow(ctx, x, y, x, y + 48, "#e11d48", "mg");
          // Normal force N (perpendicular to ramp)
          const nx = Math.sin(rad) * 40;
          const ny = -Math.cos(rad) * 40;
          drawArrow(ctx, x, y, x + nx, y + ny, "#059669", "N");
          // Friction force f (up along ramp)
          if (friction > 0.005) {
            const fx = -Math.cos(rad) * Math.min(36, 12 + friction * 60);
            const fy = -Math.sin(rad) * Math.min(36, 12 + friction * 60);
            drawArrow(ctx, x, y, x + fx, y + fy, "#d97706", "f");
          }
        }
      };

      const emitTelemetryIfChanged = () => {
        if (!trackedBody) return;
        const next = {
          speed: Number(trackedBody.speed.toFixed(2)),
          x: Math.round(trackedBody.position.x),
          y: Math.round(trackedBody.position.y),
        };
        const prev = lastTelemetryRef.current;
        if (prev.speed === next.speed && prev.x === next.x && prev.y === next.y) {
          return;
        }
        lastTelemetryRef.current = next;
        setTelemetry(next);
      };

      const step = () => {
        rafId = 0;
        if (cancelled || !runningRef.current || !isDocumentVisible()) {
          return;
        }

        Matter.Engine.update(engine, 1000 / 60);
        renderFrame();

        frameCount += 1;
        if (frameCount % 10 === 0) {
          emitTelemetryIfChanged();
        }

        if (!cancelled && runningRef.current && isDocumentVisible()) {
          rafId = window.requestAnimationFrame(step);
        }
      };

      const syncLoop = () => {
        if (cancelled) return;
        if (runningRef.current && isDocumentVisible()) {
          if (rafId === 0) {
            rafId = window.requestAnimationFrame(step);
          }
        } else {
          stopLoop();
        }
      };

      renderFrameRef.current = renderFrame;
      syncLoopRef.current = syncLoop;
      handleVisibilityChange = syncLoop;
      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", handleVisibilityChange);
      }

      // Draw initial static frame immediately (even when paused or hidden)
      renderFrame();
      emitTelemetryIfChanged();
      syncLoop();
    }

    void startSimulation();

    return () => {
      cancelled = true;
      stopLoop();
      syncLoopRef.current = null;
      renderFrameRef.current = null;
      if (handleVisibilityChange && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (activeEngine && matterModule) {
        matterModule.World.clear(activeEngine.world, false);
        matterModule.Engine.clear(activeEngine);
        activeEngine = null;
      }
    };
  }, [preset, angleDeg, friction, resetTick, gravity, height]);

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[var(--tone-warning-border)] bg-[var(--surface-card)] shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--tone-warning-bg)] px-3.5 py-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-[var(--tone-warning-ink)]">
          <span className="rounded bg-amber-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
            {isEn ? "Physics Lab" : "物理仿真"}
          </span>
          <span>
            {config.title ||
              (preset === "elastic-collision"
                ? isEn
                  ? "2D Elastic Collision Experiment"
                  : "2D 弹性碰撞实验"
                : preset === "pendulum"
                  ? isEn
                    ? "Simple Pendulum Simulation"
                    : "单摆简谐运动仿真"
                  : isEn
                    ? "Inclined Plane Force Simulation"
                    : "斜面滑块受力分析仿真")}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="rounded bg-[var(--surface-card)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums">
            v = {telemetry.speed} m/s
          </span>
          <button
            type="button"
            onClick={() => setRunning((r) => !r)}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--surface-card)] px-2 py-1 text-[11px] font-semibold text-[var(--tone-warning-ink)] hover:opacity-90"
          >
            {running ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            <span>{running ? (isEn ? "Pause" : "暂停") : isEn ? "Resume" : "继续"}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setResetTick((t) => t + 1);
              setRunning(true);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-[11px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-muted)]"
          >
            <RotateCcw className="h-3 w-3" />
            <span>{isEn ? "Reset" : "重置"}</span>
          </button>
        </div>
      </div>

      <div className="flex justify-center bg-[var(--surface-muted)] p-2">
        <canvas
          ref={canvasRef}
          width={width}
          height={height}
          className="max-w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)]"
        />
      </div>

      {preset !== "elastic-collision" && (
        <div className="flex flex-wrap items-center gap-4 border-t border-[var(--surface-border)] bg-[var(--surface-muted)] px-3.5 py-2 text-[11px] text-[var(--ink-primary)]">
          <label className="flex items-center gap-2">
            <span>
              {preset === "pendulum"
                ? isEn
                  ? "Release Angle θ"
                  : "释放角度 θ"
                : isEn
                  ? "Slope Angle θ"
                  : "斜面倾角 θ"}
              :
            </span>
            <input
              type="range"
              min={5}
              max={60}
              value={angleDeg}
              onChange={(e) => setAngleDeg(Number(e.target.value))}
              className="w-24 accent-amber-600"
            />
            <span className="w-8 font-mono tabular-nums">{angleDeg}°</span>
          </label>
          {preset === "inclined-plane" && (
            <label className="flex items-center gap-2">
              <span>{isEn ? "Friction μ" : "动摩擦因数 μ"}:</span>
              <input
                type="range"
                min={0}
                max={0.5}
                step={0.02}
                value={friction}
                onChange={(e) => setFriction(Number(e.target.value))}
                className="w-24 accent-amber-600"
              />
              <span className="w-8 font-mono tabular-nums">{friction.toFixed(2)}</span>
            </label>
          )}
        </div>
      )}
    </div>
  );
});

export default MatterPhysicsCanvas;
