import { useCallback, useMemo, useState } from "react";
import { Dices, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import { createDefaultBiologyLabState, deserializeBiologyLabState } from "../../state";
import type {
  BiologyExperimentTab,
  BiologyLabState,
  DnaBase,
  DnaMutationKind,
  EnzymeInhibitorType,
  GeneticsCrossMode,
  MicroscopeObjectiveMag,
  MicroscopeSpecimenId,
  SolutionTonicity,
  SubjectToolContextProps,
} from "../../types";
import {
  analyzeDnaCentralDogma,
  buildPunnettSquare,
  computeMicroscopeOptics,
  formatMutationEffectZh,
  GENETICS_PRESET_PARENTS,
  ORGANELLE_CATALOG,
  simulateGeneticCrossTrials,
  solveEnzymeKinetics,
  solvePhotosynthesisRespiration,
  type RatioItem,
} from "./biology-engine";

const DNA_PRESETS = [
  { label: "标准肽链 (含起始/终止)", seq: "TACGGACTACCGATT" },
  { label: "血红蛋白片段 (镰刀型突变演示)", seq: "TACGTGCACCTGACTCCTGAGGAGATT" },
  { label: "胰岛素短链示例", seq: "TACTTCGTGAACCAACACCTGATC" },
] as const;

export function BiologyLabPlugin({
  theme,
  mode,
  initialState,
  onStateChange,
}: SubjectToolContextProps<BiologyLabState>) {
  const isReadonly = mode === "readonly";
  const isDark = theme === "dark";
  const [state, setState] = useState<BiologyLabState>(() =>
    deserializeBiologyLabState(initialState),
  );
  const [simResult, setSimResult] = useState<{ trials: number; ratios: RatioItem[] } | null>(null);

  const updateState = useCallback(
    (updater: (prev: BiologyLabState) => BiologyLabState) => {
      setState((prev) => {
        const next = updater(prev);
        onStateChange?.(next);
        return next;
      });
    },
    [onStateChange],
  );

  const handleResetDefaults = () => {
    if (isReadonly) return;
    const def = createDefaultBiologyLabState();
    const next = { ...def, activeTab: state.activeTab };
    setState(next);
    onStateChange?.(next);
    setSimResult(null);
  };

  /* ---------------- Tab 1：显微镜计算 ---------------- */
  const optics = useMemo(
    () =>
      computeMicroscopeOptics({
        specimenId: state.microscope.specimenId,
        objectiveMag: state.microscope.objectiveMag,
        coarseFocus: state.microscope.coarseFocus,
        fineFocus: state.microscope.fineFocus,
        solutionTonicity: state.microscope.solutionTonicity,
      }),
    [state.microscope],
  );

  const visibleOrganelles = useMemo(
    () => ORGANELLE_CATALOG.filter((o) => o.presentIn.includes(state.microscope.specimenId)),
    [state.microscope.specimenId],
  );

  const activeOrganelle = useMemo(
    () =>
      visibleOrganelles.find((o) => o.id === state.microscope.selectedOrganelleId) ??
      visibleOrganelles[0] ??
      null,
    [visibleOrganelles, state.microscope.selectedOrganelleId],
  );

  // 显微镜视野两侧细胞器中文标注与引导线（按当前标本与缩放倍率动态对齐，确保零重叠）
  const organelleCallouts = useMemo(() => {
    const s = optics.viewportScale;
    const proto = state.microscope.specimenId === "onion-plasmolysis" ? optics.protoplastScale : 1;
    const clampToFov = (dx: number, dy: number) => {
      const dist = Math.hypot(dx, dy);
      const maxR = 134;
      if (dist <= maxR) return { x: 300 + dx, y: 160 + dy };
      const k = maxR / dist;
      return { x: 300 + dx * k, y: 160 + dy * k };
    };

    if (state.microscope.specimenId === "bacteria") {
      return [
        {
          id: "cell-wall",
          organelleId: "cell-wall",
          label: "细胞壁",
          side: "left" as const,
          labelY: 112,
          ...clampToFov(-86 * s, -22 * s),
          color: "var(--ll-marker, #d96b38)",
        },
        {
          id: "nucleoid",
          organelleId: null,
          label: "拟核 DNA",
          side: "left" as const,
          labelY: 180,
          ...clampToFov(-12 * s, 0),
          color: "var(--ll-ink-you, #2c5b8c)",
        },
        {
          id: "ribosome",
          organelleId: "ribosome",
          label: "核糖体",
          side: "right" as const,
          labelY: 112,
          ...clampToFov(38 * s, -16 * s),
          color: "var(--ll-ink, #23211e)",
        },
        {
          id: "flagellum",
          organelleId: null,
          label: "鞭毛",
          side: "right" as const,
          labelY: 180,
          ...clampToFov(112 * s, 2 * s),
          color: "var(--ll-ink-muted, #6b5f52)",
        },
      ];
    }

    if (state.microscope.specimenId === "animal") {
      return [
        {
          id: "membrane",
          organelleId: null,
          label: "细胞膜",
          side: "left" as const,
          labelY: 96,
          ...clampToFov(-100 * s, -28 * s),
          color: "var(--ll-ink-you, #2c5b8c)",
        },
        {
          id: "nucleus",
          organelleId: "nucleus",
          label: "细胞核",
          side: "left" as const,
          labelY: 156,
          ...clampToFov(-18 * s, -16 * s),
          color: "var(--ll-marker, #d96b38)",
        },
        {
          id: "mitochondria",
          organelleId: "mitochondria",
          label: "线粒体",
          side: "left" as const,
          labelY: 216,
          ...clampToFov(-42 * s, 38 * s),
          color: "var(--ll-red, #c94a3c)",
        },
        {
          id: "er",
          organelleId: "er",
          label: "内质网",
          side: "right" as const,
          labelY: 116,
          ...clampToFov(6 * s, -34 * s),
          color: "var(--ll-ink-muted, #6b5f52)",
        },
        {
          id: "golgi",
          organelleId: "golgi",
          label: "高尔基体",
          side: "right" as const,
          labelY: 204,
          ...clampToFov(62 * s, 48 * s),
          color: "var(--ll-ink-you, #2c5b8c)",
        },
      ];
    }

    const items = [
      {
        id: "cell-wall",
        organelleId: "cell-wall",
        label: "细胞壁",
        side: "left" as const,
        labelY: 78,
        ...clampToFov(-108 * s, -64 * s),
        color: "var(--ll-green, #2f7d4d)",
      },
      {
        id: "membrane",
        organelleId: null,
        label: "细胞膜",
        side: "left" as const,
        labelY: 124,
        ...clampToFov(-96 * proto * s, -34 * proto * s),
        color: "var(--ll-ink-you, #2c5b8c)",
      },
      {
        id: "nucleus",
        organelleId: "nucleus",
        label: "细胞核",
        side: "left" as const,
        labelY: 170,
        ...clampToFov(-52 * proto * s, -16 * proto * s),
        color: "var(--ll-marker, #d96b38)",
      },
      {
        id: "mitochondria",
        organelleId: "mitochondria",
        label: "线粒体",
        side: "left" as const,
        labelY: 216,
        ...clampToFov(-42 * proto * s, 38 * proto * s),
        color: "var(--ll-red, #c94a3c)",
      },
      ...(state.microscope.specimenId === "plant"
        ? [
            {
              id: "chloroplast",
              organelleId: "chloroplast",
              label: "叶绿体",
              side: "right" as const,
              labelY: 78,
              ...clampToFov(64 * proto * s, -44 * proto * s),
              color: "var(--ll-green, #2f7d4d)",
            },
          ]
        : []),
      {
        id: "er",
        organelleId: "er",
        label: "内质网",
        side: "right" as const,
        labelY: 124,
        ...clampToFov(6 * proto * s, -34 * proto * s),
        color: "var(--ll-ink-muted, #6b5f52)",
      },
      {
        id: "vacuole",
        organelleId: "vacuole",
        label: "液泡",
        side: "right" as const,
        labelY: 170,
        ...clampToFov(44 * proto * s, 6 * proto * s),
        color:
          state.microscope.specimenId === "onion-plasmolysis"
            ? "var(--ll-ink-you, #2c5b8c)"
            : "var(--ll-green, #2f7d4d)",
      },
      {
        id: "golgi",
        organelleId: "golgi",
        label: "高尔基体",
        side: "right" as const,
        labelY: 216,
        ...clampToFov(62 * proto * s, 48 * proto * s),
        color: "var(--ll-ink-you, #2c5b8c)",
      },
    ];
    return items;
  }, [state.microscope.specimenId, optics.viewportScale, optics.protoplastScale]);

  const microscopeBarrelFill = isDark
    ? "var(--ll-desk-deep, #111413)"
    : "var(--ll-ink, #23211e)";
  const microscopeOverlayTextFill = isDark
    ? "var(--ll-ink, #f3ede2)"
    : "var(--ll-paper, #f7f4ec)";
  const microscopeLeaderStroke = isDark
    ? "var(--ll-ink-muted, #c8bfb0)"
    : "var(--ll-line, #c7bfb0)";

  /* ---------------- Tab 2：孟德尔遗传 ---------------- */
  const punnett = useMemo(
    () =>
      buildPunnettSquare(
        state.genetics.mode,
        state.genetics.parent1Genotype,
        state.genetics.parent2Genotype,
      ),
    [state.genetics],
  );

  const handleGeneticsModeChange = (nextMode: GeneticsCrossMode) => {
    const defaultPair =
      nextMode === "abo"
        ? ["IAi", "IBi"]
        : nextMode === "dihybrid"
          ? ["YyRr", "YyRr"]
          : ["Aa", "Aa"];
    setSimResult(null);
    updateState((prev) => ({
      ...prev,
      genetics: {
        mode: nextMode,
        parent1Genotype: defaultPair[0],
        parent2Genotype: defaultPair[1],
      },
    }));
  };

  /* ---------------- Tab 3：DNA 中心法则与点突变 ---------------- */
  const dnaResult = useMemo(
    () => analyzeDnaCentralDogma(state.dna),
    [state.dna],
  );

  /* ---------------- Tab 4：酶促与光合/呼吸 ---------------- */
  const enzymeResult = useMemo(
    () =>
      solveEnzymeKinetics({
        temperatureC: state.enzymePhoto.temperatureC,
        pH: state.enzymePhoto.pH,
        substrateConc: state.enzymePhoto.substrateConc,
        inhibitor: state.enzymePhoto.inhibitor,
      }),
    [
      state.enzymePhoto.temperatureC,
      state.enzymePhoto.pH,
      state.enzymePhoto.substrateConc,
      state.enzymePhoto.inhibitor,
    ],
  );

  const photoResult = useMemo(
    () =>
      solvePhotosynthesisRespiration({
        lightIntensity: state.enzymePhoto.lightIntensity,
        co2ConcPpm: state.enzymePhoto.co2ConcPpm,
        photoTempC: state.enzymePhoto.photoTempC,
      }),
    [
      state.enzymePhoto.lightIntensity,
      state.enzymePhoto.co2ConcPpm,
      state.enzymePhoto.photoTempC,
    ],
  );

  return (
    <div className="space-y-4" data-testid="biology-lab-plugin">
      {/* 顶部 4 个实验 Tab 切换条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="生物全系互动实验"
        >
          {(
            [
              { id: "microscope", label: "虚拟显微镜与细胞结构" },
              { id: "genetics", label: "孟德尔遗传与庞氏方格" },
              { id: "dna", label: "DNA 复制转录翻译" },
              { id: "enzyme-photo", label: "酶促动力学与光合呼吸" },
            ] as const
          ).map((tab) => {
            const active = state.activeTab === tab.id;
            return (
              <Button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                size="sm"
                variant={active ? "secondary" : "outline"}
                data-testid={`bio-tab-${tab.id}`}
                onClick={() =>
                  updateState((prev) => ({ ...prev, activeTab: tab.id as BiologyExperimentTab }))
                }
                className={`h-7 px-2.5 text-xs ${active ? "border-ink-you font-bold" : ""}`}
              >
                {tab.label}
              </Button>
            );
          })}
        </div>

        {!isReadonly ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleResetDefaults}
            className="h-7 gap-1 px-2 text-xs text-ink-muted"
          >
            <RotateCcw className="size-3.5" />
            <span>恢复默认</span>
          </Button>
        ) : null}
      </div>

      {/* ================= Tab 1：虚拟光学显微镜与动植物细胞结构 ================= */}
      {state.activeTab === "microscope" ? (
        <SubjectToolWorkspaceLayout
          testId="bio-microscope-view"
          controlsTestId="bio-microscope-controls"
          stage={
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox="0 0 600 320"
                role="img"
                aria-label="虚拟光学显微镜视野画布"
                data-testid="bio-microscope-svg"
                data-microscope-theme={isDark ? "dark" : "light"}
                className="h-auto w-full select-none"
              >
                <defs>
                  <clipPath id="bio-fov-clip">
                    <circle cx={300} cy={160} r={142} />
                  </clipPath>
                  <filter id="bio-focus-blur">
                    <feGaussianBlur stdDeviation={optics.blurPx} />
                  </filter>
                </defs>

                {/* 显微镜镜筒暗场背景（亮/暗主题统一使用深色护眼语义底色，避免暗色模式反转为刺眼米白） */}
                <rect
                  x={0}
                  y={0}
                  width={600}
                  height={320}
                  rx={4}
                  fill={microscopeBarrelFill}
                  opacity={0.96}
                />

                {/* 圆形光圈视野 */}
                <circle
                  cx={300}
                  cy={160}
                  r={142}
                  fill="var(--ll-paper, #f7f4ec)"
                  opacity={state.microscope.apertureBrightness / 100}
                  stroke={isDark ? "var(--ll-pencil-mark, #70685e)" : "var(--ll-line, #c7bfb0)"}
                  strokeWidth={3}
                />

                {/* 标本细胞（支持清晰度模糊与缩放倍率） */}
                <g clipPath="url(#bio-fov-clip)" filter={optics.blurPx > 0.05 ? "url(#bio-focus-blur)" : undefined}>
                  <g
                    transform={`translate(300, 160) scale(${optics.viewportScale})`}
                  >
                    {/* 植物/洋葱表皮细胞壁 */}
                    {state.microscope.specimenId === "plant" ||
                    state.microscope.specimenId === "onion-plasmolysis" ? (
                      <rect
                        x={-110}
                        y={-82}
                        width={220}
                        height={164}
                        rx={14}
                        fill="var(--ll-paper-shade, #eae3d2)"
                        stroke="var(--ll-green, #2f7d4d)"
                        strokeWidth={7}
                        onClick={() =>
                          updateState((p) => ({
                            ...p,
                            microscope: { ...p.microscope, selectedOrganelleId: "cell-wall" },
                          }))
                        }
                        className="cursor-pointer"
                      />
                    ) : null}

                    {/* 原核细菌 */}
                    {state.microscope.specimenId === "bacteria" ? (
                      <g>
                        <rect
                          x={-92}
                          y={-42}
                          width={184}
                          height={84}
                          rx={42}
                          fill="var(--ll-paper-shade, #eae3d2)"
                          stroke="var(--ll-marker, #d96b38)"
                          strokeWidth={5}
                          onClick={() =>
                            updateState((p) => ({
                              ...p,
                              microscope: { ...p.microscope, selectedOrganelleId: "cell-wall" },
                            }))
                          }
                          className="cursor-pointer"
                        />
                        <path
                          d="M -35 0 Q -10 -22 10 0 T 48 0"
                          fill="none"
                          stroke="var(--ll-ink-you, #2c5b8c)"
                          strokeWidth={3}
                        />
                        <path
                          d="M 92 0 Q 120 -18 145 5"
                          fill="none"
                          stroke="var(--ll-ink-muted, #6b5f52)"
                          strokeWidth={2}
                        />
                        {[-45, -20, 15, 38, 60].map((rx, i) => (
                          <circle
                            key={`br-${i}`}
                            cx={rx}
                            cy={i % 2 === 0 ? -16 : 18}
                            r={3.5}
                            fill="var(--ll-ink, #23211e)"
                            onClick={() =>
                              updateState((p) => ({
                                ...p,
                                microscope: { ...p.microscope, selectedOrganelleId: "ribosome" },
                              }))
                            }
                            className="cursor-pointer"
                          />
                        ))}
                      </g>
                    ) : (
                      /* 动物 / 植物 / 洋葱质壁分离原生质体 */
                      <g
                        transform={`scale(${
                          state.microscope.specimenId === "onion-plasmolysis"
                            ? optics.protoplastScale
                            : 1
                        })`}
                      >
                        {state.microscope.specimenId === "animal" ? (
                          <ellipse
                            cx={0}
                            cy={0}
                            rx={106}
                            ry={80}
                            fill="var(--ll-paper-shade, #eae3d2)"
                            stroke="var(--ll-ink-you, #2c5b8c)"
                            strokeWidth={3}
                          />
                        ) : (
                          <rect
                            x={-98}
                            y={-72}
                            width={196}
                            height={144}
                            rx={16}
                            fill="var(--ll-paper, #f7f4ec)"
                            stroke="var(--ll-ink-you, #2c5b8c)"
                            strokeWidth={2.5}
                            strokeDasharray="4 2"
                          />
                        )}

                        {/* 大液泡（植物/洋葱） */}
                        {state.microscope.specimenId !== "animal" ? (
                          <ellipse
                            cx={18}
                            cy={6}
                            rx={52}
                            ry={38}
                            fill={
                              state.microscope.specimenId === "onion-plasmolysis"
                                ? "var(--ll-ink-you, #2c5b8c)"
                                : "var(--ll-green, #2f7d4d)"
                            }
                            opacity={state.microscope.solutionTonicity === "hypertonic" ? 0.52 : 0.25}
                            stroke={
                              state.microscope.selectedOrganelleId === "vacuole"
                                ? "var(--ll-red, #c94a3c)"
                                : "var(--ll-ink-you, #2c5b8c)"
                            }
                            strokeWidth={state.microscope.selectedOrganelleId === "vacuole" ? 3 : 1.5}
                            onClick={() =>
                              updateState((p) => ({
                                ...p,
                                microscope: { ...p.microscope, selectedOrganelleId: "vacuole" },
                              }))
                            }
                            className="cursor-pointer"
                          />
                        ) : null}

                        {/* 细胞核 */}
                        <circle
                          cx={state.microscope.specimenId === "animal" ? 0 : -52}
                          cy={-16}
                          r={24}
                          fill="var(--ll-marker, #d96b38)"
                          opacity={0.78}
                          stroke={
                            state.microscope.selectedOrganelleId === "nucleus"
                              ? "var(--ll-red, #c94a3c)"
                              : "var(--ll-ink, #23211e)"
                          }
                          strokeWidth={state.microscope.selectedOrganelleId === "nucleus" ? 3 : 1.5}
                          onClick={() =>
                            updateState((p) => ({
                              ...p,
                              microscope: { ...p.microscope, selectedOrganelleId: "nucleus" },
                            }))
                          }
                          className="cursor-pointer"
                        />

                        {/* 线粒体 */}
                        <ellipse
                          cx={-42}
                          cy={38}
                          rx={18}
                          ry={9}
                          fill="var(--ll-red, #c94a3c)"
                          opacity={0.72}
                          stroke={
                            state.microscope.selectedOrganelleId === "mitochondria"
                              ? "var(--ll-ink, #23211e)"
                              : "none"
                          }
                          strokeWidth={2.5}
                          onClick={() =>
                            updateState((p) => ({
                              ...p,
                              microscope: { ...p.microscope, selectedOrganelleId: "mitochondria" },
                            }))
                          }
                          className="cursor-pointer"
                        />

                        {/* 叶绿体（仅植物） */}
                        {state.microscope.specimenId === "plant" ? (
                          <g
                            onClick={() =>
                              updateState((p) => ({
                                ...p,
                                microscope: { ...p.microscope, selectedOrganelleId: "chloroplast" },
                              }))
                            }
                            className="cursor-pointer"
                          >
                            <ellipse cx={64} cy={-44} rx={17} ry={9} fill="var(--ll-green, #2f7d4d)" />
                            <ellipse cx={-66} cy={-50} rx={15} ry={8} fill="var(--ll-green, #2f7d4d)" />
                          </g>
                        ) : null}

                        {/* 高尔基体 */}
                        <path
                          d="M 48 48 Q 62 42 74 48 M 50 54 Q 62 49 72 54"
                          fill="none"
                          stroke="var(--ll-ink-you, #2c5b8c)"
                          strokeWidth={3}
                          onClick={() =>
                            updateState((p) => ({
                              ...p,
                              microscope: { ...p.microscope, selectedOrganelleId: "golgi" },
                            }))
                          }
                          className="cursor-pointer"
                        />

                        {/* 内质网 */}
                        <path
                          d="M -25 -35 Q -8 -45 8 -34 M -24 -27 Q -8 -36 10 -26"
                          fill="none"
                          stroke="var(--ll-ink-muted, #6b5f52)"
                          strokeWidth={2.4}
                          onClick={() =>
                            updateState((p) => ({
                              ...p,
                              microscope: { ...p.microscope, selectedOrganelleId: "er" },
                            }))
                          }
                          className="cursor-pointer"
                        />
                      </g>
                    )}
                  </g>
                </g>

                {/* 细胞器中文标注与引导线（布局于左右暗场边距，不遮挡视野且无重叠） */}
                <g data-testid="bio-microscope-labels">
                  {organelleCallouts.map((item) => {
                    const isLeft = item.side === "left";
                    const isSelected =
                      item.organelleId !== null &&
                      state.microscope.selectedOrganelleId === item.organelleId;
                    const dotX = isLeft ? 16 : 584;
                    const textX = isLeft ? 24 : 576;
                    const anchorX = isLeft ? 78 : 522;
                    const lineY = item.labelY - 3;
                    return (
                      <g
                        key={`callout-${item.id}`}
                        className={item.organelleId ? "cursor-pointer" : ""}
                        onClick={() => {
                          if (!item.organelleId) return;
                          updateState((p) => ({
                            ...p,
                            microscope: {
                              ...p.microscope,
                              selectedOrganelleId: item.organelleId,
                            },
                          }));
                        }}
                      >
                        <line
                          x1={anchorX}
                          y1={lineY}
                          x2={item.x}
                          y2={item.y}
                          stroke={isSelected ? item.color : microscopeLeaderStroke}
                          strokeWidth={isSelected ? 1.6 : 1}
                          strokeDasharray="3 2"
                          opacity={isSelected ? 0.95 : 0.72}
                        />
                        <circle cx={item.x} cy={item.y} r={2.4} fill={item.color} />
                        <circle cx={dotX} cy={lineY} r={3.5} fill={item.color} />
                        <text
                          x={textX}
                          y={item.labelY}
                          textAnchor={isLeft ? "start" : "end"}
                          fontSize="11"
                          fontWeight={isSelected ? "700" : "500"}
                          fill={microscopeOverlayTextFill}
                        >
                          {item.label}
                        </text>
                      </g>
                    );
                  })}
                </g>

                {/* 视野读数角标 */}
                <text x={18} y={24} fontSize="11" fill={microscopeOverlayTextFill}>
                  总放大倍数：{optics.totalMagnification}×（目镜 10× × 物镜 {state.microscope.objectiveMag}×）
                </text>
                <text x={18} y={306} fontSize="11" fill={microscopeOverlayTextFill}>
                  成像清晰度：{optics.sharpnessScore}%
                </text>
              </svg>
            </div>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="font-semibold text-ink">标本与光学调节</div>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "animal", label: "动物细胞" },
                      { id: "plant", label: "植物细胞" },
                      { id: "bacteria", label: "原核细菌" },
                      { id: "onion-plasmolysis", label: "洋葱表皮质壁分离" },
                    ] as const
                  ).map((sp) => (
                    <Button
                      key={sp.id}
                      type="button"
                      size="sm"
                      variant={state.microscope.specimenId === sp.id ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          microscope: { ...p.microscope, specimenId: sp.id as MicroscopeSpecimenId },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      {sp.label}
                    </Button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-ink-muted">物镜倍率：</span>
                  {([4, 10, 40, 100] as const).map((mag) => (
                    <Button
                      key={mag}
                      type="button"
                      size="sm"
                      variant={state.microscope.objectiveMag === mag ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          microscope: { ...p.microscope, objectiveMag: mag as MicroscopeObjectiveMag },
                        }))
                      }
                      className="h-7 px-2 font-mono text-xs"
                    >
                      {mag}x
                    </Button>
                  ))}
                </div>

                {state.microscope.specimenId === "onion-plasmolysis" ? (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-ink-muted">外界溶液：</span>
                      {(
                        [
                          { id: "hypertonic", label: "高渗 (蔗糖)" },
                          { id: "isotonic", label: "等渗" },
                          { id: "hypotonic", label: "低渗 (清水)" },
                        ] as const
                      ).map((ton) => (
                        <Button
                          key={ton.id}
                          type="button"
                          size="sm"
                          variant={state.microscope.solutionTonicity === ton.id ? "secondary" : "outline"}
                          disabled={isReadonly}
                          onClick={() =>
                            updateState((p) => ({
                              ...p,
                              microscope: { ...p.microscope, solutionTonicity: ton.id as SolutionTonicity },
                            }))
                          }
                          className="h-7 px-2 text-xs"
                        >
                          {ton.label}
                        </Button>
                      ))}
                    </div>
                    <p className="text-ink-muted">{optics.tonicityNote}</p>
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <label className="space-y-1">
                    <div className="flex justify-between">
                      <span>粗准焦螺旋</span>
                      <span className="font-mono">{state.microscope.coarseFocus}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      disabled={isReadonly}
                      value={state.microscope.coarseFocus}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          microscope: { ...p.microscope, coarseFocus: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                  <label className="space-y-1">
                    <div className="flex justify-between">
                      <span>细准焦螺旋</span>
                      <span className="font-mono">{state.microscope.fineFocus}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      disabled={isReadonly}
                      value={state.microscope.fineFocus}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          microscope: { ...p.microscope, fineFocus: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                  <label className="space-y-1">
                    <div className="flex justify-between">
                      <span>光圈亮度</span>
                      <span className="font-mono">{state.microscope.apertureBrightness}%</span>
                    </div>
                    <input
                      type="range"
                      min={20}
                      max={100}
                      disabled={isReadonly}
                      value={state.microscope.apertureBrightness}
                      onChange={(e) =>
                        updateState((p) => ({
                          ...p,
                          microscope: { ...p.microscope, apertureBrightness: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-ink-you"
                    />
                  </label>
                </div>
              </Paper>

              <Paper stock="paper" className="space-y-2.5 p-3.5 text-xs">
                <div className="font-semibold text-ink">细胞器结构与功能详解（点击切换）</div>
                <div className="flex flex-wrap gap-1.5">
                  {visibleOrganelles.map((org) => (
                    <Button
                      key={org.id}
                      type="button"
                      size="sm"
                      variant={activeOrganelle?.id === org.id ? "secondary" : "outline"}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          microscope: { ...p.microscope, selectedOrganelleId: org.id },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      {org.name}
                    </Button>
                  ))}
                </div>
                {activeOrganelle ? (
                  <div className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/25 p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-ink">{activeOrganelle.name}</span>
                      <Badge variant="outline" className="text-xs">
                        {activeOrganelle.englishName}
                      </Badge>
                    </div>
                    <p className="text-ink-muted">
                      <strong className="text-ink">结构特征：</strong>
                      {activeOrganelle.structure}
                    </p>
                    <p className="text-ink-muted">
                      <strong className="text-ink">核心功能：</strong>
                      {activeOrganelle.functionSummary}
                    </p>
                  </div>
                ) : null}
              </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= Tab 2：孟德尔遗传定律与庞氏方格 ================= */}
      {state.activeTab === "genetics" ? (
        <SubjectToolWorkspaceLayout
          testId="bio-genetics-view"
          controlsTestId="bio-genetics-controls"
          stage={
            <Paper stock="paper" className="space-y-3 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink">
                  庞氏方格（P：{state.genetics.parent1Genotype} × {state.genetics.parent2Genotype}）
                </span>
                <Badge variant="outline" className="text-xs">
                  配子组合 {punnett.gametes1.length} × {punnett.gametes2.length} = {punnett.cells.length} 格
                </Badge>
              </div>
              <ScrollCueContainer direction="horizontal">
                <table className="w-full border-collapse text-center text-xs" data-testid="bio-punnett-table">
                  <thead>
                    <tr>
                      <th className="border border-line-soft bg-paper-shade/40 p-1.5 font-mono">
                        ♀ \ ♂
                      </th>
                      {punnett.gametes2.map((g2, i) => (
                        <th key={`g2-${i}`} className="border border-line-soft bg-paper-shade/40 p-1.5 font-mono font-bold text-ink-you">
                          {g2}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {punnett.gametes1.map((g1, r) => (
                      <tr key={`g1-${r}`}>
                        <th className="border border-line-soft bg-paper-shade/40 p-1.5 font-mono font-bold text-marker">
                          {g1}
                        </th>
                        {punnett.gametes2.map((_, c) => {
                          const cell = punnett.cells[r * punnett.gametes2.length + c];
                          return (
                            <td key={`cell-${r}-${c}`} className="border border-line-soft bg-paper p-1.5">
                              <div className="font-mono font-bold text-ink">{cell.genotype}</div>
                              <div className="text-xs text-ink-muted">{cell.phenotype}</div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollCueContainer>
            </Paper>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="font-semibold text-ink">遗传规律模式与亲本基因型选择</div>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "monohybrid", label: "单基因分离定律 (豌豆)" },
                      { id: "abo", label: "ABO 复等位血型" },
                      { id: "dihybrid", label: "双基因自由组合 (4×4)" },
                    ] as const
                  ).map((m) => (
                    <Button
                      key={m.id}
                      type="button"
                      size="sm"
                      variant={state.genetics.mode === m.id ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() => handleGeneticsModeChange(m.id)}
                      className="h-7 px-2 text-xs"
                    >
                      {m.label}
                    </Button>
                  ))}
                </div>

                <div className="space-y-2">
                  <div>
                    <div className="mb-1 text-ink-muted">母本 (♀) 基因型：</div>
                    <div className="flex flex-wrap gap-1">
                      {GENETICS_PRESET_PARENTS[state.genetics.mode].map((g) => (
                        <Button
                          key={`p1-${g}`}
                          type="button"
                          size="sm"
                          variant={state.genetics.parent1Genotype === g ? "secondary" : "outline"}
                          disabled={isReadonly}
                          onClick={() => {
                            setSimResult(null);
                            updateState((p) => ({
                              ...p,
                              genetics: { ...p.genetics, parent1Genotype: g },
                            }));
                          }}
                          className="h-7 px-2 font-mono text-xs"
                        >
                          {g}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="mb-1 text-ink-muted">父本 (♂) 基因型：</div>
                    <div className="flex flex-wrap gap-1">
                      {GENETICS_PRESET_PARENTS[state.genetics.mode].map((g) => (
                        <Button
                          key={`p2-${g}`}
                          type="button"
                          size="sm"
                          variant={state.genetics.parent2Genotype === g ? "secondary" : "outline"}
                          disabled={isReadonly}
                          onClick={() => {
                            setSimResult(null);
                            updateState((p) => ({
                              ...p,
                              genetics: { ...p.genetics, parent2Genotype: g },
                            }));
                          }}
                          className="h-7 px-2 font-mono text-xs"
                        >
                          {g}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isReadonly}
                    onClick={() =>
                      setSimResult({
                        trials: 100,
                        ratios: simulateGeneticCrossTrials(punnett, 100),
                      })
                    }
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <Dices className="size-3.5" /> 模拟杂交 100 次
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isReadonly}
                    onClick={() =>
                      setSimResult({
                        trials: 1000,
                        ratios: simulateGeneticCrossTrials(punnett, 1000),
                      })
                    }
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <Dices className="size-3.5" /> 模拟杂交 1000 次
                  </Button>
                </div>
              </Paper>

              <Paper stock="paper" className="space-y-2.5 p-3.5 text-xs">
                <div className="font-semibold text-ink">表现型理论比例 vs 随机抽样对比</div>
                <div className="space-y-2">
                  {punnett.phenotypeRatios.map((item) => {
                    const simItem = simResult?.ratios.find((r) => r.label === item.label);
                    return (
                      <div key={item.label} className="space-y-1">
                        <div className="flex justify-between">
                          <span className="font-medium text-ink">{item.label}</span>
                          <span className="font-mono text-ink-muted">
                            理论 {item.count}/{punnett.cells.length} ({item.ratioPercent}%)
                            {simItem ? ` · 模拟 ${simItem.ratioPercent}%` : ""}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-sm bg-paper-shade/50">
                          <div
                            className="h-full bg-ink-you"
                            style={{ width: `${item.ratioPercent}%` }}
                          />
                        </div>
                        {simItem ? (
                          <div className="h-1.5 w-full overflow-hidden rounded-sm bg-paper-shade/40">
                            <div
                              className="h-full bg-marker"
                              style={{ width: `${simItem.ratioPercent}%` }}
                            />
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                <div className="pt-1 text-xs text-ink-muted">
                  基因型比：
                  {punnett.genotypeRatios.map((g) => `${g.label}(${g.count})`).join(" : ")}
                </div>
              </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= Tab 3：DNA 复制、转录与 64 密码子翻译 ================= */}
      {state.activeTab === "dna" ? (
        <SubjectToolWorkspaceLayout
          testId="bio-dna-view"
          controlsTestId="bio-dna-controls"
          stage={
            <Paper stock="paper" className="space-y-3 p-3.5" data-testid="bio-dna-stage">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-ink">
                  中心法则碱基配对、氢键数与核糖体翻译多肽链
                </span>
                <Badge variant="outline" className="text-xs" data-testid="bio-dna-mutation-badge">
                  突变判定：{formatMutationEffectZh(dnaResult.mutationEffect)}
                </Badge>
              </div>

              <ScrollCueContainer direction="horizontal" viewportClassName="pb-1">
                <div className="inline-flex gap-1 font-mono text-xs">
                  {dnaResult.basePairs.map((bp) => {
                    const isMutSite =
                      state.dna.mutationKind !== "none" && bp.index === state.dna.mutationIndex;
                    return (
                      <div
                        key={`bp-${bp.index}`}
                        className={`flex w-7 flex-col items-center rounded-sm border p-1 ${
                          isMutSite
                            ? "border-red bg-red/10"
                            : "border-line-soft bg-paper-shade/20"
                        }`}
                      >
                        <span className="text-xs text-ink-muted">{bp.index + 1}</span>
                        <span className="font-bold text-ink">{bp.templateBase}</span>
                        <span className="text-xs text-ink-muted">
                          {bp.hydrogenBonds === 3 ? "≡" : "="}
                        </span>
                        <span className="font-bold text-ink-you">{bp.complementBase}</span>
                        <span className="mt-1 rounded-sm bg-paper-shade/60 px-1 font-bold text-green">
                          {bp.mrnaBase}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </ScrollCueContainer>

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="font-semibold text-ink">翻译多肽链：</span>
                {dnaResult.mutatedCodons.map((c) => (
                  <span
                    key={`cod-${c.codonIndex}`}
                    className={`rounded-sm border px-2 py-0.5 font-mono ${
                      c.aminoAcid.isStart
                        ? "border-green bg-green/15 font-bold text-green"
                        : c.aminoAcid.isStop
                          ? "border-red bg-red/15 font-bold text-red"
                          : "border-line-soft bg-paper-shade/30 text-ink"
                    }`}
                  >
                    {c.codon} → {c.aminoAcid.code3}({c.aminoAcid.zhName})
                  </span>
                ))}
              </div>
            </Paper>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="font-semibold text-ink">DNA 模板链序列（3&apos;→5&apos;，仅 A/T/C/G）</div>
                <input
                  type="text"
                  disabled={isReadonly}
                  value={state.dna.templateStrand}
                  aria-label="DNA 模板链碱基序列"
                  onChange={(e) => {
                    const cleaned = e.target.value.toUpperCase().replace(/[^ATCG]/g, "").slice(0, 45);
                    updateState((p) => ({
                      ...p,
                      dna: { ...p.dna, templateStrand: cleaned || "TAC" },
                    }));
                  }}
                  className="w-full rounded-sm border border-line bg-paper px-2.5 py-1.5 font-mono text-xs text-ink"
                />
                <div className="flex flex-wrap gap-1.5">
                  {DNA_PRESETS.map((preset) => (
                    <Button
                      key={preset.label}
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          dna: { ...p.dna, templateStrand: preset.seq, mutationKind: "none" },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
              </Paper>

              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="font-semibold text-ink">基因点突变模拟（替换 / 插入 / 缺失）</div>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "none", label: "野生型 (无突变)" },
                      { id: "substitution", label: "单碱基替换" },
                      { id: "insertion", label: "插入 (+1)" },
                      { id: "deletion", label: "缺失 (-1)" },
                    ] as const
                  ).map((mk) => (
                    <Button
                      key={mk.id}
                      type="button"
                      size="sm"
                      variant={state.dna.mutationKind === mk.id ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          dna: { ...p.dna, mutationKind: mk.id as DnaMutationKind },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      {mk.label}
                    </Button>
                  ))}
                </div>

                {state.dna.mutationKind !== "none" ? (
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <div className="flex justify-between">
                        <span>突变位点</span>
                        <span className="font-mono">第 {state.dna.mutationIndex + 1} 位</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0, state.dna.templateStrand.length - 1)}
                        disabled={isReadonly}
                        value={state.dna.mutationIndex}
                        onChange={(e) =>
                          updateState((p) => ({
                            ...p,
                            dna: { ...p.dna, mutationIndex: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-ink-you"
                      />
                    </label>
                    <div className="space-y-1">
                      <div className="text-ink-muted">突变碱基：</div>
                      <div className="flex gap-1">
                        {(["A", "T", "C", "G"] as const).map((b) => (
                          <Button
                            key={b}
                            type="button"
                            size="sm"
                            variant={state.dna.mutationBase === b ? "secondary" : "outline"}
                            disabled={isReadonly}
                            onClick={() =>
                              updateState((p) => ({
                                ...p,
                                dna: { ...p.dna, mutationBase: b as DnaBase },
                              }))
                            }
                            className="h-7 px-2 font-mono text-xs"
                          >
                            {b}
                          </Button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : null}

                <p className="rounded-sm border border-line-soft bg-paper-shade/25 p-2 text-ink-muted">
                  {dnaResult.mutationSummaryZh}
                </p>
              </Paper>
            </>
          }
        />
      ) : null}

      {/* ================= Tab 4：酶促反应动力学与光合/呼吸作用速率曲线 ================= */}
      {state.activeTab === "enzyme-photo" ? (
        <SubjectToolWorkspaceLayout
          testId="bio-enzyme-photo-view"
          controlsTestId="bio-enzyme-photo-controls"
          stage={
            <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
              <svg
                viewBox="0 0 600 300"
                role="img"
                aria-label="酶促动力学与光合呼吸速率曲线图"
                data-testid="bio-enzyme-photo-svg"
                className="h-auto w-full select-none"
              >
                <rect x={0} y={0} width={600} height={300} fill="var(--ll-paper, #f7f4ec)" />

                {state.enzymePhoto.subMode === "enzyme" ? (
                  <>
                    {/* 左侧：速率-底物浓度曲线 */}
                    <g transform="translate(36, 26)">
                      <text x={0} y={12} fontSize="11" fontWeight="600" fill="var(--ll-ink, #23211e)">
                        米氏曲线 v-[S]（当前 v = {enzymeResult.currentRate.toFixed(1)}）
                      </text>
                      <line x1={12} y1={240} x2={245} y2={240} stroke="var(--ll-ink, #23211e)" />
                      <line x1={12} y1={28} x2={12} y2={240} stroke="var(--ll-ink, #23211e)" />
                      <polyline
                        fill="none"
                        stroke="var(--ll-ink-you, #2c5b8c)"
                        strokeWidth={2.5}
                        points={enzymeResult.substrateCurve
                          .map((pt) => `${(12 + (pt.s / 100) * 230).toFixed(1)},${(240 - (pt.rate / 100) * 200).toFixed(1)}`)
                          .join(" ")}
                      />
                      <circle
                        cx={12 + (state.enzymePhoto.substrateConc / 100) * 230}
                        cy={240 - (enzymeResult.currentRate / 100) * 200}
                        r={5}
                        fill="var(--ll-red, #c94a3c)"
                      />
                    </g>

                    {/* 右侧：速率-温度曲线（标出高温变性失活区） */}
                    <g transform="translate(320, 26)">
                      <text x={0} y={12} fontSize="11" fontWeight="600" fill="var(--ll-ink, #23211e)">
                        温度曲线与高温变性失活区（≥55°C）
                      </text>
                      <rect
                        x={12 + (55 / 80) * 230}
                        y={28}
                        width={(25 / 80) * 230}
                        height={212}
                        fill="var(--ll-red, #c94a3c)"
                        opacity={0.12}
                      />
                      <line x1={12} y1={240} x2={245} y2={240} stroke="var(--ll-ink, #23211e)" />
                      <line x1={12} y1={28} x2={12} y2={240} stroke="var(--ll-ink, #23211e)" />
                      <polyline
                        fill="none"
                        stroke="var(--ll-marker, #d96b38)"
                        strokeWidth={2.5}
                        points={enzymeResult.temperatureCurve
                          .map((pt) => `${(12 + (pt.tempC / 80) * 230).toFixed(1)},${(240 - (pt.rate / 100) * 200).toFixed(1)}`)
                          .join(" ")}
                      />
                      <circle
                        cx={12 + (state.enzymePhoto.temperatureC / 80) * 230}
                        cy={240 - (enzymeResult.currentRate / 100) * 200}
                        r={5}
                        fill="var(--ll-red, #c94a3c)"
                      />
                    </g>
                  </>
                ) : (
                  /* 光合/呼吸作用速率曲线 */
                  <g transform="translate(46, 22)">
                    <text x={0} y={14} fontSize="11" fontWeight="600" fill="var(--ll-ink, #23211e)">
                      净光合 / 总光合 / 呼吸速率-光照强度曲线（光补偿点 = {photoResult.lightCompensationPoint.toFixed(1)}）
                    </text>
                    {/* 零线 */}
                    <line x1={16} y1={185} x2={520} y2={185} stroke="var(--ll-ink, #23211e)" strokeWidth={1.5} />
                    <line x1={16} y1={30} x2={16} y2={252} stroke="var(--ll-ink, #23211e)" strokeWidth={1.5} />

                    {/* 总光合曲线 */}
                    <polyline
                      fill="none"
                      stroke="var(--ll-green, #2f7d4d)"
                      strokeWidth={2.2}
                      strokeDasharray="5 3"
                      points={photoResult.curve
                        .map((pt) => `${(16 + (pt.light / 100) * 490).toFixed(1)},${(185 - pt.grossPhoto * 2.4).toFixed(1)}`)
                        .join(" ")}
                    />
                    {/* 净光合曲线 */}
                    <polyline
                      fill="none"
                      stroke="var(--ll-ink-you, #2c5b8c)"
                      strokeWidth={2.8}
                      points={photoResult.curve
                        .map((pt) => `${(16 + (pt.light / 100) * 490).toFixed(1)},${(185 - pt.netPhoto * 2.4).toFixed(1)}`)
                        .join(" ")}
                    />
                    {/* 光补偿点标记 */}
                    <circle
                      cx={16 + (Math.min(100, photoResult.lightCompensationPoint) / 100) * 490}
                      cy={185}
                      r={5}
                      fill="var(--ll-marker, #d96b38)"
                    />
                    {/* 当前光强点 */}
                    <circle
                      cx={16 + (state.enzymePhoto.lightIntensity / 100) * 490}
                      cy={185 - photoResult.netPhotoRate * 2.4}
                      r={5.5}
                      fill="var(--ll-red, #c94a3c)"
                    />
                  </g>
                )}
              </svg>
            </div>
          }
          controls={
            <>
              <Paper stock="paper" className="space-y-3 p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-ink">实验子模式与条件调节</span>
                  <div className="flex gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant={state.enzymePhoto.subMode === "enzyme" ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          enzymePhoto: { ...p.enzymePhoto, subMode: "enzyme" },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      酶促反应动力学
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={state.enzymePhoto.subMode === "photosynthesis" ? "secondary" : "outline"}
                      disabled={isReadonly}
                      onClick={() =>
                        updateState((p) => ({
                          ...p,
                          enzymePhoto: { ...p.enzymePhoto, subMode: "photosynthesis" },
                        }))
                      }
                      className="h-7 px-2 text-xs"
                    >
                      光合与呼吸作用
                    </Button>
                  </div>
                </div>

                {state.enzymePhoto.subMode === "enzyme" ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          { id: "none", label: "无抑制剂" },
                          { id: "competitive", label: "竞争性抑制剂" },
                          { id: "noncompetitive", label: "非竞争性抑制剂" },
                        ] as const
                      ).map((inh) => (
                        <Button
                          key={inh.id}
                          type="button"
                          size="sm"
                          variant={state.enzymePhoto.inhibitor === inh.id ? "secondary" : "outline"}
                          disabled={isReadonly}
                          onClick={() =>
                            updateState((p) => ({
                              ...p,
                              enzymePhoto: { ...p.enzymePhoto, inhibitor: inh.id as EnzymeInhibitorType },
                            }))
                          }
                          className="h-7 px-2 text-xs"
                        >
                          {inh.label}
                        </Button>
                      ))}
                    </div>
                    <label className="block space-y-1">
                      <div className="flex justify-between">
                        <span>反应温度</span>
                        <span className="font-mono">{state.enzymePhoto.temperatureC}°C</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={80}
                        disabled={isReadonly}
                        value={state.enzymePhoto.temperatureC}
                        onChange={(e) =>
                          updateState((p) => ({
                            ...p,
                            enzymePhoto: { ...p.enzymePhoto, temperatureC: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-ink-you"
                      />
                    </label>
                    <label className="block space-y-1">
                      <div className="flex justify-between">
                        <span>溶液 pH</span>
                        <span className="font-mono">{state.enzymePhoto.pH.toFixed(1)}</span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={14}
                        step={0.5}
                        disabled={isReadonly}
                        value={state.enzymePhoto.pH}
                        onChange={(e) =>
                          updateState((p) => ({
                            ...p,
                            enzymePhoto: { ...p.enzymePhoto, pH: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-ink-you"
                      />
                    </label>
                    <label className="block space-y-1">
                      <div className="flex justify-between">
                        <span>底物浓度 [S]</span>
                        <span className="font-mono">{state.enzymePhoto.substrateConc} mM</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        disabled={isReadonly}
                        value={state.enzymePhoto.substrateConc}
                        onChange={(e) =>
                          updateState((p) => ({
                            ...p,
                            enzymePhoto: { ...p.enzymePhoto, substrateConc: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-ink-you"
                      />
                    </label>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label className="block space-y-1">
                      <div className="flex justify-between">
                        <span>光照强度</span>
                        <span className="font-mono">{state.enzymePhoto.lightIntensity} klx</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        disabled={isReadonly}
                        value={state.enzymePhoto.lightIntensity}
                        onChange={(e) =>
                          updateState((p) => ({
                            ...p,
                            enzymePhoto: { ...p.enzymePhoto, lightIntensity: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-ink-you"
                      />
                    </label>
                    <label className="block space-y-1">
                      <div className="flex justify-between">
                        <span>CO₂ 浓度</span>
                        <span className="font-mono">{state.enzymePhoto.co2ConcPpm} ppm</span>
                      </div>
                      <input
                        type="range"
                        min={50}
                        max={1200}
                        step={25}
                        disabled={isReadonly}
                        value={state.enzymePhoto.co2ConcPpm}
                        onChange={(e) =>
                          updateState((p) => ({
                            ...p,
                            enzymePhoto: { ...p.enzymePhoto, co2ConcPpm: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-ink-you"
                      />
                    </label>
                    <label className="block space-y-1">
                      <div className="flex justify-between">
                        <span>环境温度</span>
                        <span className="font-mono">{state.enzymePhoto.photoTempC}°C</span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={45}
                        disabled={isReadonly}
                        value={state.enzymePhoto.photoTempC}
                        onChange={(e) =>
                          updateState((p) => ({
                            ...p,
                            enzymePhoto: { ...p.enzymePhoto, photoTempC: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-ink-you"
                      />
                    </label>
                  </div>
                )}
              </Paper>

              <Paper stock="paper" className="space-y-2.5 p-3.5 text-xs">
                <div className="font-semibold text-ink">实时速率读数与关键拐点</div>
                {state.enzymePhoto.subMode === "enzyme" ? (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                      <div className="text-ink-muted">当前反应速率 v</div>
                      <div className="font-mono text-sm font-bold text-ink">
                        {enzymeResult.currentRate.toFixed(1)}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                      <div className="text-ink-muted">酶构象状态</div>
                      <div className={`text-sm font-bold ${enzymeResult.isDenatured ? "text-red" : "text-green"}`}>
                        {enzymeResult.isDenatured ? "高温变性失活" : "活性正常"}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                      <div className="text-ink-muted">表观 Vmax</div>
                      <div className="font-mono text-sm font-bold text-ink-you">
                        {enzymeResult.effectiveVmax.toFixed(1)}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                      <div className="text-ink-muted">表观 Km</div>
                      <div className="font-mono text-sm font-bold text-ink">
                        {enzymeResult.effectiveKm.toFixed(1)} mM
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                      <div className="text-ink-muted">总光合速率</div>
                      <div className="font-mono text-sm font-bold text-green">
                        {photoResult.grossPhotoRate.toFixed(1)}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                      <div className="text-ink-muted">细胞呼吸速率</div>
                      <div className="font-mono text-sm font-bold text-marker">
                        {photoResult.respirationRate.toFixed(1)}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                      <div className="text-ink-muted">净光合速率</div>
                      <div className="font-mono text-sm font-bold text-ink-you">
                        {photoResult.netPhotoRate.toFixed(1)}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-2">
                      <div className="text-ink-muted">光补偿点 / 饱和点</div>
                      <div className="font-mono text-sm font-bold text-ink">
                        {photoResult.lightCompensationPoint.toFixed(1)} / {photoResult.lightSaturationPoint.toFixed(0)}
                      </div>
                    </div>
                  </div>
                )}
              </Paper>
            </>
          }
        />
      ) : null}
    </div>
  );
}

export default BiologyLabPlugin;
