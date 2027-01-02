import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Gauge,
  Lightbulb,
  Pause,
  Play,
  Power,
  RotateCcw,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { prefersReducedMotion } from "@/lib/scroll-behavior";
import {
  createDefaultCircuitLabState,
  deserializeCircuitLabState,
} from "../../state";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import type {
  CircuitLabToolState,
  CircuitPresetId,
  CircuitSourceMode,
  SubjectToolContextProps,
} from "../../types";
import {
  CIRCUIT_PRESET_META,
  generateCircuitWaveform,
  measureVirtualAmmeter,
  measureVirtualVoltmeter,
  sampleCircuitInstantaneous,
  solveCircuitState,
  type CircuitDiagramStyle,
  type CurrentFlowVisualMode,
  type ExtendedCircuitMode,
  type ExtendedCircuitNode,
} from "./circuit-engine";
import { CircuitExtendedView } from "./CircuitExtendedView";

function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "0.00";
  return n.toFixed(digits);
}

const TIMEBASE_OPTIONS_MS_PER_DIV = [5, 10, 20, 50, 100] as const;
const SCOPE_DIVS_X = 8;
const SCOPE_W = 520;
const SCOPE_H = 190;
const SCOPE_PAD_X = 36;
const SCOPE_PAD_Y = 18;
const SCOPE_PLOT_W = SCOPE_W - SCOPE_PAD_X * 2;
const SCOPE_PLOT_H = SCOPE_H - SCOPE_PAD_Y * 2;

export function CircuitLabPlugin({
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<CircuitLabToolState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<CircuitLabToolState>(() =>
    deserializeCircuitLabState(initialState),
  );
  const [scopeRunning, setScopeRunning] = useState(true);
  const [msPerDiv, setMsPerDiv] = useState<number>(10);
  const [scopeTimeSec, setScopeTimeSec] = useState(0);
  const [extendedMode, setExtendedMode] = useState<ExtendedCircuitMode>("classic");
  const [flowMode, setFlowMode] = useState<CurrentFlowVisualMode>("electron");
  const [diagramStyle, setDiagramStyle] = useState<CircuitDiagramStyle>("schematic");
  const [classicNodeA, setClassicNodeA] = useState("N0");
  const [classicNodeB, setClassicNodeB] = useState("N1");
  const [classicAmmeterBranch, setClassicAmmeterBranch] = useState("main");
  const lastFrameRef = useRef<number | null>(null);

  const updateState = useCallback(
    (updater: (prev: CircuitLabToolState) => CircuitLabToolState) => {
      setState((prev) => {
        const next = updater(prev);
        onStateChange?.(next);
        return next;
      });
    },
    [onStateChange],
  );

  const sourceMode: CircuitSourceMode = state.sourceMode === "ac" ? "ac" : "dc";
  const acFrequencyHz = state.acFrequencyHz ?? 50;

  const reducedMotion = usePrefersReducedMotion();

  // 虚拟示波器动画时钟（按 0.08× 视觉时间缩放，方便肉眼清晰观测 50Hz 正弦波滚动）
  useEffect(() => {
    if (!scopeRunning || reducedMotion || prefersReducedMotion()) {
      lastFrameRef.current = null;
      return;
    }
    if (typeof window === "undefined") return;

    let rafId = 0;
    const tick = (now: number) => {
      if (lastFrameRef.current !== null) {
        const dtMs = Math.min(50, Math.max(0, now - lastFrameRef.current));
        // 视觉慢放倍率：让 50Hz 波形平滑滚动而非频闪
        const visualTimeScale = sourceMode === "ac" ? 0.008 : 0.05;
        setScopeTimeSec((prev) => prev + (dtMs / 1000) * visualTimeScale);
      }
      lastFrameRef.current = now;
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      lastFrameRef.current = null;
    };
  }, [reducedMotion, scopeRunning, sourceMode]);

  const result = useMemo(() => solveCircuitState(state), [state]);
  const presetMeta = useMemo(
    () => CIRCUIT_PRESET_META.find((p) => p.id === state.presetId) ?? CIRCUIT_PRESET_META[0],
    [state.presetId],
  );

  const bulbReading = useMemo(
    () => result.readings.find((r) => r.kind === "bulb") ?? null,
    [result.readings],
  );

  const timeWindowSec = (msPerDiv * SCOPE_DIVS_X) / 1000;
  const waveformSamples = useMemo(
    () => generateCircuitWaveform(state, result, scopeTimeSec, timeWindowSec, 160),
    [state, result, scopeTimeSec, timeWindowSec],
  );

  const instantSample = useMemo(
    () => sampleCircuitInstantaneous(state, result, scopeTimeSec + timeWindowSec),
    [state, result, scopeTimeSec, timeWindowSec],
  );

  const { voltagePath, currentPath, vScaleMax, iScaleMax } = useMemo(() => {
    const vMax = Math.max(12, Math.ceil((result.peakVoltageV * 1.25) / 4) * 4);
    const rawIMax = result.isShortCircuit ? 20 : result.peakCurrentA;
    const iMax = Math.max(1, Math.ceil((rawIMax * 1.3) * 2) / 2);
    const midY = SCOPE_PAD_Y + SCOPE_PLOT_H / 2;
    const halfH = SCOPE_PLOT_H / 2 - 4;

    const vPts: string[] = [];
    const iPts: string[] = [];
    const n = waveformSamples.length;
    for (let k = 0; k < n; k += 1) {
      const s = waveformSamples[k];
      const x = SCOPE_PAD_X + (k / Math.max(1, n - 1)) * SCOPE_PLOT_W;
      const yV = midY - Math.max(-1, Math.min(1, s.voltageV / vMax)) * halfH;
      const yI = midY - Math.max(-1, Math.min(1, s.currentA / iMax)) * halfH;
      vPts.push(`${k === 0 ? "M" : "L"} ${x.toFixed(1)} ${yV.toFixed(1)}`);
      iPts.push(`${k === 0 ? "M" : "L"} ${x.toFixed(1)} ${yI.toFixed(1)}`);
    }
    return {
      voltagePath: vPts.join(" "),
      currentPath: iPts.join(" "),
      vScaleMax: vMax,
      iScaleMax: iMax,
    };
  }, [waveformSamples, result.peakVoltageV, result.peakCurrentA, result.isShortCircuit]);

  const handleSelectPreset = (presetId: CircuitPresetId) => {
    if (isReadonly) return;
    setExtendedMode("classic");
    const next = {
      ...createDefaultCircuitLabState(presetId),
      sourceMode,
      acFrequencyHz,
    };
    setState(next);
    onStateChange?.(next);
  };

  const classicProbeNodes: ExtendedCircuitNode[] = useMemo(() => {
    const u = state.mainSwitchClosed ? result.rmsVoltageV : 0;
    const r0 = result.readings[0]?.voltageV ?? 0;
    const nodes: ExtendedCircuitNode[] = [
      { id: "N0", label: "电源正极 N₀", potentialV: u },
      { id: "N1", label: `${state.components[0]?.label ?? "R₁"} 后 N₁`, potentialV: Math.max(0, u - r0) },
      { id: "N2", label: "电源负极 N₂", potentialV: 0 },
    ];
    return nodes;
  }, [state.mainSwitchClosed, state.components, result.rmsVoltageV, result.readings]);

  const classicProbeBranches = useMemo(
    () => [
      { id: "main", label: "干路主线", currentA: result.rmsCurrentA },
      ...result.readings.map((r) => ({ id: r.id, label: `${r.label} 支路`, currentA: r.currentA })),
    ],
    [result.rmsCurrentA, result.readings],
  );

  const classicProbeVoltageV = measureVirtualVoltmeter(classicProbeNodes, classicNodeA, classicNodeB);
  const classicAmmeterReading = measureVirtualAmmeter(classicProbeBranches, classicAmmeterBranch);
  const classicHasFlow =
    flowMode !== "hidden" &&
    state.mainSwitchClosed &&
    !result.isOpenCircuit &&
    !result.isShortCircuit &&
    result.rmsCurrentA > 0.01;
  const classicFlowPhase = (scopeTimeSec * 220 * (flowMode === "electron" ? -1 : 1)) % 36;

  const handleSelectSourceMode = (nextMode: CircuitSourceMode) => {
    if (isReadonly) return;
    updateState((prev) => ({ ...prev, sourceMode: nextMode }));
  };

  const handleToggleMainSwitch = () => {
    if (isReadonly) return;
    updateState((prev) => ({ ...prev, mainSwitchClosed: !prev.mainSwitchClosed }));
  };

  const handleToggleBranchSwitch = () => {
    if (isReadonly) return;
    updateState((prev) => ({ ...prev, branchSwitchClosed: !prev.branchSwitchClosed }));
  };

  const wireStroke = result.isShortCircuit
    ? "var(--ll-red, #c94a3c)"
    : state.mainSwitchClosed
      ? "var(--ll-ink-you, #2b5b84)"
      : "var(--ll-ink-muted, #463f38)";

  const bulbGlowOpacity = bulbReading ? Math.min(0.85, bulbReading.brightnessPct / 115) : 0;

  return (
    <div className="space-y-4" data-testid="circuit-lab-plugin">
      {/* 顶部：预设实验切换 + PhET 进阶模式 + 直流/交流模式切换 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="物理电路预设实验">
          {CIRCUIT_PRESET_META.map((preset) => {
            const active = extendedMode === "classic" && state.presetId === preset.id;
            return (
              <Button
                key={preset.id}
                type="button"
                size="sm"
                variant={active ? "secondary" : "outline"}
                disabled={isReadonly}
                data-testid={`circuit-preset-${preset.id}`}
                onClick={() => handleSelectPreset(preset.id)}
                className={`h-7 px-2.5 text-xs ${active ? "border-ink-you font-bold" : ""}`}
              >
                {preset.labelZh}
              </Button>
            );
          })}
          {(
            [
              { id: "rlc-series", label: "RLC 交流串联" },
              { id: "rc-transient", label: "RC 充放电" },
              { id: "diode-rectifier", label: "二极管整流" },
              { id: "free-builder", label: "自由元件组合" },
            ] as const
          ).map((ext) => {
            const active = extendedMode === ext.id;
            return (
              <Button
                key={ext.id}
                type="button"
                size="sm"
                variant={active ? "secondary" : "outline"}
                disabled={isReadonly}
                data-testid={`circuit-mode-${ext.id}`}
                onClick={() => {
                  setExtendedMode(ext.id);
                  if (ext.id === "rlc-series" && sourceMode === "dc") {
                    handleSelectSourceMode("ac");
                  }
                }}
                className={`h-7 px-2.5 text-xs ${active ? "border-ink-you font-bold" : ""}`}
              >
                {ext.label}
              </Button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/40 p-0.5" role="group" aria-label="电源类型切换">
            <Button
              type="button"
              size="sm"
              variant={sourceMode === "dc" ? "secondary" : "ghost"}
              disabled={isReadonly}
              data-testid="circuit-mode-dc"
              onClick={() => handleSelectSourceMode("dc")}
              className={`h-6 px-2 text-xs ${sourceMode === "dc" ? "font-bold" : ""}`}
            >
              直流 DC
            </Button>
            <Button
              type="button"
              size="sm"
              variant={sourceMode === "ac" ? "secondary" : "ghost"}
              disabled={isReadonly}
              data-testid="circuit-mode-ac"
              onClick={() => handleSelectSourceMode("ac")}
              className={`h-6 px-2 text-xs ${sourceMode === "ac" ? "font-bold" : ""}`}
            >
              交流 AC (~)
            </Button>
          </div>

          {!isReadonly ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => handleSelectPreset(state.presetId)}
              className="h-7 gap-1 px-2 text-xs"
            >
              <RotateCcw className="size-3.5" />
              <span>恢复默认</span>
            </Button>
          ) : null}
        </div>
      </div>

      {/* 教学可视化工具条：电子流/常规电流动画 + 实物图/标准符号图切换 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/25 px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="电流显示模式">
          <span className="text-xs font-medium text-ink-muted">电流动画：</span>
          {(
            [
              { id: "electron", label: "电子流（负→正）" },
              { id: "conventional", label: "常规电流（正→负）" },
              { id: "hidden", label: "隐藏" },
            ] as const
          ).map((item) => (
            <Button
              key={item.id}
              type="button"
              size="sm"
              variant={flowMode === item.id ? "secondary" : "ghost"}
              data-testid={`circuit-flow-${item.id}`}
              onClick={() => setFlowMode(item.id)}
              className="h-6 px-2 text-xs"
            >
              {item.label}
            </Button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="电路视图风格">
          <span className="text-xs font-medium text-ink-muted">视图风格：</span>
          <Button
            type="button"
            size="sm"
            variant={diagramStyle === "schematic" ? "secondary" : "ghost"}
            data-testid="circuit-style-schematic"
            onClick={() => setDiagramStyle("schematic")}
            className="h-6 px-2 text-xs"
          >
            标准电路符号图
          </Button>
          <Button
            type="button"
            size="sm"
            variant={diagramStyle === "realistic" ? "secondary" : "ghost"}
            data-testid="circuit-style-realistic"
            onClick={() => setDiagramStyle("realistic")}
            className="h-6 px-2 text-xs"
          >
            实物风格图
          </Button>
        </div>
      </div>

      {extendedMode !== "classic" ? (
        <CircuitExtendedView
          mode={extendedMode}
          isReadonly={isReadonly}
          sourceMode={sourceMode}
          voltageV={state.voltageV}
          acFrequencyHz={acFrequencyHz}
          mainSwitchClosed={state.mainSwitchClosed}
          flowMode={flowMode}
          diagramStyle={diagramStyle}
          scopeRunning={scopeRunning}
          msPerDiv={msPerDiv}
          scopeTimeSec={scopeTimeSec}
          onToggleScopeRunning={() => setScopeRunning((r) => !r)}
          onChangeMsPerDiv={setMsPerDiv}
          onChangeVoltage={(nextV) => updateState((prev) => ({ ...prev, voltageV: nextV }))}
          onChangeFrequency={(nextHz) => updateState((prev) => ({ ...prev, acFrequencyHz: nextHz }))}
          onToggleMainSwitch={handleToggleMainSwitch}
        />
      ) : (
        <>
      <p className="text-xs text-ink-muted">{presetMeta.descriptionZh}</p>

      {/* 短路安全告警横幅 */}
      {result.isShortCircuit ? (
        <div
          role="alert"
          data-testid="circuit-short-alert"
          className="flex items-start gap-2 rounded-sm border border-red/60 bg-red/12 p-3 text-xs font-medium text-red"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{result.shortCircuitReason}</span>
        </div>
      ) : null}

      {/* 主体：上方全宽（原理图 + 双通道示波器并排 + 功率表），下方等宽双栏（电源开关参数 + 各支路负载阻值） */}
      <SubjectToolWorkspaceLayout
        controlsTestId="circuit-controls-panel"
        stage={
          <>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[7fr_5fr]">
              {/* 左侧：SVG 电路原理图 */}
              <div className="flex items-center justify-center overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg
                  viewBox="0 0 560 300"
                  role="img"
                  aria-label={`${presetMeta.labelZh}交互式${sourceMode === "ac" ? "交流" : "直流"}电路原理图`}
                  data-testid="circuit-svg-diagram"
                  className="block h-auto max-h-[300px] w-full select-none"
                >
              {/* 外圈主回路导线 */}
              <path
                d="M 80 230 L 80 70 L 480 70 L 480 230 L 80 230"
                fill="none"
                stroke={wireStroke}
                strokeWidth={diagramStyle === "realistic" ? "4.5" : "3"}
                strokeLinejoin="round"
              />
              {classicHasFlow ? (
                <path
                  d="M 80 230 L 80 70 L 480 70 L 480 230 L 80 230"
                  fill="none"
                  stroke={
                    flowMode === "electron"
                      ? "var(--ll-ink-you, #2b5b84)"
                      : "var(--ll-marker, #d96b38)"
                  }
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  strokeDasharray="4 14"
                  strokeDashoffset={classicFlowPhase}
                />
              ) : null}

              {/* 并联 / 混联中间支路导线 */}
              {state.presetId === "parallel" || state.presetId === "mixed" ? (
                <path
                  d="M 220 70 L 220 150 L 440 150 L 440 70"
                  fill="none"
                  stroke={state.mainSwitchClosed && state.branchSwitchClosed ? wireStroke : "var(--ll-ink-muted, #463f38)"}
                  strokeWidth="2.5"
                  strokeDasharray={state.branchSwitchClosed ? undefined : "6 4"}
                />
              ) : null}

              {/* 左侧电源（DC 电池符号 / AC 正弦波符号） */}
              <g transform="translate(80, 150)">
                {sourceMode === "ac" ? (
                  <>
                    <circle
                      cx="0"
                      cy="0"
                      r="28"
                      fill="var(--ll-paper, #f8f7f4)"
                      stroke="var(--ll-ink-you, #2b5b84)"
                      strokeWidth="2.2"
                    />
                    <path
                      d="M -14 0 C -9 -12, -3 -12, 0 0 C 3 12, 9 12, 14 0"
                      fill="none"
                      stroke="var(--ll-ink-you, #2b5b84)"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                    />
                    <text
                      x="36"
                      y="4"
                      textAnchor="start"
                      fontSize="11"
                      fontFamily="var(--font-mono)"
                      fontWeight="700"
                      fill="var(--ll-ink, #1e1b18)"
                      data-testid="circuit-ac-source-label"
                      style={{
                        paintOrder: "stroke",
                        stroke: "var(--ll-paper, #f8f7f4)",
                        strokeWidth: 4,
                        strokeLinejoin: "round",
                      }}
                    >
                      {fmt(result.rmsVoltageV, 1)}V / {acFrequencyHz}Hz
                    </text>
                  </>
                ) : (
                  <>
                    <rect
                      x="-26"
                      y="-30"
                      width="52"
                      height="60"
                      rx="4"
                      fill="var(--ll-paper, #f8f7f4)"
                      stroke="var(--ll-ink-muted, #463f38)"
                      strokeWidth="1.5"
                    />
                    <line x1="-14" y1="-10" x2="14" y2="-10" stroke="var(--ll-red, #c94a3c)" strokeWidth="3" />
                    <line x1="-8" y1="8" x2="8" y2="8" stroke="var(--ll-ink, #1e1b18)" strokeWidth="3" />
                    <text x="16" y="-14" fontSize="12" fontWeight="700" fill="var(--ll-red, #c94a3c)">
                      +
                    </text>
                    <text
                      x="0"
                      y="24"
                      textAnchor="middle"
                      fontSize="12"
                      fontFamily="var(--font-mono)"
                      fontWeight="700"
                      fill="var(--ll-ink, #1e1b18)"
                    >
                      {fmt(state.voltageV, 1)}V
                    </text>
                  </>
                )}
              </g>

              {/* 底部主开关 S1 */}
              <g
                transform="translate(210, 230)"
                role="button"
                tabIndex={isReadonly ? -1 : 0}
                aria-label={state.mainSwitchClosed ? "断开主开关 S1" : "闭合主开关 S1"}
                onClick={handleToggleMainSwitch}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleToggleMainSwitch();
                  }
                }}
                className={isReadonly ? "" : "cursor-pointer"}
              >
                <rect x="-34" y="-18" width="68" height="36" fill="var(--ll-paper, #f8f7f4)" />
                <circle cx="-22" cy="0" r="4" fill="var(--ll-ink, #1e1b18)" />
                <circle cx="22" cy="0" r="4" fill="var(--ll-ink, #1e1b18)" />
                <line
                  x1="-22"
                  y1="0"
                  x2="20"
                  y2={state.mainSwitchClosed ? "0" : "-18"}
                  stroke={state.mainSwitchClosed ? "var(--ll-green, #2f7d4d)" : "var(--ll-marker, #d96b38)"}
                  strokeWidth="3.5"
                  strokeLinecap="round"
                />
                <text
                  x="0"
                  y="26"
                  textAnchor="middle"
                  fontSize="12"
                  fontWeight="600"
                  fill="var(--ll-ink, #1e1b18)"
                >
                  主开关 S₁（{state.mainSwitchClosed ? "闭合" : "断开"}）
                </text>
              </g>

              {/* 底部干路电流表 A */}
              <g transform="translate(380, 230)">
                <circle
                  cx="0"
                  cy="0"
                  r="24"
                  fill="var(--ll-paper, #f8f7f4)"
                  stroke="var(--ll-ink-you, #2b5b84)"
                  strokeWidth="2.2"
                />
                <text
                  x="0"
                  y="-3"
                  textAnchor="middle"
                  fontSize="12"
                  fontWeight="700"
                  fill="var(--ll-ink-you, #2b5b84)"
                >
                  {sourceMode === "ac" ? "A~" : "A"}
                </text>
                <text
                  x="0"
                  y="13"
                  textAnchor="middle"
                  fontSize="11"
                  fontFamily="var(--font-mono)"
                  fontWeight="700"
                  fill="var(--ll-ink, #1e1b18)"
                >
                  {result.isShortCircuit ? "过载" : `${fmt(result.rmsCurrentA)}A`}
                </text>
              </g>

              {/* 顶部元件 1（电阻 R1） */}
              <g transform="translate(175, 70)">
                <rect
                  x="-36"
                  y="-14"
                  width="72"
                  height="28"
                  rx="3"
                  fill="var(--ll-paper, #f8f7f4)"
                  stroke="var(--ll-ink, #1e1b18)"
                  strokeWidth="2"
                />
                <text
                  x="0"
                  y="4"
                  textAnchor="middle"
                  fontSize="12"
                  fontFamily="var(--font-mono)"
                  fontWeight="700"
                  fill="var(--ll-ink, #1e1b18)"
                >
                  R₁ {fmt(state.components[0]?.resistanceOhm ?? 0, 1)}Ω
                </text>
              </g>

              {/* 顶部元件 2（小灯泡或变阻器） */}
              {state.components[1] ? (
                <g transform="translate(345, 70)">
                  {state.components[1].kind === "bulb" ? (
                    <>
                      <circle
                        cx="0"
                        cy="0"
                        r="26"
                        fill="var(--ll-marker, #d96b38)"
                        fillOpacity={bulbGlowOpacity}
                      />
                      <circle
                        cx="0"
                        cy="0"
                        r="20"
                        fill="var(--ll-paper, #f8f7f4)"
                        stroke="var(--ll-marker, #d96b38)"
                        strokeWidth="2"
                      />
                      <line x1="-11" y1="-11" x2="11" y2="11" stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.8" />
                      <line x1="11" y1="-11" x2="-11" y2="11" stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.8" />
                      <text
                        x="0"
                        y="-26"
                        textAnchor="middle"
                        fontSize="12"
                        fontWeight="600"
                        fill="var(--ll-ink, #1e1b18)"
                      >
                        L₁ ({bulbReading?.brightnessPct ?? 0}% 亮度)
                      </text>
                    </>
                  ) : (
                    <>
                      <rect
                        x="-42"
                        y="-14"
                        width="84"
                        height="28"
                        rx="3"
                        fill="var(--ll-paper, #f8f7f4)"
                        stroke="var(--ll-ink, #1e1b18)"
                        strokeWidth="2"
                      />
                      <text
                        x="0"
                        y="4"
                        textAnchor="middle"
                        fontSize="12"
                        fontFamily="var(--font-mono)"
                        fontWeight="700"
                        fill="var(--ll-ink, #1e1b18)"
                      >
                        R₂ {fmt(state.components[1].resistanceOhm, 1)}Ω
                      </text>
                    </>
                  )}
                </g>
              ) : null}

              {/* 并联/混联支路小灯泡或支路开关 S2 */}
              {presetMeta.hasBranchSwitch ? (
                <g transform="translate(330, 150)">
                  {state.presetId === "mixed" && state.components[2] ? (
                    <>
                      <circle
                        cx="35"
                        cy="0"
                        r="22"
                        fill="var(--ll-marker, #d96b38)"
                        fillOpacity={bulbGlowOpacity}
                      />
                      <circle
                        cx="35"
                        cy="0"
                        r="16"
                        fill="var(--ll-paper, #f8f7f4)"
                        stroke="var(--ll-marker, #d96b38)"
                        strokeWidth="2"
                      />
                      <line x1="26" y1="-9" x2="44" y2="9" stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.6" />
                      <line x1="44" y1="-9" x2="26" y2="9" stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.6" />
                      <text
                        x="35"
                        y="30"
                        textAnchor="middle"
                        fontSize="12"
                        fontWeight="600"
                        fill="var(--ll-ink, #1e1b18)"
                      >
                        L₁ ({bulbReading?.brightnessPct ?? 0}%)
                      </text>
                    </>
                  ) : null}

                  <g
                    transform="translate(-45, 0)"
                    role="button"
                    tabIndex={isReadonly ? -1 : 0}
                    aria-label={state.branchSwitchClosed ? "断开支路开关 S2" : "闭合支路开关 S2"}
                    onClick={handleToggleBranchSwitch}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleToggleBranchSwitch();
                      }
                    }}
                    className={isReadonly ? "" : "cursor-pointer"}
                  >
                    <rect x="-26" y="-14" width="52" height="28" fill="var(--ll-paper, #f8f7f4)" />
                    <circle cx="-16" cy="0" r="3.5" fill="var(--ll-ink, #1e1b18)" />
                    <circle cx="16" cy="0" r="3.5" fill="var(--ll-ink, #1e1b18)" />
                    <line
                      x1="-16"
                      y1="0"
                      x2="15"
                      y2={state.branchSwitchClosed ? "0" : "-14"}
                      stroke={state.branchSwitchClosed ? "var(--ll-green, #2f7d4d)" : "var(--ll-marker, #d96b38)"}
                      strokeWidth="3"
                      strokeLinecap="round"
                    />
                    <text x="0" y="24" textAnchor="middle" fontSize="11" fill="var(--ll-ink-muted, #463f38)">
                      支路 S₂
                    </text>
                  </g>
                </g>
              ) : null}

              {/* 右侧电压表 V 读数徽章 */}
              <g transform="translate(480, 150)">
                <circle
                  cx="0"
                  cy="0"
                  r="24"
                  fill="var(--ll-paper, #f8f7f4)"
                  stroke="var(--ll-green, #2f7d4d)"
                  strokeWidth="2.2"
                />
                <text
                  x="0"
                  y="-3"
                  textAnchor="middle"
                  fontSize="12"
                  fontWeight="700"
                  fill="var(--ll-green, #2f7d4d)"
                >
                  {sourceMode === "ac" ? "V~" : "V"}
                </text>
                <text
                  x="0"
                  y="13"
                  textAnchor="middle"
                  fontSize="11"
                  fontFamily="var(--font-mono)"
                  fontWeight="700"
                  fill="var(--ll-ink, #1e1b18)"
                >
                  {fmt(result.voltmeterV, 1)}V
                </text>
              </g>
            </svg>
          </div>

          {/* 实时虚拟双通道示波器 */}
          <Paper stock="paper" rules="none" seed="cir-oscilloscope" className="space-y-2.5 p-3" data-testid="circuit-oscilloscope">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-ink">
                <Activity className="size-3.5 text-ink-you" />
                <span>双通道实时虚拟示波器 · u(t) / i(t)</span>
                <Badge variant="outline" className="font-mono text-xs">
                  {sourceMode === "ac" ? `同相 Δφ = 0° · ${acFrequencyHz} Hz` : "稳恒直流"}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="circuit-scope-toggle"
                  onClick={() => setScopeRunning((r) => !r)}
                  className="h-6 gap-1 px-2 text-xs"
                >
                  {scopeRunning ? <Pause className="size-3" /> : <Play className="size-3" />}
                  <span>{scopeRunning ? "暂停" : "继续"}</span>
                </Button>
                <div className="flex items-center gap-0.5" role="group" aria-label="示波器时基缩放">
                  {TIMEBASE_OPTIONS_MS_PER_DIV.map((ms) => (
                    <Button
                      key={ms}
                      type="button"
                      size="sm"
                      variant={msPerDiv === ms ? "secondary" : "ghost"}
                      onClick={() => setMsPerDiv(ms)}
                      className="h-6 px-1.5 font-mono text-xs"
                    >
                      {ms}ms
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper p-1.5">
              <svg
                viewBox={`0 0 ${SCOPE_W} ${SCOPE_H}`}
                role="img"
                aria-label="电压与电流双通道实时波形示波器"
                data-testid="circuit-oscilloscope-svg"
                className="block h-auto w-full select-none"
              >
                {/* 示波器网格线（严格对齐坐标系） */}
                {Array.from({ length: SCOPE_DIVS_X + 1 }, (_, i) => {
                  const x = SCOPE_PAD_X + (i / SCOPE_DIVS_X) * SCOPE_PLOT_W;
                  return (
                    <line
                      key={`vx-${i}`}
                      x1={x}
                      y1={SCOPE_PAD_Y}
                      x2={x}
                      y2={SCOPE_PAD_Y + SCOPE_PLOT_H}
                      stroke="var(--ll-line-soft, #d5cfc4)"
                      strokeWidth={i === 0 || i === SCOPE_DIVS_X ? "1.2" : "0.75"}
                      strokeDasharray={i === 0 || i === SCOPE_DIVS_X ? undefined : "3 3"}
                    />
                  );
                })}
                {Array.from({ length: 5 }, (_, i) => {
                  const y = SCOPE_PAD_Y + (i / 4) * SCOPE_PLOT_H;
                  return (
                    <line
                      key={`hy-${i}`}
                      x1={SCOPE_PAD_X}
                      y1={y}
                      x2={SCOPE_PAD_X + SCOPE_PLOT_W}
                      y2={y}
                      stroke="var(--ll-line-soft, #d5cfc4)"
                      strokeWidth={i === 2 ? "1.4" : "0.75"}
                      strokeDasharray={i === 2 ? undefined : "3 3"}
                    />
                  );
                })}

                {/* 纵轴刻度标签 */}
                <text x={SCOPE_PAD_X - 4} y={SCOPE_PAD_Y + 8} textAnchor="end" fontSize="9" fontFamily="var(--font-mono)" fill="var(--ll-ink-you, #2b5b84)">
                  +{vScaleMax}V
                </text>
                <text x={SCOPE_PAD_X - 4} y={SCOPE_PAD_Y + SCOPE_PLOT_H / 2 + 3} textAnchor="end" fontSize="9" fontFamily="var(--font-mono)" fill="var(--ll-ink-muted, #463f38)">
                  0
                </text>
                <text x={SCOPE_PAD_X - 4} y={SCOPE_PAD_Y + SCOPE_PLOT_H} textAnchor="end" fontSize="9" fontFamily="var(--font-mono)" fill="var(--ll-ink-you, #2b5b84)">
                  -{vScaleMax}V
                </text>
                <text x={SCOPE_W - SCOPE_PAD_X + 4} y={SCOPE_PAD_Y + 8} textAnchor="start" fontSize="9" fontFamily="var(--font-mono)" fill="var(--ll-marker, #d96b38)">
                  +{fmt(iScaleMax, 1)}A
                </text>
                <text x={SCOPE_W - SCOPE_PAD_X + 4} y={SCOPE_PAD_Y + SCOPE_PLOT_H} textAnchor="start" fontSize="9" fontFamily="var(--font-mono)" fill="var(--ll-marker, #d96b38)">
                  -{fmt(iScaleMax, 1)}A
                </text>

                {/* CH1 电压波形 u(t) */}
                <path
                  d={voltagePath}
                  fill="none"
                  stroke="var(--ll-ink-you, #2b5b84)"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                />

                {/* CH2 电流波形 i(t) */}
                <path
                  d={currentPath}
                  fill="none"
                  stroke="var(--ll-marker, #d96b38)"
                  strokeWidth="2"
                  strokeDasharray="6 3"
                  strokeLinejoin="round"
                />
              </svg>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted tabular-nums">
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex items-center gap-1 font-medium text-ink-you">
                  <span className="inline-block h-0.5 w-3.5 bg-ink-you" />
                  CH1 u(t) = {fmt(instantSample.voltageV)} V (Uₘ={fmt(result.peakVoltageV)} V)
                </span>
                <span className="flex items-center gap-1 font-medium text-marker">
                  <span className="inline-block h-0.5 w-3.5 border-t-2 border-dashed border-marker" />
                  CH2 i(t) = {result.isShortCircuit ? "过载" : `${fmt(instantSample.currentA)} A`} (Iₘ={result.isShortCircuit ? "—" : `${fmt(result.peakCurrentA)} A`})
                </span>
              </div>
              <span className="font-mono">时基：{msPerDiv} ms/格（总窗 {msPerDiv * SCOPE_DIVS_X} ms）</span>
            </div>
            </Paper>
            </div>

            {/* 实时功率表与有效值读数面板 */}
            <Paper stock="paper" rules="none" seed="cir-power-meter" className="space-y-2.5 p-3" data-testid="circuit-power-meter">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                <Gauge className="size-3.5 text-green" />
                <span>实时功率表与有效值度量</span>
              </span>
              <span className="font-mono text-xs text-ink-muted">P = U_rms · I_rms</span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                <div className="text-xs text-ink-muted">有效电压 U_rms</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">
                  {fmt(result.rmsVoltageV)} V
                </div>
              </div>
              <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                <div className="text-xs text-ink-muted">有效电流 I_rms</div>
                <div
                  data-testid="circuit-total-current"
                  className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums"
                >
                  {result.isShortCircuit ? "短路过载" : `${fmt(result.rmsCurrentA)} A`}
                </div>
              </div>
              <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                <div className="text-xs text-ink-muted">等效总电阻 R总</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">
                  {result.equivalentResistanceOhm === null
                    ? "断路 ∞"
                    : `${fmt(result.equivalentResistanceOhm)} Ω`}
                </div>
              </div>
              <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                <div className="text-xs text-ink-muted">瞬时功率 p(t)</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-marker tabular-nums">
                  {result.isShortCircuit ? "过载" : `${fmt(instantSample.instantPowerW)} W`}
                </div>
              </div>
              <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                <div className="text-xs text-ink-muted">有功功率 P</div>
                <div
                  data-testid="circuit-active-power"
                  className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums"
                >
                  {result.isShortCircuit ? "过载" : `${fmt(result.activePowerW)} W`}
                </div>
              </div>
            </div>
          </Paper>
          </>
        }
        controls={
          <>
            {/* 左卡：电路开关与电源参数 */}
            <Paper stock="paper" rules="none" seed="cir-controls" className="space-y-3 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                <Power className="size-3.5 text-ink-you" />
                <span>电路开关与电源参数</span>
              </span>
              <Badge variant={state.mainSwitchClosed ? "secondary" : "outline"} className="text-xs">
                {result.isShortCircuit
                  ? "短路告警"
                  : state.mainSwitchClosed
                    ? sourceMode === "ac"
                      ? "交流运行中"
                      : "直流运行中"
                    : "已断路"}
              </Badge>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant={state.mainSwitchClosed ? "default" : "outline"}
                disabled={isReadonly}
                data-testid="circuit-main-switch-btn"
                onClick={handleToggleMainSwitch}
                className="h-8 gap-1.5 text-xs"
              >
                <Zap className="size-3.5" />
                <span>主开关 S₁：{state.mainSwitchClosed ? "已闭合" : "已断开"}</span>
              </Button>

              {presetMeta.hasBranchSwitch ? (
                <Button
                  type="button"
                  size="sm"
                  variant={state.branchSwitchClosed ? "secondary" : "outline"}
                  disabled={isReadonly}
                  data-testid="circuit-branch-switch-btn"
                  onClick={handleToggleBranchSwitch}
                  className="h-8 text-xs"
                >
                  支路开关 S₂：{state.branchSwitchClosed ? "已闭合" : "已断开"}
                </Button>
              ) : null}
            </div>

            {/* 电源电压调节（DC 电动势 / AC 有效值 U_rms & 峰值 U_m 联动） */}
            <div className="space-y-2 border-t border-line-soft pt-2.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink">
                    {sourceMode === "ac" ? "交流有效电压 U_rms" : "直流电源电压 U"}
                  </span>
                  <span className="font-mono font-bold text-ink tabular-nums">
                    {fmt(state.voltageV, 1)} V
                  </span>
                </div>
                <input
                  type="range"
                  min={1.5}
                  max={24}
                  step={0.5}
                  value={state.voltageV}
                  disabled={isReadonly}
                  aria-label="调节电源电压"
                  data-testid="circuit-voltage-slider"
                  onChange={(e) => {
                    const nextV = Number(e.target.value);
                    updateState((prev) => ({ ...prev, voltageV: nextV }));
                  }}
                  className="h-2 w-full cursor-pointer accent-ink-you disabled:cursor-not-allowed disabled:opacity-50"
                />
              </div>

              {sourceMode === "ac" ? (
                <>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-ink">峰值电压 Uₘ（= √2·U_rms）</span>
                      <span className="font-mono font-bold text-ink-you tabular-nums">
                        {fmt(result.peakVoltageV, 2)} V
                      </span>
                    </div>
                    <input
                      type="range"
                      min={2.1}
                      max={33.9}
                      step={0.5}
                      value={Number(result.peakVoltageV.toFixed(1))}
                      disabled={isReadonly}
                      aria-label="调节交流峰值电压"
                      data-testid="circuit-ac-peak-slider"
                      onChange={(e) => {
                        const nextPeak = Number(e.target.value);
                        const nextRms = Math.min(24, Math.max(1.5, Number((nextPeak / Math.SQRT2).toFixed(1))));
                        updateState((prev) => ({ ...prev, voltageV: nextRms }));
                      }}
                      className="h-2 w-full cursor-pointer accent-ink-you disabled:cursor-not-allowed disabled:opacity-50"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-ink">交流频率 f</span>
                      <span className="font-mono font-bold text-ink tabular-nums">
                        {acFrequencyHz} Hz（周期 {fmt(1000 / acFrequencyHz, 1)} ms）
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={200}
                      step={1}
                      value={acFrequencyHz}
                      disabled={isReadonly}
                      aria-label="调节交流频率"
                      data-testid="circuit-ac-freq-slider"
                      onChange={(e) => {
                        const nextHz = Number(e.target.value);
                        updateState((prev) => ({ ...prev, acFrequencyHz: nextHz }));
                      }}
                      className="h-2 w-full cursor-pointer accent-ink-you disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {[10, 50, 100].map((hz) => (
                        <Button
                          key={hz}
                          type="button"
                          size="sm"
                          variant={acFrequencyHz === hz ? "secondary" : "outline"}
                          disabled={isReadonly}
                          onClick={() => updateState((prev) => ({ ...prev, acFrequencyHz: hz }))}
                          className="h-6 px-2 font-mono text-xs"
                        >
                          {hz} Hz
                        </Button>
                      ))}
                    </div>
                  </div>
                </>
              ) : null}

              {/* 经典模式虚拟探针 */}
              <div className="space-y-1.5 border-t border-line-soft pt-2">
                <div className="text-xs font-bold text-ink">虚拟探针（任意节点电压 / 非接触支路电流）</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={classicNodeA}
                    onChange={(e) => setClassicNodeA(e.target.value)}
                    aria-label="经典模式电压表红表笔"
                    className="h-7 rounded-sm border border-line-soft bg-paper px-1.5 text-xs text-ink"
                  >
                    {classicProbeNodes.map((n) => (
                      <option key={`ca-${n.id}`} value={n.id}>{n.label}</option>
                    ))}
                  </select>
                  <select
                    value={classicNodeB}
                    onChange={(e) => setClassicNodeB(e.target.value)}
                    aria-label="经典模式电压表黑表笔"
                    className="h-7 rounded-sm border border-line-soft bg-paper px-1.5 text-xs text-ink"
                  >
                    {classicProbeNodes.map((n) => (
                      <option key={`cb-${n.id}`} value={n.id}>{n.label}</option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                  <span className="text-ink-muted">
                    探针 V_AB：<strong className="font-mono text-green">{fmt(classicProbeVoltageV, 2)} V</strong>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={classicAmmeterBranch}
                      onChange={(e) => setClassicAmmeterBranch(e.target.value)}
                      aria-label="经典模式非接触电流表位置"
                      className="h-6 rounded-sm border border-line-soft bg-paper px-1.5 text-xs text-ink"
                    >
                      {classicProbeBranches.map((b) => (
                        <option key={`cb-am-${b.id}`} value={b.id}>{b.label}</option>
                      ))}
                    </select>
                    <strong className="font-mono text-ink-you">{fmt(classicAmmeterReading.currentA, 2)} A</strong>
                  </div>
                </div>
              </div>
            </div>
          </Paper>

          {/* 右卡：各元件阻值调节与支路分压分流功率明细 */}
          <Paper stock="paper" rules="none" seed="cir-loads" className="space-y-2.5 p-3.5">
            <div className="text-xs font-bold text-ink">各支路 / 负载分压分流与功率明细</div>
              {state.components.map((comp) => {
                const reading = result.readings.find((r) => r.id === comp.id);
                return (
                  <div key={comp.id} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex items-center gap-1 font-medium text-ink">
                        {comp.kind === "bulb" ? (
                          <Lightbulb className="size-3.5 text-marker" />
                        ) : null}
                        <span>{comp.label}</span>
                      </span>
                      <span className="font-mono font-bold text-ink tabular-nums">
                        {fmt(comp.resistanceOhm, 1)} Ω
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={50}
                      step={1}
                      value={comp.resistanceOhm}
                      disabled={isReadonly}
                      aria-label={`调节 ${comp.label} 阻值`}
                      data-testid={`circuit-res-${comp.id}`}
                      onChange={(e) => {
                        const nextOhm = Number(e.target.value);
                        updateState((prev) => ({
                          ...prev,
                          components: prev.components.map((c) =>
                            c.id === comp.id ? { ...c, resistanceOhm: nextOhm } : c,
                          ),
                        }));
                      }}
                      className="h-2 w-full cursor-pointer accent-ink-you disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    {reading ? (
                      <div className="flex flex-wrap items-center justify-between text-xs text-ink-muted tabular-nums">
                        <span>
                          电流 {result.isShortCircuit ? "过载" : `${fmt(reading.currentA)} A`} · 分压{" "}
                          {fmt(reading.voltageV)} V
                        </span>
                        {comp.kind === "bulb" ? (
                          <span>
                            有功功率 {fmt(reading.powerW)} W · 亮度 {reading.brightnessPct}%
                          </span>
                        ) : (
                          <span>有功功率 {fmt(reading.powerW)} W</span>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </Paper>
          </>
        }
      />
        </>
      )}
    </div>
  );
}

export default CircuitLabPlugin;
