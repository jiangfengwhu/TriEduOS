import { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Gauge,
  Pause,
  Play,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import type { CircuitSourceMode } from "../../types";
import {
  generateExtendedWaveform,
  getEffectiveResistance,
  measureVirtualAmmeter,
  measureVirtualVoltmeter,
  solveDiodeRectifier,
  solveFreeBuilderCircuit,
  solveRcTransient,
  solveRlcSeriesCircuit,
  type CircuitDiagramStyle,
  type CurrentFlowVisualMode,
  type ExtendedCircuitComponent,
  type ExtendedCircuitMode,
  type ExtendedCircuitNode,
  type ExtendedComponentKind,
} from "./circuit-engine";

function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "∞";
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

const LABEL_HALO = {
  paintOrder: "stroke" as const,
  stroke: "var(--ll-paper, #f8f7f4)",
  strokeWidth: 3.5,
  strokeLinejoin: "round" as const,
};

export const COMPONENT_PALETTE: ReadonlyArray<{
  kind: ExtendedComponentKind;
  labelZh: string;
}> = [
  { kind: "resistor", labelZh: "定值电阻 R" },
  { kind: "rheostat", labelZh: "滑动变阻器" },
  { kind: "bulb", labelZh: "小灯泡 L" },
  { kind: "switch", labelZh: "开关 S" },
  { kind: "capacitor", labelZh: "电容器 C" },
  { kind: "inductor", labelZh: "电感线圈 L" },
  { kind: "diode", labelZh: "二极管 D" },
  { kind: "fuse", labelZh: "保险丝 F" },
];

export function createDefaultFreeComponents(): ExtendedCircuitComponent[] {
  return [
    { id: "fb-r1", kind: "rheostat", label: "滑动变阻器 Rₚ", resistanceOhm: 20, wiperRatio: 0.5 },
    { id: "fb-l1", kind: "bulb", label: "小灯泡 L₁", resistanceOhm: 8, ratedPowerW: 4 },
    { id: "fb-f1", kind: "fuse", label: "保险丝 F₁", resistanceOhm: 0, ratedCurrentA: 2.5, blown: false },
  ];
}

export interface CircuitExtendedViewProps {
  mode: Exclude<ExtendedCircuitMode, "classic">;
  isReadonly: boolean;
  sourceMode: CircuitSourceMode;
  voltageV: number;
  acFrequencyHz: number;
  mainSwitchClosed: boolean;
  flowMode: CurrentFlowVisualMode;
  diagramStyle: CircuitDiagramStyle;
  scopeRunning: boolean;
  msPerDiv: number;
  scopeTimeSec: number;
  onToggleScopeRunning: () => void;
  onChangeMsPerDiv: (ms: number) => void;
  onChangeVoltage: (v: number) => void;
  onChangeFrequency: (hz: number) => void;
  onToggleMainSwitch: () => void;
}

export function CircuitExtendedView({
  mode,
  isReadonly,
  sourceMode,
  voltageV,
  acFrequencyHz,
  mainSwitchClosed,
  flowMode,
  diagramStyle,
  scopeRunning,
  msPerDiv,
  scopeTimeSec,
  onToggleScopeRunning,
  onChangeMsPerDiv,
  onChangeVoltage,
  onChangeFrequency,
  onToggleMainSwitch,
}: CircuitExtendedViewProps) {
  // RLC 状态
  const [rlcR, setRlcR] = useState(12);
  const [rlcL, setRlcL] = useState(80); // mH
  const [rlcC, setRlcC] = useState(120); // μF
  const [rlcFuseRated, setRlcFuseRated] = useState(3.0);
  const [rlcFuseBlownLatched, setRlcFuseBlownLatched] = useState(false);

  // RC 暂态状态
  const [rcR, setRcR] = useState(100);
  const [rcC, setRcC] = useState(470); // μF
  const [rcPhase, setRcPhase] = useState<"charge" | "discharge">("charge");
  const [rcSampleTimeMs, setRcSampleTimeMs] = useState(50);

  // 二极管整流状态
  const [diodeR, setDiodeR] = useState(10);
  const [diodeDir, setDiodeDir] = useState<"forward" | "reverse">("forward");
  const [diodeFuseRated, setDiodeFuseRated] = useState(3.0);
  const [diodeFuseBlownLatched, setDiodeFuseBlownLatched] = useState(false);

  // 自由元件组合状态
  const [freeComponents, setFreeComponents] = useState<ExtendedCircuitComponent[]>(
    createDefaultFreeComponents,
  );
  const [compSeq, setCompSeq] = useState(4);

  // 虚拟探针选择
  const [probeNodeA, setProbeNodeA] = useState("N0");
  const [probeNodeB, setProbeNodeB] = useState("N1");
  const [ammeterBranchId, setAmmeterBranchId] = useState("main");

  const rlcResult = useMemo(
    () =>
      solveRlcSeriesCircuit({
        sourceMode,
        voltageV,
        frequencyHz: acFrequencyHz,
        resistanceOhm: rlcR,
        inductanceMh: rlcL,
        capacitanceUf: rlcC,
        switchClosed: mainSwitchClosed,
        fuseRatedCurrentA: rlcFuseRated,
        fuseBlown: rlcFuseBlownLatched,
      }),
    [
      sourceMode,
      voltageV,
      acFrequencyHz,
      rlcR,
      rlcL,
      rlcC,
      mainSwitchClosed,
      rlcFuseRated,
      rlcFuseBlownLatched,
    ],
  );

  const rcResult = useMemo(
    () =>
      solveRcTransient({
        voltageV,
        resistanceOhm: rcR,
        capacitanceUf: rcC,
        phase: rcPhase,
        timeSec: rcSampleTimeMs / 1000,
      }),
    [voltageV, rcR, rcC, rcPhase, rcSampleTimeMs],
  );

  const diodeResult = useMemo(
    () =>
      solveDiodeRectifier({
        sourceMode,
        voltageV,
        frequencyHz: acFrequencyHz,
        loadResistanceOhm: diodeR,
        diodeDirection: diodeDir,
        switchClosed: mainSwitchClosed,
        fuseRatedCurrentA: diodeFuseRated,
        fuseBlown: diodeFuseBlownLatched,
      }),
    [
      sourceMode,
      voltageV,
      acFrequencyHz,
      diodeR,
      diodeDir,
      mainSwitchClosed,
      diodeFuseRated,
      diodeFuseBlownLatched,
    ],
  );

  const freeResult = useMemo(
    () =>
      solveFreeBuilderCircuit({
        sourceMode,
        voltageV,
        frequencyHz: acFrequencyHz,
        mainSwitchClosed,
        components: freeComponents,
      }),
    [sourceMode, voltageV, acFrequencyHz, mainSwitchClosed, freeComponents],
  );

  const isFuseBlownNow =
    (mode === "rlc-series" && (rlcResult.fuseBlown || rlcFuseBlownLatched)) ||
    (mode === "diode-rectifier" && (diodeResult.fuseBlown || diodeFuseBlownLatched)) ||
    (mode === "free-builder" && freeResult.fuseBlownIds.length > 0);

  const handleResetFuses = () => {
    if (isReadonly) return;
    if (mode === "rlc-series") {
      setRlcFuseBlownLatched(false);
      if (rlcResult.fuseBlown) setRlcFuseRated((r) => Math.max(r, 5));
    } else if (mode === "diode-rectifier") {
      setDiodeFuseBlownLatched(false);
      if (diodeResult.fuseBlown) setDiodeFuseRated((r) => Math.max(r, 5));
    } else if (mode === "free-builder") {
      setFreeComponents((prev) =>
        prev.map((c) =>
          c.kind === "fuse"
            ? {
                ...c,
                blown: false,
                ratedCurrentA:
                  freeResult.fuseBlownIds.includes(c.id)
                    ? Math.max(c.ratedCurrentA ?? 3, 5)
                    : c.ratedCurrentA,
              }
            : c,
        ),
      );
    }
  };

  const handleAddFreeComponent = (kind: ExtendedComponentKind) => {
    if (isReadonly || freeComponents.length >= 6) return;
    const idx = compSeq;
    setCompSeq((n) => n + 1);
    const id = `fb-${kind}-${idx}`;
    const map: Record<ExtendedComponentKind, ExtendedCircuitComponent> = {
      resistor: { id, kind: "resistor", label: `定值电阻 R${idx}`, resistanceOhm: 10 },
      rheostat: { id, kind: "rheostat", label: `滑动变阻器 Rₚ${idx}`, resistanceOhm: 30, wiperRatio: 0.5 },
      bulb: { id, kind: "bulb", label: `小灯泡 L${idx}`, resistanceOhm: 8, ratedPowerW: 4 },
      switch: { id, kind: "switch", label: `支路开关 S${idx}`, resistanceOhm: 0, closed: true },
      capacitor: { id, kind: "capacitor", label: `电容器 C${idx}`, resistanceOhm: 0, capacitanceUf: 100 },
      inductor: { id, kind: "inductor", label: `电感线圈 L${idx}`, resistanceOhm: 0, inductanceMh: 60 },
      diode: { id, kind: "diode", label: `二极管 D${idx}`, resistanceOhm: 0, diodeDirection: "forward" },
      fuse: { id, kind: "fuse", label: `保险丝 F${idx}`, resistanceOhm: 0, ratedCurrentA: 2.5, blown: false },
    };
    setFreeComponents((prev) => [...prev, map[kind]]);
  };

  const handleRemoveFreeComponent = (id: string) => {
    if (isReadonly || freeComponents.length <= 1) return;
    setFreeComponents((prev) => prev.filter((c) => c.id !== id));
  };

  // 构建当前模式的虚拟节点列表（用于电压表探针）与支路列表（用于非接触电流表）
  const probeNodes: ExtendedCircuitNode[] = useMemo(() => {
    if (mode === "rlc-series") {
      return [
        { id: "N0", label: "电源正极 N₀", potentialV: rlcResult.rmsVoltageV },
        { id: "N1", label: "电阻 R 后 N₁", potentialV: Math.max(0, rlcResult.rmsVoltageV - rlcResult.voltageR) },
        { id: "N2", label: "电感 L 后 N₂", potentialV: rlcResult.voltageC },
        { id: "N3", label: "电源负极 N₃", potentialV: 0 },
      ];
    }
    if (mode === "rc-transient") {
      return [
        { id: "N0", label: "电源正极 N₀", potentialV: rcPhase === "charge" ? voltageV : rcResult.capacitorVoltageV },
        { id: "N1", label: "电容正极 N₁", potentialV: rcResult.capacitorVoltageV },
        { id: "N2", label: "参考地 N₂", potentialV: 0 },
      ];
    }
    if (mode === "diode-rectifier") {
      return [
        { id: "N0", label: "电源端 N₀", potentialV: voltageV },
        { id: "N1", label: "二极管阴极 N₁", potentialV: diodeResult.avgOutputVoltageV },
        { id: "N2", label: "回路地 N₂", potentialV: 0 },
      ];
    }
    return freeResult.nodes;
  }, [mode, rlcResult, rcPhase, voltageV, rcResult, diodeResult, freeResult.nodes]);

  const probeBranches = useMemo(() => {
    if (mode === "rlc-series") {
      return [
        { id: "main", label: "主回路干路", currentA: rlcResult.rmsCurrentA },
        { id: "r", label: "电阻 R 处", currentA: rlcResult.rmsCurrentA },
        { id: "l", label: "电感 L 处", currentA: rlcResult.rmsCurrentA },
        { id: "c", label: "电容 C 处", currentA: rlcResult.rmsCurrentA },
      ];
    }
    if (mode === "rc-transient") {
      return [
        { id: "main", label: "RC 串联回路", currentA: rcResult.currentA },
        { id: "cap", label: "电容支路", currentA: rcResult.currentA },
      ];
    }
    if (mode === "diode-rectifier") {
      return [
        { id: "main", label: "整流负载干路", currentA: diodeResult.rmsCurrentA },
        { id: "avg", label: "直流平均电流", currentA: diodeResult.avgCurrentA },
      ];
    }
    return [
      { id: "main", label: "串联干路", currentA: freeResult.rmsCurrentA },
      ...freeResult.readings.map((r) => ({ id: r.id, label: r.label, currentA: r.currentA })),
    ];
  }, [mode, rlcResult, rcResult, diodeResult, freeResult]);

  const safeNodeA = probeNodes.some((n) => n.id === probeNodeA) ? probeNodeA : (probeNodes[0]?.id ?? "N0");
  const safeNodeB = probeNodes.some((n) => n.id === probeNodeB) ? probeNodeB : (probeNodes[probeNodes.length - 1]?.id ?? "N1");
  const probeVoltageV = measureVirtualVoltmeter(probeNodes, safeNodeA, safeNodeB);
  const ammeterReading = measureVirtualAmmeter(probeBranches, ammeterBranchId);

  // 示波器采样
  const timeWindowSec = (msPerDiv * SCOPE_DIVS_X) / 1000;
  const waveformSamples = useMemo(() => {
    if (mode === "rlc-series") {
      return generateExtendedWaveform(
        {
          mode: "rlc-series",
          sourceMode,
          frequencyHz: acFrequencyHz,
          peakVoltageV: rlcResult.peakVoltageV,
          peakCurrentA: rlcResult.peakCurrentA,
          phaseAngleRad: rlcResult.phaseAngleRad,
          isBlocked: rlcResult.isOpenCircuit || rlcResult.fuseBlown,
        },
        scopeTimeSec,
        timeWindowSec,
        160,
      );
    }
    if (mode === "rc-transient") {
      return generateExtendedWaveform(
        {
          mode: "rc-transient",
          sourceMode: "dc",
          frequencyHz: 50,
          peakVoltageV: voltageV,
          peakCurrentA: voltageV / Math.max(1, rcR),
          phaseAngleRad: 0,
          rcParams: {
            voltageV,
            resistanceOhm: rcR,
            capacitanceUf: rcC,
            phase: rcPhase,
            timeSec: rcSampleTimeMs / 1000,
          },
        },
        0,
        timeWindowSec,
        160,
      );
    }
    if (mode === "diode-rectifier") {
      return generateExtendedWaveform(
        {
          mode: "diode-rectifier",
          sourceMode,
          frequencyHz: acFrequencyHz,
          peakVoltageV: sourceMode === "ac" ? voltageV * Math.SQRT2 : voltageV,
          peakCurrentA: diodeResult.peakCurrentA,
          phaseAngleRad: 0,
          diodeDirection: diodeDir,
          isBlocked: !diodeResult.conducting,
        },
        scopeTimeSec,
        timeWindowSec,
        160,
      );
    }
    return generateExtendedWaveform(
      {
        mode: "free-builder",
        sourceMode,
        frequencyHz: acFrequencyHz,
        peakVoltageV: sourceMode === "ac" ? voltageV * Math.SQRT2 : voltageV,
        peakCurrentA: freeResult.peakCurrentA,
        phaseAngleRad: freeResult.phaseAngleRad,
        isBlocked: freeResult.isOpenCircuit || freeResult.fuseBlownIds.length > 0,
      },
      scopeTimeSec,
      timeWindowSec,
      160,
    );
  }, [
    mode,
    sourceMode,
    acFrequencyHz,
    voltageV,
    rlcResult,
    rcR,
    rcC,
    rcPhase,
    rcSampleTimeMs,
    diodeResult,
    diodeDir,
    freeResult,
    scopeTimeSec,
    timeWindowSec,
  ]);

  const { voltagePath, currentPath, vScaleMax, iScaleMax } = useMemo(() => {
    const maxV = Math.max(
      12,
      ...waveformSamples.map((s) => Math.abs(s.voltageV) * 1.25),
    );
    const vMax = Math.ceil(maxV / 4) * 4;
    const maxI = Math.max(
      0.5,
      ...waveformSamples.map((s) => Math.abs(s.currentA) * 1.3),
    );
    const iMax = Math.ceil(maxI * 2) / 2;
    const midY = SCOPE_PAD_Y + SCOPE_PLOT_H / 2;
    const halfH = SCOPE_PLOT_H / 2 - 4;
    const n = waveformSamples.length;
    const vPts: string[] = [];
    const iPts: string[] = [];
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
  }, [waveformSamples]);

  // 电流粒子动画参数
  const activeCurrentA =
    mode === "rlc-series"
      ? rlcResult.rmsCurrentA
      : mode === "rc-transient"
        ? Math.abs(rcResult.currentA)
        : mode === "diode-rectifier"
          ? diodeResult.rmsCurrentA
          : freeResult.rmsCurrentA;
  const hasFlow = flowMode !== "hidden" && activeCurrentA > 0.01 && !isFuseBlownNow;
  const flowPhase = (scopeTimeSec * 220 * (flowMode === "electron" ? -1 : 1)) % 36;

  // 顶部元件列表（用于在 SVG 顶部导线上绘制）
  const diagramItems: Array<{
    id: string;
    kind: ExtendedComponentKind;
    label: string;
    subText: string;
    blown?: boolean;
    closed?: boolean;
    diodeDir?: "forward" | "reverse";
    brightnessPct?: number;
  }> = useMemo(() => {
    if (mode === "rlc-series") {
      return [
        { id: "r", kind: "resistor", label: `R ${rlcR}Ω`, subText: `${fmt(rlcResult.voltageR, 1)}V` },
        { id: "l", kind: "inductor", label: `L ${rlcL}mH`, subText: `XL=${fmt(rlcResult.inductiveReactanceOhm, 1)}Ω` },
        { id: "c", kind: "capacitor", label: `C ${rlcC}μF`, subText: `XC=${fmt(rlcResult.capacitiveReactanceOhm, 1)}Ω` },
        { id: "f", kind: "fuse", label: `F ${rlcFuseRated}A`, subText: isFuseBlownNow ? "已熔断" : "完好", blown: isFuseBlownNow },
      ];
    }
    if (mode === "rc-transient") {
      return [
        { id: "r", kind: "resistor", label: `R ${rcR}Ω`, subText: `${fmt(rcResult.resistorVoltageV, 1)}V` },
        { id: "c", kind: "capacitor", label: `C ${rcC}μF`, subText: `uC=${fmt(rcResult.capacitorVoltageV, 1)}V` },
      ];
    }
    if (mode === "diode-rectifier") {
      return [
        { id: "d", kind: "diode", label: diodeDir === "forward" ? "D 正向" : "D 反向", subText: diodeResult.conducting ? "导通" : "截止", diodeDir },
        { id: "r", kind: "resistor", label: `负载 R ${diodeR}Ω`, subText: `${fmt(diodeResult.avgOutputVoltageV, 1)}V` },
        { id: "f", kind: "fuse", label: `F ${diodeFuseRated}A`, subText: isFuseBlownNow ? "已熔断" : "完好", blown: isFuseBlownNow },
      ];
    }
    return freeComponents.map((c) => {
      const rd = freeResult.readings.find((r) => r.id === c.id);
      return {
        id: c.id,
        kind: c.kind,
        label: c.label,
        subText: rd?.statusText ?? "",
        blown: c.blown || freeResult.fuseBlownIds.includes(c.id),
        closed: c.closed,
        diodeDir: c.diodeDirection,
        brightnessPct: rd?.brightnessPct ?? 0,
      };
    });
  }, [
    mode,
    rlcR,
    rlcL,
    rlcC,
    rlcFuseRated,
    rlcResult,
    isFuseBlownNow,
    rcR,
    rcC,
    rcResult,
    diodeDir,
    diodeR,
    diodeFuseRated,
    diodeResult,
    freeComponents,
    freeResult,
  ]);

  const wireStroke = isFuseBlownNow
    ? "var(--ll-red, #c94a3c)"
    : activeCurrentA > 0.01
      ? "var(--ll-ink-you, #2b5b84)"
      : "var(--ll-ink-muted, #463f38)";

  return (
    <div className="space-y-3" data-testid={`circuit-extended-${mode}`}>
      {/* 保险丝熔断告警 + 一键更换复位 */}
      {isFuseBlownNow ? (
        <div
          role="alert"
          data-testid="circuit-fuse-blown-alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-red/60 bg-red/12 p-3 text-xs font-medium text-red"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0" />
            <span>保险丝已过流熔断并自动切断回路！请调大电阻或点击右侧按钮更换保险丝复位。</span>
          </span>
          {!isReadonly ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="circuit-fuse-reset-btn"
              onClick={handleResetFuses}
              className="h-7 gap-1 border-red/50 px-2.5 text-xs text-red"
            >
              <RefreshCw className="size-3.5" />
              <span>更换保险丝复位</span>
            </Button>
          ) : null}
        </div>
      ) : null}

      <SubjectToolWorkspaceLayout
        controlsTestId="circuit-extended-controls"
        stage={
          <>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[7fr_5fr]">
              {/* 左侧：SVG 扩展电路原理图 / 实物风格图 */}
              <div className="flex items-center justify-center overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
                <svg
                  viewBox="0 0 560 300"
                  role="img"
                  aria-label="PhET 扩展交直流电路仿真画布"
                  data-testid="circuit-extended-svg"
                  className="block h-auto max-h-[300px] w-full select-none"
                >
                  {/* 主回路导线 */}
                  <path
                    d="M 70 232 L 70 74 L 490 74 L 490 232 L 70 232"
                    fill="none"
                    stroke={wireStroke}
                    strokeWidth={diagramStyle === "realistic" ? "4.5" : "2.8"}
                    strokeLinejoin="round"
                  />

                  {/* 电流粒子动画（电子流 负→正 / 常规电流 正→负） */}
                  {hasFlow ? (
                    <path
                      d="M 70 232 L 70 74 L 490 74 L 490 232 L 70 232"
                      fill="none"
                      stroke={
                        flowMode === "electron"
                          ? "var(--ll-ink-you, #2b5b84)"
                          : "var(--ll-marker, #d96b38)"
                      }
                      strokeWidth="3.2"
                      strokeLinecap="round"
                      strokeDasharray="4 14"
                      strokeDashoffset={flowPhase}
                    />
                  ) : null}

                  {/* 左侧电源（AC / DC × 符号图 / 实物图） */}
                  <g transform="translate(70, 152)">
                    {sourceMode === "ac" && mode !== "rc-transient" ? (
                      <>
                        <circle
                          cx="0"
                          cy="0"
                          r="26"
                          fill={diagramStyle === "realistic" ? "var(--ll-paper-shade, #ece7dc)" : "var(--ll-paper, #f8f7f4)"}
                          stroke="var(--ll-ink-you, #2b5b84)"
                          strokeWidth="2.2"
                        />
                        <path
                          d="M -13 0 C -8 -11, -3 -11, 0 0 C 3 11, 8 11, 13 0"
                          fill="none"
                          stroke="var(--ll-ink-you, #2b5b84)"
                          strokeWidth="2.4"
                          strokeLinecap="round"
                        />
                      </>
                    ) : (
                      <>
                        <rect
                          x="-24"
                          y="-28"
                          width="48"
                          height="56"
                          rx={diagramStyle === "realistic" ? "6" : "2"}
                          fill={diagramStyle === "realistic" ? "var(--ll-marker, #d96b38)" : "var(--ll-paper, #f8f7f4)"}
                          fillOpacity={diagramStyle === "realistic" ? "0.22" : "1"}
                          stroke="var(--ll-ink, #1e1b18)"
                          strokeWidth="1.8"
                        />
                        <line x1="-13" y1="-9" x2="13" y2="-9" stroke="var(--ll-red, #c94a3c)" strokeWidth="3" />
                        <line x1="-7" y1="8" x2="7" y2="8" stroke="var(--ll-ink, #1e1b18)" strokeWidth="3" />
                      </>
                    )}
                    <text
                      x="32"
                      y="4"
                      textAnchor="start"
                      fontSize="11"
                      fontFamily="var(--font-mono)"
                      fontWeight="700"
                      fill="var(--ll-ink, #1e1b18)"
                      style={LABEL_HALO}
                    >
                      {fmt(voltageV, 1)}V{sourceMode === "ac" && mode !== "rc-transient" ? `/${acFrequencyHz}Hz` : ""}
                    </text>
                  </g>

                  {/* 顶部元件链 */}
                  {diagramItems.map((item, idx) => {
                    const count = diagramItems.length;
                    const x = 130 + ((idx + 0.5) / count) * 320;
                    return (
                      <g key={item.id} transform={`translate(${x}, 74)`}>
                        {item.kind === "resistor" || item.kind === "rheostat" ? (
                          <>
                            <rect
                              x="-30"
                              y="-13"
                              width="60"
                              height="26"
                              rx={diagramStyle === "realistic" ? "6" : "2"}
                              fill="var(--ll-paper, #f8f7f4)"
                              stroke="var(--ll-ink, #1e1b18)"
                              strokeWidth="2"
                            />
                            {diagramStyle === "realistic" ? (
                              <>
                                <line x1="-16" y1="-12" x2="-16" y2="12" stroke="var(--ll-red, #c94a3c)" strokeWidth="3" />
                                <line x1="-4" y1="-12" x2="-4" y2="12" stroke="var(--ll-marker, #d96b38)" strokeWidth="3" />
                                <line x1="8" y1="-12" x2="8" y2="12" stroke="var(--ll-green, #2f7d4d)" strokeWidth="3" />
                              </>
                            ) : null}
                            {item.kind === "rheostat" ? (
                              <path d="M 0 -24 L 0 -13 M -5 -18 L 0 -13 L 5 -18" fill="none" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="2" />
                            ) : null}
                          </>
                        ) : item.kind === "inductor" ? (
                          <>
                            <rect x="-32" y="-14" width="64" height="28" fill="var(--ll-paper, #f8f7f4)" />
                            <path
                              d="M -28 0 Q -21 -16 -14 0 Q -7 -16 0 0 Q 7 -16 14 0 Q 21 -16 28 0"
                              fill="none"
                              stroke="var(--ll-ink-you, #2b5b84)"
                              strokeWidth={diagramStyle === "realistic" ? "3.2" : "2.2"}
                            />
                          </>
                        ) : item.kind === "capacitor" ? (
                          <>
                            <rect x="-14" y="-18" width="28" height="36" fill="var(--ll-paper, #f8f7f4)" />
                            <line x1="-7" y1="-16" x2="-7" y2="16" stroke="var(--ll-green, #2f7d4d)" strokeWidth="3" />
                            <line x1="7" y1="-16" x2="7" y2="16" stroke="var(--ll-green, #2f7d4d)" strokeWidth="3" />
                          </>
                        ) : item.kind === "diode" ? (
                          <>
                            <rect x="-20" y="-16" width="40" height="32" fill="var(--ll-paper, #f8f7f4)" />
                            {item.diodeDir === "reverse" ? (
                              <>
                                <polygon points="10,-11 10,11 -10,0" fill="var(--ll-marker, #d96b38)" fillOpacity="0.25" stroke="var(--ll-marker, #d96b38)" strokeWidth="2" />
                                <line x1="-10" y1="-11" x2="-10" y2="11" stroke="var(--ll-marker, #d96b38)" strokeWidth="2.5" />
                              </>
                            ) : (
                              <>
                                <polygon points="-10,-11 -10,11 10,0" fill="var(--ll-green, #2f7d4d)" fillOpacity="0.25" stroke="var(--ll-green, #2f7d4d)" strokeWidth="2" />
                                <line x1="10" y1="-11" x2="10" y2="11" stroke="var(--ll-green, #2f7d4d)" strokeWidth="2.5" />
                              </>
                            )}
                          </>
                        ) : item.kind === "fuse" ? (
                          <>
                            <rect
                              x="-24"
                              y="-11"
                              width="48"
                              height="22"
                              rx="4"
                              fill="var(--ll-paper, #f8f7f4)"
                              stroke={item.blown ? "var(--ll-red, #c94a3c)" : "var(--ll-ink, #1e1b18)"}
                              strokeWidth="2"
                            />
                            {item.blown ? (
                              <path d="M -18 0 L -5 0 M 5 0 L 18 0" stroke="var(--ll-red, #c94a3c)" strokeWidth="2.4" />
                            ) : (
                              <path d="M -18 0 Q -9 -7 0 0 Q 9 7 18 0" fill="none" stroke="var(--ll-marker, #d96b38)" strokeWidth="2" />
                            )}
                          </>
                        ) : item.kind === "bulb" ? (
                          <>
                            <circle cx="0" cy="0" r="22" fill="var(--ll-marker, #d96b38)" fillOpacity={Math.min(0.8, (item.brightnessPct ?? 0) / 115)} />
                            <circle cx="0" cy="0" r="16" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-marker, #d96b38)" strokeWidth="2" />
                            <line x1="-9" y1="-9" x2="9" y2="9" stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.6" />
                            <line x1="9" y1="-9" x2="-9" y2="9" stroke="var(--ll-ink, #1e1b18)" strokeWidth="1.6" />
                          </>
                        ) : (
                          <>
                            <rect x="-22" y="-12" width="44" height="24" fill="var(--ll-paper, #f8f7f4)" />
                            <circle cx="-14" cy="0" r="3.5" fill="var(--ll-ink, #1e1b18)" />
                            <circle cx="14" cy="0" r="3.5" fill="var(--ll-ink, #1e1b18)" />
                            <line
                              x1="-14"
                              y1="0"
                              x2="13"
                              y2={item.closed === false ? "-13" : "0"}
                              stroke={item.closed === false ? "var(--ll-marker, #d96b38)" : "var(--ll-green, #2f7d4d)"}
                              strokeWidth="3"
                              strokeLinecap="round"
                            />
                          </>
                        )}
                        <text
                          x="0"
                          y="-22"
                          textAnchor="middle"
                          fontSize="10.5"
                          fontWeight="700"
                          fill="var(--ll-ink, #1e1b18)"
                          style={LABEL_HALO}
                        >
                          {item.label}
                        </text>
                        <text
                          x="0"
                          y="28"
                          textAnchor="middle"
                          fontSize="10"
                          fontFamily="var(--font-mono)"
                          fill="var(--ll-ink-muted, #463f38)"
                          style={LABEL_HALO}
                        >
                          {item.subText}
                        </text>
                      </g>
                    );
                  })}

                  {/* 底部主开关 S1 */}
                  <g
                    transform="translate(200, 232)"
                    role="button"
                    tabIndex={isReadonly ? -1 : 0}
                    aria-label={mainSwitchClosed ? "断开主开关" : "闭合主开关"}
                    onClick={onToggleMainSwitch}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onToggleMainSwitch();
                      }
                    }}
                    className={isReadonly ? "" : "cursor-pointer"}
                  >
                    <rect x="-32" y="-16" width="64" height="32" fill="var(--ll-paper, #f8f7f4)" />
                    <circle cx="-20" cy="0" r="4" fill="var(--ll-ink, #1e1b18)" />
                    <circle cx="20" cy="0" r="4" fill="var(--ll-ink, #1e1b18)" />
                    <line
                      x1="-20"
                      y1="0"
                      x2="18"
                      y2={mainSwitchClosed ? "0" : "-16"}
                      stroke={mainSwitchClosed ? "var(--ll-green, #2f7d4d)" : "var(--ll-marker, #d96b38)"}
                      strokeWidth="3.2"
                      strokeLinecap="round"
                    />
                    <text x="0" y="25" textAnchor="middle" fontSize="11" fontWeight="600" fill="var(--ll-ink, #1e1b18)" style={LABEL_HALO}>
                      主开关 S₁（{mainSwitchClosed ? "闭合" : "断开"}）
                    </text>
                  </g>

                  {/* 虚拟非接触式电流表探针读数 */}
                  <g transform="translate(380, 232)">
                    <circle cx="0" cy="0" r="24" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="2.2" />
                    <text x="0" y="-3" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ll-ink-you, #2b5b84)">
                      探针 A
                    </text>
                    <text x="0" y="12" textAnchor="middle" fontSize="10.5" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                      {fmt(ammeterReading.currentA, 2)}A
                    </text>
                  </g>

                  {/* 右侧虚拟电压表探针读数 */}
                  <g transform="translate(490, 152)">
                    <circle cx="0" cy="0" r="24" fill="var(--ll-paper, #f8f7f4)" stroke="var(--ll-green, #2f7d4d)" strokeWidth="2.2" />
                    <text x="0" y="-3" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ll-green, #2f7d4d)">
                      探针 V
                    </text>
                    <text x="0" y="12" textAnchor="middle" fontSize="10.5" fontFamily="var(--font-mono)" fontWeight="700" fill="var(--ll-ink, #1e1b18)">
                      {fmt(probeVoltageV, 1)}V
                    </text>
                  </g>
                </svg>
              </div>

              {/* 右侧：带真实相位差的双通道示波器 */}
              <Paper stock="paper" rules="none" seed="cir-ext-scope" className="space-y-2.5 p-3" data-testid="circuit-extended-oscilloscope">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-ink">
                    <Activity className="size-3.5 text-ink-you" />
                    <span>双通道示波器 · 相位与暂态波形</span>
                    <Badge variant="outline" className="font-mono text-xs">
                      {mode === "rlc-series"
                        ? `Δφ=${fmt(rlcResult.phaseAngleDeg, 1)}° · cosφ=${fmt(rlcResult.powerFactor, 2)}`
                        : mode === "rc-transient"
                          ? `τ=${fmt(rcResult.tauSec * 1000, 1)}ms`
                          : mode === "diode-rectifier"
                            ? diodeDir === "forward"
                              ? "正半周整流"
                              : "负半周整流"
                            : `Δφ=${fmt(freeResult.phaseAngleDeg, 1)}°`}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={onToggleScopeRunning}
                      className="h-6 gap-1 px-2 text-xs"
                    >
                      {scopeRunning ? <Pause className="size-3" /> : <Play className="size-3" />}
                      <span>{scopeRunning ? "暂停" : "继续"}</span>
                    </Button>
                    {TIMEBASE_OPTIONS_MS_PER_DIV.map((ms) => (
                      <Button
                        key={ms}
                        type="button"
                        size="sm"
                        variant={msPerDiv === ms ? "secondary" : "ghost"}
                        onClick={() => onChangeMsPerDiv(ms)}
                        className="h-6 px-1.5 font-mono text-xs"
                      >
                        {ms}ms
                      </Button>
                    ))}
                  </div>
                </div>

                <div className="overflow-hidden rounded-sm border border-line-soft bg-paper p-1.5">
                  <svg
                    viewBox={`0 0 ${SCOPE_W} ${SCOPE_H}`}
                    role="img"
                    aria-label="扩展模式双通道示波器波形"
                    className="block h-auto w-full select-none"
                  >
                    {Array.from({ length: SCOPE_DIVS_X + 1 }, (_, i) => {
                      const x = SCOPE_PAD_X + (i / SCOPE_DIVS_X) * SCOPE_PLOT_W;
                      return (
                        <line
                          key={`evx-${i}`}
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
                          key={`ehy-${i}`}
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
                    <text x={SCOPE_PAD_X - 4} y={SCOPE_PAD_Y + 8} textAnchor="end" fontSize="9" fontFamily="var(--font-mono)" fill="var(--ll-ink-you, #2b5b84)">
                      +{vScaleMax}V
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
                    <path d={voltagePath} fill="none" stroke="var(--ll-ink-you, #2b5b84)" strokeWidth="2.2" strokeLinejoin="round" />
                    <path d={currentPath} fill="none" stroke="var(--ll-marker, #d96b38)" strokeWidth="2" strokeDasharray="6 3" strokeLinejoin="round" />
                  </svg>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted tabular-nums">
                  <span className="font-medium text-ink-you">
                    CH1 {mode === "rc-transient" ? "电容电压 u_C(t)" : "电源电压 u(t)"}
                  </span>
                  <span className="font-medium text-marker">
                    CH2 回路电流 i(t)
                  </span>
                </div>
              </Paper>
            </div>

            {/* 关键电学指标读数条 */}
            <Paper stock="paper" rules="none" seed="cir-ext-metrics" className="space-y-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 font-bold text-ink">
                  <Gauge className="size-3.5 text-green" />
                  <span>
                    {mode === "rlc-series"
                      ? `RLC 交流阻抗与相位监测 · ${rlcResult.circuitNatureZh}`
                      : mode === "rc-transient"
                        ? "RC 充放电暂态响应监测"
                        : mode === "diode-rectifier"
                          ? `二极管整流特性 · ${diodeResult.statusZh}`
                          : "自由组合电路实时分析"}
                  </span>
                </span>
                {mode === "rlc-series" && rlcResult.resonanceFreqHz !== null ? (
                  <Badge variant={rlcResult.isNearResonance ? "secondary" : "outline"} className="font-mono text-xs">
                    谐振频率 f₀ = {fmt(rlcResult.resonanceFreqHz, 1)} Hz
                  </Badge>
                ) : null}
              </div>

              {mode === "rlc-series" ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">感抗 X_L</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">{fmt(rlcResult.inductiveReactanceOhm, 1)} Ω</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">容抗 X_C</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">{fmt(rlcResult.capacitiveReactanceOhm, 1)} Ω</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">总阻抗 Z</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-ink-you tabular-nums">{fmt(rlcResult.impedanceOhm, 2)} Ω</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">相位差 Δφ</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-marker tabular-nums">{fmt(rlcResult.phaseAngleDeg, 1)}°</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">功率因数 cosφ</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums">{fmt(rlcResult.powerFactor, 3)}</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">有功功率 P</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums">{fmt(rlcResult.activePowerW, 2)} W</div>
                  </div>
                </div>
              ) : mode === "rc-transient" ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">时间常数 τ = RC</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">{fmt(rcResult.tauSec * 1000, 1)} ms</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">电容电压 u_C(t)</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-ink-you tabular-nums">{fmt(rcResult.capacitorVoltageV, 2)} V</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">瞬时电流 i(t)</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-marker tabular-nums">{fmt(rcResult.currentA * 1000, 1)} mA</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">储能 E_C</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums">{fmt(rcResult.storedEnergyMj, 2)} mJ</div>
                  </div>
                </div>
              ) : mode === "diode-rectifier" ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">平均输出电压</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-ink-you tabular-nums">{fmt(diodeResult.avgOutputVoltageV, 2)} V</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">有效电流 I_rms</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-marker tabular-nums">{fmt(diodeResult.rmsCurrentA, 2)} A</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">峰值电流 I_m</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">{fmt(diodeResult.peakCurrentA, 2)} A</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">负载功率 P</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums">{fmt(diodeResult.activePowerW, 2)} W</div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">总阻抗 Z</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums">{fmt(freeResult.impedanceOhm, 2)} Ω</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">回路电流 I</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-ink-you tabular-nums">{fmt(freeResult.rmsCurrentA, 2)} A</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">相位差 Δφ</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-marker tabular-nums">{fmt(freeResult.phaseAngleDeg, 1)}°</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">功率因数 cosφ</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums">{fmt(freeResult.powerFactor, 2)}</div>
                  </div>
                  <div className="rounded-sm border border-line-soft bg-paper/80 p-2">
                    <div className="text-xs text-ink-muted">有功功率 P</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-green tabular-nums">{fmt(freeResult.activePowerW, 2)} W</div>
                  </div>
                </div>
              )}
            </Paper>
          </>
        }
        controls={
          <>
            {/* 左卡：电源与虚拟仪表探针 */}
            <Paper stock="paper" rules="none" seed="cir-ext-left" className="space-y-3 p-3.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                  <Power className="size-3.5 text-ink-you" />
                  <span>电源参数与虚拟测量探针</span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant={mainSwitchClosed ? "default" : "outline"}
                  disabled={isReadonly}
                  onClick={onToggleMainSwitch}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <Zap className="size-3" />
                  <span>主开关：{mainSwitchClosed ? "闭合" : "断开"}</span>
                </Button>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span>电源电压 {sourceMode === "ac" ? "U_rms" : "U"}</span>
                  <span className="font-mono font-bold tabular-nums">{fmt(voltageV, 1)} V</span>
                </div>
                <input
                  type="range"
                  min={1.5}
                  max={24}
                  step={0.5}
                  disabled={isReadonly}
                  value={voltageV}
                  aria-label="调节电源电压"
                  onChange={(e) => onChangeVoltage(Number(e.target.value))}
                  className="h-2 w-full cursor-pointer accent-ink-you"
                />
              </div>

              {sourceMode === "ac" && mode !== "rc-transient" ? (
                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span>交流频率 f</span>
                    <span className="font-mono font-bold tabular-nums">{acFrequencyHz} Hz</span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={200}
                    step={1}
                    disabled={isReadonly}
                    value={acFrequencyHz}
                    aria-label="调节交流频率"
                    onChange={(e) => onChangeFrequency(Number(e.target.value))}
                    className="h-2 w-full cursor-pointer accent-ink-you"
                  />
                  {mode === "rlc-series" && rlcResult.resonanceFreqHz !== null ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isReadonly}
                      onClick={() =>
                        onChangeFrequency(
                          Math.max(5, Math.min(200, Math.round(rlcResult.resonanceFreqHz!))),
                        )
                      }
                      className="h-6 px-2 text-xs"
                    >
                      一键调至谐振频率 f₀ ({fmt(rlcResult.resonanceFreqHz, 1)} Hz)
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {/* 虚拟电压表探针 & 非接触式电流表探针 */}
              <div className="space-y-2 border-t border-line-soft pt-2.5">
                <div className="text-xs font-bold text-ink">虚拟仪表探针（节点电压表 / 非接触电流表）</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <div className="text-xs text-ink-muted">红表笔节点 A</div>
                    <select
                      value={safeNodeA}
                      onChange={(e) => setProbeNodeA(e.target.value)}
                      aria-label="选择电压表红表笔节点"
                      className="h-8 w-full rounded-sm border border-line-soft bg-paper px-2 text-xs text-ink"
                    >
                      {probeNodes.map((n) => (
                        <option key={`pa-${n.id}`} value={n.id}>
                          {n.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <div className="text-xs text-ink-muted">黑表笔节点 B</div>
                    <select
                      value={safeNodeB}
                      onChange={(e) => setProbeNodeB(e.target.value)}
                      aria-label="选择电压表黑表笔节点"
                      className="h-8 w-full rounded-sm border border-line-soft bg-paper px-2 text-xs text-ink"
                    >
                      {probeNodes.map((n) => (
                        <option key={`pb-${n.id}`} value={n.id}>
                          {n.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-2.5 py-1.5 text-xs tabular-nums">
                  <span>电压表读数 V_AB</span>
                  <span className="font-mono font-bold text-green" data-testid="virtual-voltmeter-reading">
                    {fmt(probeVoltageV, 2)} V
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-ink-muted">非接触电流表探针位置</span>
                  <select
                    value={ammeterBranchId}
                    onChange={(e) => setAmmeterBranchId(e.target.value)}
                    aria-label="选择非接触电流表测量支路"
                    className="h-7 rounded-sm border border-line-soft bg-paper px-2 text-xs text-ink"
                  >
                    {probeBranches.map((b) => (
                      <option key={`am-${b.id}`} value={b.id}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </Paper>

            {/* 右卡：对应模式的元件参数 / 自由元件库 */}
            <Paper stock="paper" rules="none" seed="cir-ext-right" className="space-y-3 p-3.5">
              {mode === "rlc-series" ? (
                <>
                  <div className="text-xs font-bold text-ink">RLC 串联元件与保险丝参数</div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span>电阻 R</span>
                      <span className="font-mono font-bold tabular-nums">{rlcR} Ω</span>
                    </div>
                    <input type="range" min={1} max={100} step={1} disabled={isReadonly} value={rlcR} aria-label="调节 RLC 电阻" onChange={(e) => setRlcR(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span>电感 L</span>
                      <span className="font-mono font-bold tabular-nums">{rlcL} mH</span>
                    </div>
                    <input type="range" min={5} max={500} step={5} disabled={isReadonly} value={rlcL} aria-label="调节电感 L" onChange={(e) => setRlcL(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span>电容 C</span>
                      <span className="font-mono font-bold tabular-nums">{rlcC} μF</span>
                    </div>
                    <input type="range" min={10} max={1000} step={10} disabled={isReadonly} value={rlcC} aria-label="调节电容 C" onChange={(e) => setRlcC(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                  <div className="space-y-1 border-t border-line-soft pt-2">
                    <div className="flex justify-between text-xs">
                      <span>保险丝额定熔断电流</span>
                      <span className="font-mono font-bold tabular-nums">{fmt(rlcFuseRated, 1)} A</span>
                    </div>
                    <input type="range" min={0.5} max={6} step={0.5} disabled={isReadonly} value={rlcFuseRated} aria-label="调节保险丝额定电流" onChange={(e) => setRlcFuseRated(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                </>
              ) : mode === "rc-transient" ? (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-ink">RC 充放电开关与元件参数</span>
                    <div className="flex gap-1">
                      <Button type="button" size="sm" variant={rcPhase === "charge" ? "secondary" : "outline"} disabled={isReadonly} onClick={() => setRcPhase("charge")} className="h-6 px-2 text-xs">
                        充电
                      </Button>
                      <Button type="button" size="sm" variant={rcPhase === "discharge" ? "secondary" : "outline"} disabled={isReadonly} onClick={() => setRcPhase("discharge")} className="h-6 px-2 text-xs">
                        放电
                      </Button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span>限流电阻 R</span>
                      <span className="font-mono font-bold tabular-nums">{rcR} Ω</span>
                    </div>
                    <input type="range" min={10} max={500} step={10} disabled={isReadonly} value={rcR} aria-label="调节 RC 电阻" onChange={(e) => setRcR(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span>电容器 C</span>
                      <span className="font-mono font-bold tabular-nums">{rcC} μF</span>
                    </div>
                    <input type="range" min={50} max={2000} step={50} disabled={isReadonly} value={rcC} aria-label="调节 RC 电容" onChange={(e) => setRcC(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span>观测时刻 t（进度 {fmt(rcResult.chargeProgressPct, 0)}%）</span>
                      <span className="font-mono font-bold tabular-nums">{rcSampleTimeMs} ms</span>
                    </div>
                    <input type="range" min={0} max={500} step={5} disabled={isReadonly} value={rcSampleTimeMs} aria-label="调节 RC 观测时刻" onChange={(e) => setRcSampleTimeMs(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                </>
              ) : mode === "diode-rectifier" ? (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-ink">二极管极性与整流负载</span>
                    <div className="flex gap-1">
                      <Button type="button" size="sm" variant={diodeDir === "forward" ? "secondary" : "outline"} disabled={isReadonly} onClick={() => setDiodeDir("forward")} className="h-6 px-2 text-xs">
                        正向导通
                      </Button>
                      <Button type="button" size="sm" variant={diodeDir === "reverse" ? "secondary" : "outline"} disabled={isReadonly} onClick={() => setDiodeDir("reverse")} className="h-6 px-2 text-xs">
                        反向截止
                      </Button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span>负载电阻 R_L</span>
                      <span className="font-mono font-bold tabular-nums">{diodeR} Ω</span>
                    </div>
                    <input type="range" min={2} max={100} step={1} disabled={isReadonly} value={diodeR} aria-label="调节整流负载电阻" onChange={(e) => setDiodeR(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span>保险丝额定电流</span>
                      <span className="font-mono font-bold tabular-nums">{fmt(diodeFuseRated, 1)} A</span>
                    </div>
                    <input type="range" min={0.5} max={6} step={0.5} disabled={isReadonly} value={diodeFuseRated} aria-label="调节整流保险丝额定电流" onChange={(e) => setDiodeFuseRated(Number(e.target.value))} className="h-2 w-full cursor-pointer accent-ink-you" />
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-ink">自由元件库（最多 6 个串联元件）</span>
                    <Badge variant="outline" className="font-mono text-xs">{freeComponents.length}/6</Badge>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {COMPONENT_PALETTE.map((p) => (
                      <Button
                        key={p.kind}
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isReadonly || freeComponents.length >= 6}
                        data-testid={`free-add-${p.kind}`}
                        onClick={() => handleAddFreeComponent(p.kind)}
                        className="h-6 gap-1 px-2 text-xs"
                      >
                        <Plus className="size-3" />
                        <span>{p.labelZh}</span>
                      </Button>
                    ))}
                  </div>

                  <ScrollCueContainer
                    direction="vertical"
                    showScrollButtons={false}
                    className="max-h-64 border-t border-line-soft pt-2"
                    viewportClassName="space-y-2"
                  >
                    {freeComponents.map((c) => (
                      <div key={c.id} className="space-y-1 rounded-sm border border-line-soft bg-paper/70 p-2">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-ink">{c.label}</span>
                          <div className="flex items-center gap-1">
                            {c.kind === "switch" ? (
                              <Button
                                type="button"
                                size="sm"
                                variant={c.closed !== false ? "secondary" : "outline"}
                                disabled={isReadonly}
                                onClick={() =>
                                  setFreeComponents((prev) =>
                                    prev.map((item) =>
                                      item.id === c.id ? { ...item, closed: item.closed === false } : item,
                                    ),
                                  )
                                }
                                className="h-6 px-2 text-xs"
                              >
                                {c.closed !== false ? "闭合" : "断开"}
                              </Button>
                            ) : null}
                            {c.kind === "diode" ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={isReadonly}
                                onClick={() =>
                                  setFreeComponents((prev) =>
                                    prev.map((item) =>
                                      item.id === c.id
                                        ? {
                                            ...item,
                                            diodeDirection:
                                              item.diodeDirection === "reverse" ? "forward" : "reverse",
                                          }
                                        : item,
                                    ),
                                  )
                                }
                                className="h-6 px-2 text-xs"
                              >
                                {c.diodeDirection === "reverse" ? "反向截止" : "正向导通"}
                              </Button>
                            ) : null}
                            {!isReadonly && freeComponents.length > 1 ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => handleRemoveFreeComponent(c.id)}
                                aria-label={`移除 ${c.label}`}
                                className="h-6 px-1.5 text-ink-muted"
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            ) : null}
                          </div>
                        </div>

                        {c.kind === "resistor" || c.kind === "bulb" ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="range"
                              min={1}
                              max={50}
                              step={1}
                              disabled={isReadonly}
                              value={c.resistanceOhm}
                              aria-label={`调节 ${c.label} 阻值`}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setFreeComponents((prev) =>
                                  prev.map((item) => (item.id === c.id ? { ...item, resistanceOhm: val } : item)),
                                );
                              }}
                              className="h-2 flex-1 cursor-pointer accent-ink-you"
                            />
                            <span className="w-12 text-right font-mono text-xs tabular-nums">{c.resistanceOhm} Ω</span>
                          </div>
                        ) : null}

                        {c.kind === "rheostat" ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={2}
                              disabled={isReadonly}
                              value={Math.round((c.wiperRatio ?? 0.5) * 100)}
                              aria-label={`调节 ${c.label} 滑片位置`}
                              onChange={(e) => {
                                const ratio = Number(e.target.value) / 100;
                                setFreeComponents((prev) =>
                                  prev.map((item) => (item.id === c.id ? { ...item, wiperRatio: ratio } : item)),
                                );
                              }}
                              className="h-2 flex-1 cursor-pointer accent-ink-you"
                            />
                            <span className="w-20 text-right font-mono text-xs tabular-nums">
                              {fmt(getEffectiveResistance(c), 1)} Ω
                            </span>
                          </div>
                        ) : null}

                        {c.kind === "capacitor" ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="range"
                              min={10}
                              max={1000}
                              step={10}
                              disabled={isReadonly}
                              value={c.capacitanceUf ?? 100}
                              aria-label={`调节 ${c.label} 电容`}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setFreeComponents((prev) =>
                                  prev.map((item) => (item.id === c.id ? { ...item, capacitanceUf: val } : item)),
                                );
                              }}
                              className="h-2 flex-1 cursor-pointer accent-ink-you"
                            />
                            <span className="w-16 text-right font-mono text-xs tabular-nums">{c.capacitanceUf ?? 100} μF</span>
                          </div>
                        ) : null}

                        {c.kind === "inductor" ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="range"
                              min={5}
                              max={500}
                              step={5}
                              disabled={isReadonly}
                              value={c.inductanceMh ?? 60}
                              aria-label={`调节 ${c.label} 电感`}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setFreeComponents((prev) =>
                                  prev.map((item) => (item.id === c.id ? { ...item, inductanceMh: val } : item)),
                                );
                              }}
                              className="h-2 flex-1 cursor-pointer accent-ink-you"
                            />
                            <span className="w-16 text-right font-mono text-xs tabular-nums">{c.inductanceMh ?? 60} mH</span>
                          </div>
                        ) : null}

                        {c.kind === "fuse" ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="range"
                              min={0.5}
                              max={6}
                              step={0.5}
                              disabled={isReadonly}
                              value={c.ratedCurrentA ?? 2.5}
                              aria-label={`调节 ${c.label} 额定电流`}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setFreeComponents((prev) =>
                                  prev.map((item) => (item.id === c.id ? { ...item, ratedCurrentA: val } : item)),
                                );
                              }}
                              className="h-2 flex-1 cursor-pointer accent-ink-you"
                            />
                            <span className="w-14 text-right font-mono text-xs tabular-nums">{fmt(c.ratedCurrentA ?? 2.5, 1)} A</span>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </ScrollCueContainer>
                </>
              )}
            </Paper>
          </>
        }
      />
    </div>
  );
}
