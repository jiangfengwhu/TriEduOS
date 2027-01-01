import { useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { Compass, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { SubjectToolWorkspaceLayout } from "../../SubjectToolWorkspaceLayout";
import {
  project3DPoint,
  solveVseprGeometry,
  VSEPR_PRESET_MOLECULES,
} from "./vsepr-engine";

export function VseprPolarityTab({ isReadonly }: { isReadonly: boolean }) {
  const [presetId, setPresetId] = useState<string>("h2o");
  const [customMode, setCustomMode] = useState(false);
  const [bondingPairs, setBondingPairs] = useState(2);
  const [lonePairs, setLonePairs] = useState(2);
  const [enDiff, setEnDiff] = useState(-1.24);
  const [showLonePairs, setShowLonePairs] = useState(true);
  const [showDipoles, setShowDipoles] = useState(true);

  // 3D 视角状态（支持鼠标/触控自由拖拽与缩放）
  const [rotX, setRotX] = useState(0.18);
  const [rotY, setRotY] = useState(1.05);
  const [zoom, setZoom] = useState(1.0);
  const dragRef = useRef<{ x: number; y: number } | null>(null);

  const activePreset = useMemo(
    () => VSEPR_PRESET_MOLECULES.find((m) => m.id === presetId) ?? VSEPR_PRESET_MOLECULES[0],
    [presetId],
  );

  const effBonding = customMode ? bondingPairs : activePreset.bondingPairs;
  const effLone = customMode ? lonePairs : activePreset.lonePairs;
  const effEnDiff = customMode ? enDiff : activePreset.enDiffLigandMinusCenter;
  const centerLabel = customMode ? "A" : activePreset.centralSymbol;
  const ligandLabel = customMode ? "X" : activePreset.ligandSymbol;
  const bondOrder = customMode ? 1 : activePreset.bondOrder;

  const solution = useMemo(
    () => solveVseprGeometry(effBonding, effLone, effEnDiff),
    [effBonding, effEnDiff, effLone],
  );

  const handleSelectPreset = (id: string) => {
    const found = VSEPR_PRESET_MOLECULES.find((m) => m.id === id);
    if (!found) return;
    setCustomMode(false);
    setPresetId(found.id);
    setBondingPairs(found.bondingPairs);
    setLonePairs(found.lonePairs);
    setEnDiff(found.enDiffLigandMinusCenter);
  };

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragRef.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    dragRef.current = { x: e.clientX, y: e.clientY };
    setRotY((prev) => prev + dx * 0.012);
    setRotX((prev) => Math.max(-1.45, Math.min(1.45, prev + dy * 0.012)));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const cx = 230;
  const cy = 128;

  // 深度排序 3D 渲染节点（画家算法）
  const renderItems = useMemo(() => {
    const centerProj = project3DPoint({ x: 0, y: 0, z: 0 }, rotX, rotY, zoom, cx, cy);
    const items: Array<{
      key: string;
      depth: number;
      kind: "center" | "ligand" | "lone-pair";
      sx: number;
      sy: number;
      scale: number;
      vecIdx: number;
    }> = [
      {
        key: "center",
        depth: centerProj.depth,
        kind: "center",
        sx: centerProj.sx,
        sy: centerProj.sy,
        scale: centerProj.scale,
        vecIdx: -1,
      },
    ];

    solution.bondVectors.forEach((v, idx) => {
      const p = project3DPoint(v, rotX, rotY, zoom, cx, cy);
      items.push({
        key: `lig-${idx}`,
        depth: p.depth,
        kind: "ligand",
        sx: p.sx,
        sy: p.sy,
        scale: p.scale,
        vecIdx: idx,
      });
    });

    if (showLonePairs) {
      solution.lonePairVectors.forEach((v, idx) => {
        const p = project3DPoint(
          { x: v.x * 0.85, y: v.y * 0.85, z: v.z * 0.85 },
          rotX,
          rotY,
          zoom,
          cx,
          cy,
        );
        items.push({
          key: `lp-${idx}`,
          depth: p.depth,
          kind: "lone-pair",
          sx: p.sx,
          sy: p.sy,
          scale: p.scale,
          vecIdx: idx,
        });
      });
    }

    return {
      centerProj,
      sorted: items.sort((a, b) => a.depth - b.depth),
    };
  }, [rotX, rotY, showLonePairs, solution.bondVectors, solution.lonePairVectors, zoom]);

  const netDipoleProj = useMemo(() => {
    if (!solution.isPolarMolecule) return null;
    const len = solution.netDipoleMagnitude || 1;
    const normVec = {
      x: (solution.netDipoleVector.x / len) * 1.15,
      y: (solution.netDipoleVector.y / len) * 1.15,
      z: (solution.netDipoleVector.z / len) * 1.15,
    };
    return project3DPoint(normVec, rotX, rotY, zoom, cx, cy);
  }, [rotX, rotY, solution.isPolarMolecule, solution.netDipoleMagnitude, solution.netDipoleVector, zoom]);

  return (
    <SubjectToolWorkspaceLayout
      testId="chem-vsepr-view"
      controlsTestId="chem-vsepr-controls"
      stage={
        <>
          <div className="overflow-hidden rounded-sm border border-line-soft bg-paper-shade/25 p-2">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 px-1">
              <span className="flex items-center gap-1.5 text-xs text-ink-muted">
                <Compass className="size-3.5 text-ink-you" />
                <span>按住画布拖拽可 360° 自由旋转 3D 分子模型</span>
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label="缩小模型"
                  onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.15).toFixed(2))))}
                  className="h-6 px-1.5 text-xs"
                >
                  <ZoomOut className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label="放大模型"
                  onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.15).toFixed(2))))}
                  className="h-6 px-1.5 text-xs"
                >
                  <ZoomIn className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="重置视角"
                  onClick={() => {
                    setRotX(0.18);
                    setRotY(1.05);
                    setZoom(1.0);
                  }}
                  className="h-6 px-1.5 text-xs"
                >
                  <RotateCcw className="size-3.5" />
                </Button>
              </div>
            </div>

            <svg
              viewBox="0 0 460 256"
              role="img"
              aria-label="3D VSEPR 分子空间构型与键极性交互画布"
              data-testid="chem-vsepr-svg"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="mx-auto block h-auto max-h-[300px] w-full cursor-grab touch-none select-none active:cursor-grabbing"
            >
              <defs>
                <marker
                  id="vsepr-dipole-arrow"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--ll-marker, #d96b38)" />
                </marker>
                <marker
                  id="vsepr-net-dipole"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--ll-red, #c94a3c)" />
                </marker>
              </defs>

              {/* 先绘制所有化学键连线 */}
              {renderItems.sorted
                .filter((it) => it.kind === "ligand")
                .map((it) => {
                  const dx = it.sx - renderItems.centerProj.sx;
                  const dy = it.sy - renderItems.centerProj.sy;
                  const len = Math.hypot(dx, dy) || 1;
                  const nx = -dy / len;
                  const ny = dx / len;
                  const offsets =
                    bondOrder === 3 ? [-4, 0, 4] : bondOrder === 2 ? [-2.5, 2.5] : [0];

                  const dipoleToLigand = effEnDiff >= 0;
                  const mx = (renderItems.centerProj.sx + it.sx) * 0.5;
                  const my = (renderItems.centerProj.sy + it.sy) * 0.5;

                  return (
                    <g key={`bond-${it.key}`}>
                      {offsets.map((off) => (
                        <line
                          key={off}
                          x1={renderItems.centerProj.sx + nx * off}
                          y1={renderItems.centerProj.sy + ny * off}
                          x2={it.sx + nx * off}
                          y2={it.sy + ny * off}
                          stroke="var(--ll-ink-muted, #463f38)"
                          strokeWidth={bondOrder === 1 ? "4" : "2.2"}
                          strokeLinecap="round"
                        />
                      ))}

                      {/* 单键偶极矩箭头 */}
                      {showDipoles && Math.abs(effEnDiff) > 0.1 ? (
                        <line
                          x1={dipoleToLigand ? mx - (dx / len) * 14 : mx + (dx / len) * 14}
                          y1={dipoleToLigand ? my - (dy / len) * 14 : my + (dy / len) * 14}
                          x2={dipoleToLigand ? mx + (dx / len) * 16 : mx - (dx / len) * 16}
                          y2={dipoleToLigand ? my + (dy / len) * 16 : my - (dy / len) * 16}
                          stroke="var(--ll-marker, #d96b38)"
                          strokeWidth="1.8"
                          markerEnd="url(#vsepr-dipole-arrow)"
                        />
                      ) : null}
                    </g>
                  );
                })}

              {/* 按深度从后到前渲染孤对电子云瓣与原子球 */}
              {renderItems.sorted.map((it) => {
                if (it.kind === "lone-pair") {
                  const rx = 18 * it.scale;
                  const ry = 13 * it.scale;
                  const angleDeg =
                    (Math.atan2(
                      it.sy - renderItems.centerProj.sy,
                      it.sx - renderItems.centerProj.sx,
                    ) *
                      180) /
                    Math.PI;
                  return (
                    <g key={it.key} data-testid="chem-vsepr-lone-pair">
                      <ellipse
                        cx={it.sx}
                        cy={it.sy}
                        rx={rx}
                        ry={ry}
                        transform={`rotate(${angleDeg} ${it.sx} ${it.sy})`}
                        fill="var(--ll-marker, #d96b38)"
                        fillOpacity="0.22"
                        stroke="var(--ll-marker, #d96b38)"
                        strokeWidth="1.4"
                        strokeDasharray="3 2"
                      />
                      <circle cx={it.sx - 4} cy={it.sy} r={2.4 * it.scale} fill="var(--ll-marker, #d96b38)" />
                      <circle cx={it.sx + 4} cy={it.sy} r={2.4 * it.scale} fill="var(--ll-marker, #d96b38)" />
                    </g>
                  );
                }

                const isCenter = it.kind === "center";
                const r = (isCenter ? 22 : 15) * it.scale;
                return (
                  <g key={it.key}>
                    <circle
                      cx={it.sx}
                      cy={it.sy}
                      r={r}
                      fill={isCenter ? "var(--ll-ink-you, #2b5b84)" : "var(--ll-green, #2f7d4d)"}
                      fillOpacity={isCenter ? "0.9" : "0.86"}
                      stroke="var(--ll-paper, #f8f7f4)"
                      strokeWidth="2"
                    />
                    <text
                      x={it.sx}
                      y={it.sy + 4}
                      textAnchor="middle"
                      fontSize={Math.max(10, Math.round((isCenter ? 13 : 11) * it.scale))}
                      fontFamily="var(--font-mono)"
                      fontWeight="700"
                      fill="var(--ll-paper, #f8f7f4)"
                    >
                      {isCenter ? centerLabel : ligandLabel}
                    </text>
                  </g>
                );
              })}

              {/* 分子整体净偶极矩矢量 */}
              {showDipoles && netDipoleProj ? (
                <g data-testid="chem-vsepr-net-dipole">
                  <line
                    x1={renderItems.centerProj.sx}
                    y1={renderItems.centerProj.sy}
                    x2={netDipoleProj.sx}
                    y2={netDipoleProj.sy}
                    stroke="var(--ll-red, #c94a3c)"
                    strokeWidth="2.6"
                    strokeDasharray="4 2"
                    markerEnd="url(#vsepr-net-dipole)"
                  />
                  <text
                    x={netDipoleProj.sx + 6}
                    y={netDipoleProj.sy - 4}
                    fontSize="10"
                    fontWeight="700"
                    fill="var(--ll-red, #c94a3c)"
                  >
                    总偶极 μ
                  </text>
                </g>
              ) : null}

              {/* 右下角键角与杂化标注 */}
              <text
                x="14"
                y="244"
                fontSize="11"
                fontFamily="var(--font-mono)"
                fill="var(--ll-ink-muted, #463f38)"
              >
                {customMode
                  ? `自定义 AX${effBonding}E${effLone}`
                  : `${activePreset.formula} (${activePreset.nameZh})`} · 杂化 {solution.hybridization} · 键角{" "}
                {customMode ? solution.bondAngleDisplay : `${activePreset.actualAngleDeg}°`}
              </text>
            </svg>
          </div>

          {/* 构型与极性实时读数卡 */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Paper stock="paper" rules="none" seed="vsepr-geom" className="p-2.5">
              <div className="text-xs text-ink-muted">分子空间构型</div>
              <div
                data-testid="chem-vsepr-geometry"
                className="mt-0.5 text-sm font-bold text-ink-you"
              >
                {solution.molecularGeometryZh}
              </div>
            </Paper>
            <Paper stock="paper" rules="none" seed="vsepr-angle" className="p-2.5">
              <div className="text-xs text-ink-muted">理论 / 实测键角</div>
              <div
                data-testid="chem-vsepr-angle"
                className="mt-0.5 font-mono text-sm font-bold text-ink tabular-nums"
              >
                {customMode ? solution.bondAngleDisplay : `${activePreset.actualAngleDeg}°`}
              </div>
            </Paper>
            <Paper stock="paper" rules="none" seed="vsepr-hyb" className="p-2.5">
              <div className="text-xs text-ink-muted">杂化类型 / 电子构型</div>
              <div className="mt-0.5 font-mono text-xs font-bold text-ink">
                {solution.hybridization} · {solution.electronGeometryZh}
              </div>
            </Paper>
            <Paper stock="paper" rules="none" seed="vsepr-polar" className="p-2.5">
              <div className="text-xs text-ink-muted">分子整体极性</div>
              <div
                data-testid="chem-vsepr-polarity"
                className={`mt-0.5 text-sm font-bold ${
                  solution.isPolarMolecule ? "text-marker" : "text-green"
                }`}
              >
                {solution.polarityLabelZh}
              </div>
            </Paper>
          </div>
        </>
      }
      controls={
        <>
          {/* 左卡：10 种 K12 经典分子预设 */}
          <Paper stock="paper" rules="none" seed="vsepr-ctrl-left" className="space-y-3 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-ink">K12 经典分子预设</span>
              <Badge variant="outline" className="font-mono text-xs">
                VSEPR 价层互斥
              </Badge>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {VSEPR_PRESET_MOLECULES.map((m) => (
                <Button
                  key={m.id}
                  type="button"
                  size="sm"
                  variant={!customMode && presetId === m.id ? "secondary" : "outline"}
                  data-testid={`chem-vsepr-preset-${m.id}`}
                  onClick={() => handleSelectPreset(m.id)}
                  className="h-7 px-2 font-mono text-xs"
                >
                  {m.formula} {m.nameZh}
                </Button>
              ))}
            </div>
            <p className="rounded-sm border border-line-soft bg-paper-shade/35 p-2.5 text-xs leading-relaxed text-ink-soft">
              {customMode ? solution.polarityReasonZh : activePreset.noteZh}
            </p>
          </Paper>

          {/* 右卡：自定义成键数/孤对电子数与偶极显示开关 */}
          <Paper stock="paper" rules="none" seed="vsepr-ctrl-right" className="space-y-3 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-ink">自定义电子对与极性参数</span>
              <Button
                type="button"
                size="sm"
                variant={customMode ? "secondary" : "outline"}
                disabled={isReadonly}
                onClick={() => setCustomMode((v) => !v)}
                className="h-6 px-2 text-xs"
              >
                {customMode ? "自定义模式：开" : "切换自定义"}
              </Button>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span>中心原子成键数（2–6）</span>
                <span className="font-mono font-bold text-ink-you tabular-nums">{effBonding}</span>
              </div>
              <input
                type="range"
                min={2}
                max={6}
                step={1}
                disabled={isReadonly}
                value={effBonding}
                aria-label="调节中心原子成键数"
                onChange={(e) => {
                  const nextB = Number(e.target.value);
                  setCustomMode(true);
                  setBondingPairs(nextB);
                  setLonePairs((prev) => Math.min(prev, Math.max(0, Math.min(3, 6 - nextB))));
                }}
                className="h-2 w-full cursor-pointer accent-ink-you"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span>中心原子孤对电子数（0–3）</span>
                <span className="font-mono font-bold text-marker tabular-nums">{effLone}</span>
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(0, Math.min(3, 6 - effBonding))}
                step={1}
                disabled={isReadonly}
                value={effLone}
                aria-label="调节中心原子孤对电子数"
                onChange={(e) => {
                  setCustomMode(true);
                  setLonePairs(Number(e.target.value));
                }}
                className="h-2 w-full cursor-pointer accent-marker"
              />
            </div>

            <div className="flex flex-wrap gap-1.5 border-t border-line-soft pt-2">
              <Button
                type="button"
                size="sm"
                variant={showLonePairs ? "secondary" : "outline"}
                onClick={() => setShowLonePairs((v) => !v)}
                className="h-7 px-2.5 text-xs"
              >
                {showLonePairs ? "孤对电子云：显示" : "孤对电子云：隐藏"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={showDipoles ? "secondary" : "outline"}
                onClick={() => setShowDipoles((v) => !v)}
                className="h-7 px-2.5 text-xs"
              >
                {showDipoles ? "键偶极与总偶极：显示" : "键偶极与总偶极：隐藏"}
              </Button>
            </div>
          </Paper>
        </>
      }
    />
  );
}
