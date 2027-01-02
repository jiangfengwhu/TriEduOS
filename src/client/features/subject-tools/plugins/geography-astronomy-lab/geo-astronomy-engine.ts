import type { CirculationLayerMode, ContourTerrainId } from "../../types";

/* ==========================================================================
 * Tab 1：地球自转公转、昼夜交替与四季太阳高度角引擎
 * ========================================================================== */

export interface SolarPositionMetrics {
  /** 太阳直射点纬度 δ (°)，北纬为正 */
  solarDeclinationDeg: number;
  /** 正午太阳高度角 H = 90° - |φ - δ| (°) */
  noonAltitudeDeg: number;
  /** 昼长（小时，0 ~ 24） */
  daylightHours: number;
  /** 夜长（小时，0 ~ 24） */
  nightHours: number;
  /** 极昼 / 极夜 / 正常昼夜 */
  polarState: "polar-day" | "polar-night" | "normal";
  /** 节气/季节说明 */
  seasonLabelZh: string;
  /** 太阳视运动弧线采样（x ∈ [-1, 1] 东-西，altDeg 为高度角） */
  apparentArc: Array<{ hour: number; azimuthDeg: number; altitudeDeg: number }>;
}

export const SOLAR_TERM_PRESETS = [
  { id: "spring", label: "春分 (3月21日)", dayOfYear: 80 },
  { id: "summer", label: "夏至 (6月22日)", dayOfYear: 172 },
  { id: "autumn", label: "秋分 (9月23日)", dayOfYear: 266 },
  { id: "winter", label: "冬至 (12月22日)", dayOfYear: 355 },
] as const;

export const LATITUDE_PRESETS = [
  { label: "北极圈 (66.5°N)", lat: 66.56 },
  { label: "北回归线 (23.4°N)", lat: 23.44 },
  { label: "北京/中纬 (40°N)", lat: 40 },
  { label: "赤道 (0°)", lat: 0 },
  { label: "南回归线 (23.4°S)", lat: -23.44 },
] as const;

/**
 * 依据公转日序（春分 day=80）、黄赤交角与观察者纬度，计算太阳直射点、正午太阳高度角与昼长夜长。
 */
export function computeSolarMetrics(params: {
  dayOfYear: number;
  obliquityDeg: number;
  observerLatDeg: number;
}): SolarPositionMetrics {
  const { dayOfYear, obliquityDeg, observerLatDeg } = params;
  // 春分日序 = 80，公转角 ω = 2π * (day - 80) / 365
  const orbitAngleRad = ((dayOfYear - 80) / 365) * 2 * Math.PI;
  const oblRad = (obliquityDeg * Math.PI) / 180;
  const sinDelta = Math.sin(oblRad) * Math.sin(orbitAngleRad);
  const deltaRad = Math.asin(Math.max(-1, Math.min(1, sinDelta)));
  const solarDeclinationDeg = (deltaRad * 180) / Math.PI;

  const noonAltitudeDeg = Math.max(0, 90 - Math.abs(observerLatDeg - solarDeclinationDeg));

  const latRad = (observerLatDeg * Math.PI) / 180;
  const cosH0 = -Math.tan(latRad) * Math.tan(deltaRad);

  let daylightHours = 12;
  let polarState: "polar-day" | "polar-night" | "normal" = "normal";
  if (cosH0 <= -1) {
    daylightHours = 24;
    polarState = "polar-day";
  } else if (cosH0 >= 1) {
    daylightHours = 0;
    polarState = "polar-night";
  } else {
    const h0Rad = Math.acos(cosH0);
    daylightHours = (2 * ((h0Rad * 180) / Math.PI)) / 15;
  }
  const nightHours = Math.max(0, 24 - daylightHours);

  let seasonLabelZh = "北半球春季";
  if (dayOfYear >= 165 && dayOfYear <= 179) seasonLabelZh = "夏至前后（直射北回归线）";
  else if (dayOfYear >= 348 || dayOfYear <= 5) seasonLabelZh = "冬至前后（直射南回归线）";
  else if (dayOfYear >= 73 && dayOfYear <= 87) seasonLabelZh = "春分前后（全球昼夜平分）";
  else if (dayOfYear >= 259 && dayOfYear <= 273) seasonLabelZh = "秋分前后（全球昼夜平分）";
  else if (solarDeclinationDeg > 0) seasonLabelZh = "北半球夏半年（昼长夜短）";
  else seasonLabelZh = "北半球冬半年（昼短夜长）";

  // 采样 0~24 时太阳视运动高度角
  const apparentArc: Array<{ hour: number; azimuthDeg: number; altitudeDeg: number }> = [];
  for (let hour = 0; hour <= 24; hour += 1) {
    const hourAngleRad = ((hour - 12) * 15 * Math.PI) / 180;
    const sinAlt =
      Math.sin(latRad) * Math.sin(deltaRad) +
      Math.cos(latRad) * Math.cos(deltaRad) * Math.cos(hourAngleRad);
    const altDeg = (Math.asin(Math.max(-1, Math.min(1, sinAlt))) * 180) / Math.PI;
    apparentArc.push({
      hour,
      azimuthDeg: (hour - 12) * 15,
      altitudeDeg: altDeg,
    });
  }

  return {
    solarDeclinationDeg,
    noonAltitudeDeg,
    daylightHours,
    nightHours,
    polarState,
    seasonLabelZh,
    apparentArc,
  };
}

/* ==========================================================================
 * Tab 2：等高线地形图判读与地形剖面图生成器引擎
 * ========================================================================== */

export interface TerrainSpec {
  id: ContourTerrainId;
  label: string;
  featureSummary: string;
  riverHint: string;
}

export const CONTOUR_TERRAIN_SPECS: readonly TerrainSpec[] = [
  {
    id: "peak",
    label: "山峰",
    featureSummary: "等高线闭合，数值由四周向中心递增，中心为局部最高点。",
    riverHint: "呈放射状向四周低处分流。",
  },
  {
    id: "basin",
    label: "盆地",
    featureSummary: "等高线闭合，数值由四周向中心递减，四周高、中间低。",
    riverHint: "呈向心状由四周山坡汇入中心洼地。",
  },
  {
    id: "ridge",
    label: "山脊",
    featureSummary: "等高线向海拔较低处凸出（“凸低为脊”），为分水岭。",
    riverHint: "山脊线为分水岭，不能发育河流，水流向两侧分流。",
  },
  {
    id: "valley",
    label: "山谷",
    featureSummary: "等高线向海拔较高处凸出（“凸高为谷”），易汇水成河。",
    riverHint: "河流沿谷线由高海拔向低海拔流动（与等高线凸向相反）。",
  },
  {
    id: "saddle",
    label: "鞍部",
    featureSummary: "位于两座相邻山峰之间，呈马鞍状相对平缓的低洼通道。",
    riverHint: "常为山区翻越山脊的交通垭口，两侧分别向山谷汇水。",
  },
  {
    id: "cliff",
    label: "陡崖",
    featureSummary: "多条等高线高度密集甚至重合，坡度极陡，相对高度差大。",
    riverHint: "若有水流经陡崖处，极易形成壮观瀑布。",
  },
];

/**
 * 计算归一化地形坐标 (x, y) ∈ [0, 100]² 处的海拔高度（米 m）。
 */
export function evaluateTerrainElevation(terrainId: ContourTerrainId, x: number, y: number): number {
  const dx = (x - 50) / 25;
  const dy = (y - 50) / 25;
  const r2 = dx * dx + dy * dy;

  switch (terrainId) {
    case "peak":
      return 120 + 680 * Math.exp(-0.75 * r2);
    case "basin":
      return 760 - 580 * Math.exp(-0.7 * r2);
    case "ridge": {
      // 沿 x 轴倾斜的高脊：y=50 处最高，向 x 增大方向降低
      const slopeX = (100 - x) * 4.5;
      const ridgeH = 260 * Math.exp(-1.8 * dy * dy);
      return 120 + slopeX + ridgeH;
    }
    case "valley": {
      // 沿 x 轴向下倾斜的深谷：y=50 处最低，向 x 增大方向降低（河流自西向东流）
      const slopeX = (100 - x) * 4.2;
      const valleyDip = 250 * Math.exp(-1.8 * dy * dy);
      return 360 + slopeX - valleyDip;
    }
    case "saddle": {
      // 东西双峰 + 中央鞍部
      const p1 = 620 * Math.exp(-((x - 28) * (x - 28) + (y - 50) * (y - 50)) / 360);
      const p2 = 590 * Math.exp(-((x - 72) * (x - 72) + (y - 50) * (y - 50)) / 360);
      return 140 + p1 + p2;
    }
    case "cliff": {
      // 阶梯状悬崖（x=52 处陡降 380m）
      const cliffDrop = 380 / (1 + Math.exp((x - 52) * 0.45));
      const gentle = 90 * Math.exp(-0.4 * dy * dy);
      return 140 + cliffDrop + gentle;
    }
  }
}

export interface ElevationProfilePoint {
  distKm: number;
  x: number;
  y: number;
  elevationM: number;
}

export interface TerrainProfileResult {
  points: ElevationProfilePoint[];
  minElevationM: number;
  maxElevationM: number;
  relativeHeightM: number;
  horizontalDistKm: number;
  avgSlopeDeg: number;
  maxSlopeDeg: number;
  detectedLandformZh: string;
}

/**
 * 沿剖面线 A(x1,y1) -> B(x2,y2) 采样地形纵剖面并计算相对高度、坡度角与地貌特征。
 * 假定图幅宽 100 单位 = 4.0 km（1 单位 = 40 m）。
 */
export function generateTerrainProfile(params: {
  terrainId: ContourTerrainId;
  pointAX: number;
  pointAY: number;
  pointBX: number;
  pointBY: number;
  samples?: number;
}): TerrainProfileResult {
  const n = Math.max(12, params.samples ?? 40);
  const dx = params.pointBX - params.pointAX;
  const dy = params.pointBY - params.pointAY;
  const horizontalDistM = Math.hypot(dx, dy) * 40;
  const horizontalDistKm = horizontalDistM / 1000;

  const points: ElevationProfilePoint[] = [];
  let minElevationM = Infinity;
  let maxElevationM = -Infinity;
  let maxSlopeDeg = 0;

  for (let i = 0; i <= n; i += 1) {
    const t = i / n;
    const x = params.pointAX + dx * t;
    const y = params.pointAY + dy * t;
    const elevationM = evaluateTerrainElevation(params.terrainId, x, y);
    minElevationM = Math.min(minElevationM, elevationM);
    maxElevationM = Math.max(maxElevationM, elevationM);
    points.push({
      distKm: (horizontalDistKm * i) / n,
      x,
      y,
      elevationM,
    });
    if (i > 0) {
      const segHorizM = Math.max(1, horizontalDistM / n);
      const segDh = Math.abs(elevationM - points[i - 1].elevationM);
      const slopeDeg = (Math.atan2(segDh, segHorizM) * 180) / Math.PI;
      if (slopeDeg > maxSlopeDeg) maxSlopeDeg = slopeDeg;
    }
  }

  const relativeHeightM = maxElevationM - minElevationM;
  const avgSlopeDeg =
    horizontalDistM > 1
      ? (Math.atan2(relativeHeightM, horizontalDistM) * 180) / Math.PI
      : 0;

  const spec = CONTOUR_TERRAIN_SPECS.find((s) => s.id === params.terrainId);
  const detectedLandformZh =
    maxSlopeDeg >= 32
      ? `${spec?.label ?? "地形"}（局部出现陡崖/陡坡，最大坡度 ${maxSlopeDeg.toFixed(1)}°）`
      : `${spec?.label ?? "地形"}（剖面相对高差 ${Math.round(relativeHeightM)} m）`;

  return {
    points,
    minElevationM,
    maxElevationM,
    relativeHeightM,
    horizontalDistKm,
    avgSlopeDeg,
    maxSlopeDeg,
    detectedLandformZh,
  };
}

/* ==========================================================================
 * Tab 3：大气环流（三圈环流）、洋流与板块构造引擎
 * ========================================================================== */

export interface GeoCirculationFeature {
  id: string;
  layer: CirculationLayerMode;
  name: string;
  category: string;
  climateOrLandform: string;
  detail: string;
}

export const CIRCULATION_FEATURES: readonly GeoCirculationFeature[] = [
  // 气压带与风带
  {
    id: "equatorial-low",
    layer: "wind-belts",
    name: "赤道低气压带",
    category: "热力成因 · 上升气流",
    climateOrLandform: "热带雨林气候（全年高温多雨）",
    detail: "赤道受热强烈，空气膨胀上升，水汽凝结形成丰富对流雨。",
  },
  {
    id: "northeast-trade",
    layer: "wind-belts",
    name: "东北信风带",
    category: "低纬环流 · 0°~30°N",
    climateOrLandform: "大陆东岸迎风坡多雨，西岸干燥",
    detail: "由副热带高气压带吹向赤道低气压带，受北半球地转偏向力右偏为东北风。",
  },
  {
    id: "subtropical-high",
    layer: "wind-belts",
    name: "副热带高气压带",
    category: "动力成因 · 下沉气流",
    climateOrLandform: "热带沙漠气候 / 夏季地中海炎热干燥",
    detail: "高空气流在 30° 附近堆积下沉增温，空气干燥少雨，形成回归线沙漠带。",
  },
  {
    id: "westerlies",
    layer: "wind-belts",
    name: "盛行西风带",
    category: "中纬环流 · 30°~60°",
    climateOrLandform: "温带海洋性气候（全年温和湿润）",
    detail: "北半球呈西南风、南半球呈西北风，将暖湿海洋水汽源源不断输送至大陆西岸。",
  },
  {
    id: "subpolar-low",
    layer: "wind-belts",
    name: "副极地低气压带",
    category: "动力成因 · 极锋抬升",
    climateOrLandform: "多锋面气旋与阴雨天气",
    detail: "暖湿西风与干冷极地东风在 60° 附近相遇形成极锋，暖空气被迫抬升。",
  },
  // 世界主要洋流
  {
    id: "kuroshio",
    layer: "ocean-currents",
    name: "日本暖流（黑潮）",
    category: "暖流 · 北太平洋西岸",
    climateOrLandform: "增温增湿，与千岛寒流交汇形成北海道渔场",
    detail: "自低纬流向高纬的强大暖流，使日本及东亚沿海冬季较同纬度偏暖湿。",
  },
  {
    id: "gulf-stream",
    layer: "ocean-currents",
    name: "墨西哥湾暖流与北大西洋暖流",
    category: "暖流 · 大西洋",
    climateOrLandform: "显著增温增湿，造就西欧温带海洋性气候与不冻港",
    detail: "全球最强劲暖流系统，甚至使北极圈内的摩尔曼斯克港终年不冻。",
  },
  {
    id: "peru-current",
    layer: "ocean-currents",
    name: "秘鲁寒流",
    category: "寒流 · 上升补偿流",
    climateOrLandform: "降温减湿（阿塔卡马沙漠），深层营养盐上泛形成秘鲁渔场",
    detail: "东南信风吹拂表层海水离岸，深层冷水上泛带来丰富饵料。",
  },
  {
    id: "west-wind-drift",
    layer: "ocean-currents",
    name: "西风漂流",
    category: "寒流 · 南半球 40°~60°S",
    climateOrLandform: "环绕南极洲自西向东流动，强化南极寒冷气候",
    detail: "受南半球强盛西风驱动，为全球唯一贯通三大洋的环流。",
  },
  // 六大板块与边界
  {
    id: "pacific-ring",
    layer: "plate-tectonics",
    name: "环太平洋消亡边界",
    category: "消亡边界（碰撞俯冲）",
    climateOrLandform: "海沟、岛弧、海岸山脉（日本列岛、安第斯山脉）",
    detail: "太平洋板块向亚欧、美洲等板块俯冲消亡，集中全球约 80% 地震与活火山。",
  },
  {
    id: "himalaya-belt",
    layer: "plate-tectonics",
    name: "地中海—喜马拉雅消亡边界",
    category: "消亡边界（陆陆碰撞）",
    climateOrLandform: "巨大褶皱山系与青藏高原隆起",
    detail: "印度洋板块向北持续俯冲挤压亚欧板块，造就世界屋脊喜马拉雅山脉。",
  },
  {
    id: "mid-atlantic-ridge",
    layer: "plate-tectonics",
    name: "大西洋中脊与东非大裂谷",
    category: "生长边界（张裂扩张）",
    climateOrLandform: "海岭、裂谷与新生海洋（红海、冰岛火山）",
    detail: "地幔岩浆沿张裂带涌出冷却形成新洋壳，板块向两侧扩张。",
  },
];

/**
 * 计算气压带风带随月份的季节南北移动偏移量（度，北移为正，最大约 ±5°~±8°）。
 */
export function computeWindBeltSeasonShiftDeg(month: number): number {
  // 7 月最偏北 (+6°)，1 月最偏南 (-6°)，4/10 月接近 0°
  return Number((6 * Math.sin(((month - 4) / 12) * 2 * Math.PI)).toFixed(1));
}

/* ==========================================================================
 * Tab 4：全球时区、地方时与国际日界线换算引擎
 * ========================================================================== */

export interface WorldCitySpec {
  id: string;
  name: string;
  /** 经度（°），东经为正，西经为负 */
  longitudeDeg: number;
  /** 标准时区偏移（小时，东区为正，西区为负） */
  utcOffsetHours: number;
}

export const WORLD_CITIES: readonly WorldCitySpec[] = [
  { id: "honolulu", name: "檀香山 (西十区)", longitudeDeg: -157.86, utcOffsetHours: -10 },
  { id: "los-angeles", name: "洛杉矶 (西八区)", longitudeDeg: -118.24, utcOffsetHours: -8 },
  { id: "new-york", name: "纽约 (西五区)", longitudeDeg: -74.01, utcOffsetHours: -5 },
  { id: "london", name: "伦敦 (中时区)", longitudeDeg: -0.13, utcOffsetHours: 0 },
  { id: "cairo", name: "开罗 (东二区)", longitudeDeg: 31.24, utcOffsetHours: 2 },
  { id: "dubai", name: "迪拜 (东四区)", longitudeDeg: 55.27, utcOffsetHours: 4 },
  { id: "beijing", name: "北京 (东八区)", longitudeDeg: 116.4, utcOffsetHours: 8 },
  { id: "tokyo", name: "东京 (东九区)", longitudeDeg: 139.69, utcOffsetHours: 9 },
  { id: "sydney", name: "悉尼 (东十区)", longitudeDeg: 151.21, utcOffsetHours: 10 },
  { id: "auckland", name: "奥克兰 (东十二区)", longitudeDeg: 174.76, utcOffsetHours: 12 },
];

export interface CityTimeConversion {
  city: WorldCitySpec;
  zoneTimeStr: string;
  localSolarTimeStr: string;
  dayShift: -1 | 0 | 1;
  dayShiftLabel: string;
  dateStr: string;
}

export interface FlightArrivalResult {
  origin: WorldCitySpec;
  dest: WorldCitySpec;
  departureStr: string;
  arrivalStr: string;
  arrivalDateStr: string;
  dayDelta: number;
  crossesDateline: boolean;
  datelineNote: string;
}

function formatHHMM(totalMinutesMod: number): string {
  const m = ((Math.round(totalMinutesMod) % 1440) + 1440) % 1440;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function addDaysToIsoDate(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map((v) => Number(v));
  const dt = new Date(Date.UTC(y || 2026, (m || 6) - 1, (d || 21) + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/**
 * 以基准城市区时与日期为起点，换算全球主要城市的区时、精确地方时（每经度 4 分钟）与日期变更。
 */
export function convertWorldTimes(params: {
  baseCityId: string;
  baseHour: number;
  baseMinute: number;
  baseDateStr: string;
}): CityTimeConversion[] {
  const baseCity = WORLD_CITIES.find((c) => c.id === params.baseCityId) ?? WORLD_CITIES[6];
  const baseTotalMin = params.baseHour * 60 + params.baseMinute;
  const utcMinutes = baseTotalMin - baseCity.utcOffsetHours * 60;

  return WORLD_CITIES.map((city) => {
    const zoneRawMin = utcMinutes + city.utcOffsetHours * 60;
    const dayShiftRaw = Math.floor(zoneRawMin / 1440);
    const dayShift: -1 | 0 | 1 = dayShiftRaw < 0 ? -1 : dayShiftRaw > 0 ? 1 : 0;
    const localSolarRawMin = utcMinutes + city.longitudeDeg * 4;

    return {
      city,
      zoneTimeStr: formatHHMM(zoneRawMin),
      localSolarTimeStr: formatHHMM(localSolarRawMin),
      dayShift,
      dayShiftLabel: dayShift === 1 ? "次日 (+1天)" : dayShift === -1 ? "前一日 (-1天)" : "当日",
      dateStr: addDaysToIsoDate(params.baseDateStr, dayShift),
    };
  });
}

/**
 * 计算跨时区航班到达时间与是否跨越 180° 国际日界线。
 */
export function computeFlightArrival(params: {
  originCityId: string;
  destCityId: string;
  baseHour: number;
  baseMinute: number;
  baseDateStr: string;
  flightHours: number;
}): FlightArrivalResult {
  const origin = WORLD_CITIES.find((c) => c.id === params.originCityId) ?? WORLD_CITIES[6];
  const dest = WORLD_CITIES.find((c) => c.id === params.destCityId) ?? WORLD_CITIES[2];

  const depMin = params.baseHour * 60 + params.baseMinute;
  const utcDepMin = depMin - origin.utcOffsetHours * 60;
  const utcArrMin = utcDepMin + Math.round(params.flightHours * 60);
  const destArrRawMin = utcArrMin + dest.utcOffsetHours * 60;
  const dayDelta = Math.floor(destArrRawMin / 1440);

  // 经度差大于 180° 时，大圆航线跨越 180° 国际日界线
  const lonDiff = Math.abs(dest.longitudeDeg - origin.longitudeDeg);
  const crossesDateline = lonDiff > 180;
  let datelineNote = "航线未跨越 180° 国际日界线，仅按时区差顺延换算。";
  if (crossesDateline) {
    datelineNote =
      origin.longitudeDeg > 0 && dest.longitudeDeg < 0
        ? "自东十二区侧向东跨越 180° 国际日界线进入西半球，日期减一天！"
        : "自西十二区侧向西跨越 180° 国际日界线进入东半球，日期加一天！";
  }

  return {
    origin,
    dest,
    departureStr: formatHHMM(depMin),
    arrivalStr: formatHHMM(destArrRawMin),
    arrivalDateStr: addDaysToIsoDate(params.baseDateStr, dayDelta),
    dayDelta,
    crossesDateline,
    datelineNote,
  };
}
