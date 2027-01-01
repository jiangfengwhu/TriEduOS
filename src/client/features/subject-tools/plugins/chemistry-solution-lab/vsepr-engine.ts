/**
 * Tab 4 引擎：分子空间构型（VSEPR）与化学键极性 3D 透视投影引擎（纯原生数学 + SVG）。
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface VseprPresetMolecule {
  id: string;
  formula: string;
  nameZh: string;
  centralSymbol: string;
  ligandSymbol: string;
  bondingPairs: number;
  lonePairs: number;
  bondOrder: 1 | 2 | 3;
  /** 中心原子与配体电负性差（>0 表示电子偏向配体，<0 表示偏向中心原子） */
  enDiffLigandMinusCenter: number;
  actualAngleDeg: number;
  noteZh: string;
}

export const VSEPR_PRESET_MOLECULES: readonly VseprPresetMolecule[] = [
  {
    id: "h2o",
    formula: "H₂O",
    nameZh: "水",
    centralSymbol: "O",
    ligandSymbol: "H",
    bondingPairs: 2,
    lonePairs: 2,
    bondOrder: 1,
    enDiffLigandMinusCenter: -1.24,
    actualAngleDeg: 104.5,
    noteZh: "两对孤对电子强烈排斥成键电子对，键角由 109.5° 压缩至 104.5°，呈极性 V 形。",
  },
  {
    id: "nh3",
    formula: "NH₃",
    nameZh: "氨气",
    centralSymbol: "N",
    ligandSymbol: "H",
    bondingPairs: 3,
    lonePairs: 1,
    bondOrder: 1,
    enDiffLigandMinusCenter: -0.84,
    actualAngleDeg: 107.0,
    noteZh: "1 对孤对电子压缩 N—H 键角至 107°，偶极矩无法抵消，为典型极性三角锥分子。",
  },
  {
    id: "ch4",
    formula: "CH₄",
    nameZh: "甲烷",
    centralSymbol: "C",
    ligandSymbol: "H",
    bondingPairs: 4,
    lonePairs: 0,
    bondOrder: 1,
    enDiffLigandMinusCenter: -0.35,
    actualAngleDeg: 109.5,
    noteZh: "sp³ 杂化高度对称正四面体构型，四个 C—H 键偶极矩矢量和为零，属非极性分子。",
  },
  {
    id: "co2",
    formula: "CO₂",
    nameZh: "二氧化碳",
    centralSymbol: "C",
    ligandSymbol: "O",
    bondingPairs: 2,
    lonePairs: 0,
    bondOrder: 2,
    enDiffLigandMinusCenter: 0.89,
    actualAngleDeg: 180.0,
    noteZh: "sp 杂化直线型构型，两个 C=O 极性双键方向相反、大小相等，分子整体呈非极性。",
  },
  {
    id: "bf3",
    formula: "BF₃",
    nameZh: "三氟化硼",
    centralSymbol: "B",
    ligandSymbol: "F",
    bondingPairs: 3,
    lonePairs: 0,
    bondOrder: 1,
    enDiffLigandMinusCenter: 1.94,
    actualAngleDeg: 120.0,
    noteZh: "sp² 杂化平面正三角形，三个强极性 B—F 键互成 120° 抵消，分子整体为非极性。",
  },
  {
    id: "so2",
    formula: "SO₂",
    nameZh: "二氧化硫",
    centralSymbol: "S",
    ligandSymbol: "O",
    bondingPairs: 2,
    lonePairs: 1,
    bondOrder: 2,
    enDiffLigandMinusCenter: 0.86,
    actualAngleDeg: 119.0,
    noteZh: "中心硫原子 sp² 杂化带 1 对孤对电子，呈 V 形折线结构，分子具有明显极性。",
  },
  {
    id: "pcl5",
    formula: "PCl₅",
    nameZh: "五氯化磷",
    centralSymbol: "P",
    ligandSymbol: "Cl",
    bondingPairs: 5,
    lonePairs: 0,
    bondOrder: 1,
    enDiffLigandMinusCenter: 0.97,
    actualAngleDeg: 90.0,
    noteZh: "三角双锥构型（赤道键角 120°、轴向键角 90°），空间高度对称，分子整体非极性。",
  },
  {
    id: "sf6",
    formula: "SF₆",
    nameZh: "六氟化硫",
    centralSymbol: "S",
    ligandSymbol: "F",
    bondingPairs: 6,
    lonePairs: 0,
    bondOrder: 1,
    enDiffLigandMinusCenter: 1.4,
    actualAngleDeg: 90.0,
    noteZh: "正八面体构型，所有相邻 S—F 键角均为 90°，完全对称抵消，为非极性绝缘气体。",
  },
  {
    id: "c2h4",
    formula: "C₂H₄",
    nameZh: "乙烯",
    centralSymbol: "C",
    ligandSymbol: "H",
    bondingPairs: 3,
    lonePairs: 0,
    bondOrder: 2,
    enDiffLigandMinusCenter: -0.35,
    actualAngleDeg: 120.0,
    noteZh: "每个碳原子 sp² 杂化呈平面三角形（C=C 双键与 4 个 H 共面），中心对称，非极性分子。",
  },
  {
    id: "c2h2",
    formula: "C₂H₂",
    nameZh: "乙炔",
    centralSymbol: "C",
    ligandSymbol: "H",
    bondingPairs: 2,
    lonePairs: 0,
    bondOrder: 3,
    enDiffLigandMinusCenter: -0.35,
    actualAngleDeg: 180.0,
    noteZh: "碳原子 sp 杂化形成 C≡C 三键，H—C≡C—H 四原子共线呈直线型，分子整体非极性。",
  },
];

export interface VseprGeometrySolution {
  bondingPairs: number;
  lonePairs: number;
  stericNumber: number;
  electronGeometryZh: string;
  molecularGeometryZh: string;
  hybridization: string;
  idealBondAngleDeg: number;
  bondAngleDisplay: string;
  bondVectors: Vec3[];
  lonePairVectors: Vec3[];
  netDipoleVector: Vec3;
  netDipoleMagnitude: number;
  isPolarMolecule: boolean;
  polarityLabelZh: "极性分子" | "非极性分子";
  polarityReasonZh: string;
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/**
 * 依据价层电子对互斥理论（VSEPR）返回空间排布单位向量、构型名称、键角与极性判定。
 */
export function solveVseprGeometry(
  rawBondingPairs: number,
  rawLonePairs: number,
  enDiffLigandMinusCenter = 0.8,
): VseprGeometrySolution {
  const bondingPairs = Math.min(6, Math.max(2, Math.round(rawBondingPairs)));
  const maxLone = Math.max(0, Math.min(3, 6 - bondingPairs));
  const lonePairs = Math.min(maxLone, Math.max(0, Math.round(rawLonePairs)));
  const stericNumber = bondingPairs + lonePairs;

  let electronGeometryZh = "正四面体";
  let molecularGeometryZh = "正四面体";
  let hybridization = "sp³";
  let idealBondAngleDeg = 109.5;
  let bondAngleDisplay = "109.5°";
  let bondVectors: Vec3[] = [];
  let lonePairVectors: Vec3[] = [];

  if (stericNumber === 2) {
    electronGeometryZh = "直线型";
    molecularGeometryZh = "直线型";
    hybridization = "sp";
    idealBondAngleDeg = 180;
    bondAngleDisplay = "180°";
    bondVectors = [
      { x: -1, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
    ];
  } else if (stericNumber === 3) {
    electronGeometryZh = "平面三角形";
    hybridization = "sp²";
    const tri: Vec3[] = [
      { x: 0, y: -1, z: 0 },
      { x: Math.sqrt(3) / 2, y: 0.5, z: 0 },
      { x: -Math.sqrt(3) / 2, y: 0.5, z: 0 },
    ];
    if (lonePairs === 0) {
      molecularGeometryZh = "平面三角形";
      idealBondAngleDeg = 120;
      bondAngleDisplay = "120°";
      bondVectors = tri;
    } else {
      molecularGeometryZh = "V形（折线型）";
      idealBondAngleDeg = 119;
      bondAngleDisplay = "≈ 117°–119°";
      lonePairVectors = [tri[0]];
      bondVectors = [tri[1], tri[2]];
    }
  } else if (stericNumber === 4) {
    electronGeometryZh = "正四面体";
    hybridization = "sp³";
    const tet: Vec3[] = [
      normalize({ x: 0, y: -1, z: 0 }),
      normalize({ x: 0.9428, y: 0.3333, z: 0 }),
      normalize({ x: -0.4714, y: 0.3333, z: 0.8165 }),
      normalize({ x: -0.4714, y: 0.3333, z: -0.8165 }),
    ];
    if (lonePairs === 0) {
      molecularGeometryZh = "正四面体";
      idealBondAngleDeg = 109.5;
      bondAngleDisplay = "109.5°";
      bondVectors = tet;
    } else if (lonePairs === 1) {
      molecularGeometryZh = "三角锥形";
      idealBondAngleDeg = 107;
      bondAngleDisplay = "≈ 107°";
      lonePairVectors = [tet[0]];
      bondVectors = [tet[1], tet[2], tet[3]];
    } else {
      molecularGeometryZh = "V形（折线型）";
      idealBondAngleDeg = 104.5;
      bondAngleDisplay = "≈ 104.5°";
      lonePairVectors = [tet[0], tet[1]];
      bondVectors = [tet[2], tet[3]];
    }
  } else if (stericNumber === 5) {
    electronGeometryZh = "三角双锥";
    hybridization = "sp³d";
    const axial: Vec3[] = [
      { x: 0, y: -1, z: 0 },
      { x: 0, y: 1, z: 0 },
    ];
    const eq: Vec3[] = [
      { x: 1, y: 0, z: 0 },
      { x: -0.5, y: 0, z: Math.sqrt(3) / 2 },
      { x: -0.5, y: 0, z: -Math.sqrt(3) / 2 },
    ];
    if (lonePairs === 0) {
      molecularGeometryZh = "三角双锥";
      idealBondAngleDeg = 90;
      bondAngleDisplay = "90° / 120°";
      bondVectors = [...axial, ...eq];
    } else if (lonePairs === 1) {
      molecularGeometryZh = "变形四面体（跷跷板）";
      idealBondAngleDeg = 90;
      bondAngleDisplay = "< 90° / < 120°";
      lonePairVectors = [eq[0]];
      bondVectors = [...axial, eq[1], eq[2]];
    } else if (lonePairs === 2) {
      molecularGeometryZh = "T形";
      idealBondAngleDeg = 90;
      bondAngleDisplay = "< 90°";
      lonePairVectors = [eq[1], eq[2]];
      bondVectors = [...axial, eq[0]];
    } else {
      molecularGeometryZh = "直线型";
      idealBondAngleDeg = 180;
      bondAngleDisplay = "180°";
      lonePairVectors = [...eq];
      bondVectors = [...axial];
    }
  } else {
    // stericNumber === 6
    electronGeometryZh = "正八面体";
    hybridization = "sp³d²";
    const oct: Vec3[] = [
      { x: 0, y: -1, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: -1, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      { x: 0, y: 0, z: -1 },
    ];
    if (lonePairs === 0) {
      molecularGeometryZh = "正八面体";
      idealBondAngleDeg = 90;
      bondAngleDisplay = "90°";
      bondVectors = oct;
    } else if (lonePairs === 1) {
      molecularGeometryZh = "四方锥形";
      idealBondAngleDeg = 88;
      bondAngleDisplay = "≈ 88°–90°";
      lonePairVectors = [oct[1]];
      bondVectors = [oct[0], oct[2], oct[3], oct[4], oct[5]];
    } else {
      molecularGeometryZh = "平面正方形";
      idealBondAngleDeg = 90;
      bondAngleDisplay = "90°";
      lonePairVectors = [oct[0], oct[1]];
      bondVectors = [oct[2], oct[3], oct[4], oct[5]];
    }
  }

  // 计算分子总偶极矩矢量（化学键偶极之和）
  const sign = enDiffLigandMinusCenter >= 0 ? 1 : -1;
  const bondStrength = Math.abs(enDiffLigandMinusCenter);
  let dx = 0;
  let dy = 0;
  let dz = 0;
  for (const bv of bondVectors) {
    dx += bv.x * sign * bondStrength;
    dy += bv.y * sign * bondStrength;
    dz += bv.z * sign * bondStrength;
  }
  const netDipoleMagnitude = Math.hypot(dx, dy, dz);
  const isPolarMolecule = netDipoleMagnitude > 0.08;

  const polarityReasonZh = isPolarMolecule
    ? `分子空间构型为${molecularGeometryZh}，各极性键偶极矩矢量和不为零，正负电荷中心不重合。`
    : `分子呈高度对称的${molecularGeometryZh}构型，各化学键偶极矩矢量和相互抵消为零。`;

  return {
    bondingPairs,
    lonePairs,
    stericNumber,
    electronGeometryZh,
    molecularGeometryZh,
    hybridization,
    idealBondAngleDeg,
    bondAngleDisplay,
    bondVectors,
    lonePairVectors,
    netDipoleVector: { x: dx, y: dy, z: dz },
    netDipoleMagnitude: Number(netDipoleMagnitude.toFixed(3)),
    isPolarMolecule,
    polarityLabelZh: isPolarMolecule ? "极性分子" : "非极性分子",
    polarityReasonZh,
  };
}

export interface ProjectedPoint {
  sx: number;
  sy: number;
  depth: number;
  scale: number;
}

/**
 * 纯原生 3D 旋转与透视投影（先绕 Y 轴偏航，再绕 X 轴俯仰）。
 */
export function project3DPoint(
  pt: Vec3,
  rotXRad: number,
  rotYRad: number,
  zoom: number,
  cx: number,
  cy: number,
  baseRadius = 86,
): ProjectedPoint {
  const cosY = Math.cos(rotYRad);
  const sinY = Math.sin(rotYRad);
  const x1 = pt.x * cosY + pt.z * sinY;
  const z1 = -pt.x * sinY + pt.z * cosY;

  const cosX = Math.cos(rotXRad);
  const sinX = Math.sin(rotXRad);
  const y2 = pt.y * cosX - z1 * sinX;
  const z2 = pt.y * sinX + z1 * cosX;

  const cameraDist = 4.2;
  const perspective = cameraDist / (cameraDist - z2);
  const scale = perspective * zoom;

  return {
    sx: cx + x1 * baseRadius * scale,
    sy: cy + y2 * baseRadius * scale,
    depth: z2,
    scale,
  };
}
