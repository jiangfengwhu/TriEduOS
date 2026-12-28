import { useCallback, useMemo, useState } from "react";
import { AlertTriangle, Lightbulb, Power, RotateCcw, Zap } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import {
  createDefaultCircuitLabState,
  deserializeCircuitLabState,
} from "../../state";
import type {
  CircuitLabToolState,
  CircuitPresetId,
  SubjectToolContextProps,
} from "../../types";
import { CIRCUIT_PRESET_META, solveCircuitState } from "./circuit-engine";

function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "0.00";
  return n.toFixed(digits);
}

export function CircuitLabPlugin({
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<CircuitLabToolState>) {
  const isReadonly = mode === "readonly";
  const [state, setState] = useState<CircuitLabToolState>(() =>
    deserializeCircuitLabState(initialState),
  );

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

  const result = useMemo(() => solveCircuitState(state), [state]);
  const presetMeta = useMemo(
    () => CIRCUIT_PRESET_META.find((p) => p.id === state.presetId) ?? CIRCUIT_PRESET_META[0],
    [state.presetId],
  );

  const bulbReading = useMemo(
    () => result.readings.find((r) => r.kind === "bulb") ?? null,
    [result.readings],
  );

  const handleSelectPreset = (presetId: CircuitPresetId) => {
    if (isReadonly) return;
    const next = createDefaultCircuitLabState(presetId);
    setState(next);
    onStateChange?.(next);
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
      {/* 预设实验切换条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="物理电路预设实验">
          {CIRCUIT_PRESET_META.map((preset) => {
            const active = state.presetId === preset.id;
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
            <span>恢复默认参数</span>
          </Button>
        ) : null}
      </div>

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

      {/* 主体：交互式 SVG 电路原理图 + 参数控制面板 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-7">
          <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
            <svg
              viewBox="0 0 560 300"
              role="img"
              aria-label={`${presetMeta.labelZh}交互式直流电路原理图`}
              data-testid="circuit-svg-diagram"
              className="block h-auto w-full select-none"
            >
              {/* 外圈主回路导线 */}
              <path
                d="M 80 230 L 80 70 L 480 70 L 480 230 L 80 230"
                fill="none"
                stroke={wireStroke}
                strokeWidth="3"
                strokeLinejoin="round"
              />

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

              {/* 左侧直流电源 */}
              <g transform="translate(80, 150)">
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
              </g>

              {/* 底部主开关 S1（支持直接点击切换） */}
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
                  A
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
                  {result.isShortCircuit ? "过载" : `${fmt(result.totalCurrentA)}A`}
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
                  V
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

          {/* 实时仪表与各支路测算表 */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Paper stock="index-card" seed="cir-stat-i" className="p-2.5">
              <div className="text-xs text-ink-muted">干路总电流 I</div>
              <div
                data-testid="circuit-total-current"
                className="mt-0.5 font-mono text-lg font-bold text-ink tabular-nums"
              >
                {result.isShortCircuit ? "短路过载" : `${fmt(result.totalCurrentA)} A`}
              </div>
            </Paper>
            <Paper stock="index-card" seed="cir-stat-r" className="p-2.5">
              <div className="text-xs text-ink-muted">等效总电阻 R总</div>
              <div className="mt-0.5 font-mono text-lg font-bold text-ink tabular-nums">
                {result.equivalentResistanceOhm === null
                  ? "断路 ∞"
                  : `${fmt(result.equivalentResistanceOhm)} Ω`}
              </div>
            </Paper>
            <Paper stock="index-card" seed="cir-stat-v" className="p-2.5">
              <div className="text-xs text-ink-muted">电压表（{result.voltmeterTargetLabel}）</div>
              <div className="mt-0.5 font-mono text-lg font-bold text-ink tabular-nums">
                {fmt(result.voltmeterV)} V
              </div>
            </Paper>
          </div>
        </div>

        {/* 右侧：开关与电源/阻值交互调节区 */}
        <div className="space-y-3 lg:col-span-5">
          <Paper stock="index-card" seed="cir-controls" className="space-y-3 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                <Power className="size-3.5 text-ink-you" />
                <span>电路开关与电源参数</span>
              </span>
              <Badge variant={state.mainSwitchClosed ? "secondary" : "outline"} className="text-xs">
                {result.isShortCircuit
                  ? "短路告警"
                  : state.mainSwitchClosed
                    ? "通电运行中"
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

            {/* 电源电压调节 */}
            <div className="space-y-1 border-t border-line-soft pt-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-ink">电源电压 U</span>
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

            {/* 各元件阻值调节 */}
            <div className="space-y-2.5 border-t border-line-soft pt-2.5">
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
                            功率 {fmt(reading.powerW)} W · 亮度 {reading.brightnessPct}%
                          </span>
                        ) : (
                          <span>功率 {fmt(reading.powerW)} W</span>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </Paper>
        </div>
      </div>
    </div>
  );
}

export default CircuitLabPlugin;
