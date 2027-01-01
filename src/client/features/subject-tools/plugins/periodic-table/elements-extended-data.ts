/**
 * 1–118 号元素扩展物性数据（第一电离能、常温密度、发现年代）、
 * K12 重点元素同位素表及常见无机/有机化合物数据库。
 */

export interface ElementExtendedProps {
  /** 第一电离能（kJ/mol） */
  firstIonizationKjMol: number | null;
  /** 常温常压密度（g/cm³，气体为 0°C/1atm 下 g/cm³） */
  densityGCm3: number | null;
  /** 发现年代（公元前用负数表示，如 -3000 表示古代已知） */
  discoveryYear: number | null;
}

// [第一电离能 kJ/mol, 密度 g/cm³, 发现年代]
type ExtTuple = readonly [number | null, number | null, number | null];

const RAW_EXTENDED_PROPS: readonly ExtTuple[] = [
  /* 1 H */ [1312.0, 0.00008988, 1766],
  /* 2 He */ [2372.3, 0.0001785, 1868],
  /* 3 Li */ [520.2, 0.534, 1817],
  /* 4 Be */ [899.5, 1.85, 1798],
  /* 5 B */ [800.6, 2.34, 1808],
  /* 6 C */ [1086.5, 2.267, -3750],
  /* 7 N */ [1402.3, 0.0012506, 1772],
  /* 8 O */ [1313.9, 0.001429, 1774],
  /* 9 F */ [1681.0, 0.001696, 1886],
  /* 10 Ne */ [2080.7, 0.0008999, 1898],
  /* 11 Na */ [495.8, 0.971, 1807],
  /* 12 Mg */ [737.7, 1.738, 1755],
  /* 13 Al */ [577.5, 2.698, 1825],
  /* 14 Si */ [786.5, 2.3296, 1824],
  /* 15 P */ [1011.8, 1.82, 1669],
  /* 16 S */ [999.6, 2.067, -2000],
  /* 17 Cl */ [1251.2, 0.003214, 1774],
  /* 18 Ar */ [1520.6, 0.0017837, 1894],
  /* 19 K */ [418.8, 0.862, 1807],
  /* 20 Ca */ [589.8, 1.54, 1808],
  /* 21 Sc */ [633.1, 2.989, 1879],
  /* 22 Ti */ [658.8, 4.54, 1791],
  /* 23 V */ [650.9, 6.11, 1801],
  /* 24 Cr */ [652.9, 7.15, 1797],
  /* 25 Mn */ [717.3, 7.44, 1774],
  /* 26 Fe */ [762.5, 7.874, -5000],
  /* 27 Co */ [760.4, 8.86, 1735],
  /* 28 Ni */ [737.1, 8.912, 1751],
  /* 29 Cu */ [745.5, 8.96, -9000],
  /* 30 Zn */ [906.4, 7.134, 1746],
  /* 31 Ga */ [578.8, 5.907, 1875],
  /* 32 Ge */ [762.0, 5.323, 1886],
  /* 33 As */ [947.0, 5.776, 1250],
  /* 34 Se */ [941.0, 4.809, 1817],
  /* 35 Br */ [1139.9, 3.122, 1826],
  /* 36 Kr */ [1350.8, 0.003733, 1898],
  /* 37 Rb */ [403.0, 1.532, 1861],
  /* 38 Sr */ [549.5, 2.64, 1790],
  /* 39 Y */ [600.0, 4.469, 1794],
  /* 40 Zr */ [640.1, 6.506, 1789],
  /* 41 Nb */ [652.1, 8.57, 1801],
  /* 42 Mo */ [684.3, 10.22, 1778],
  /* 43 Tc */ [702.0, 11.5, 1937],
  /* 44 Ru */ [710.2, 12.37, 1844],
  /* 45 Rh */ [719.7, 12.41, 1803],
  /* 46 Pd */ [804.4, 12.02, 1803],
  /* 47 Ag */ [731.0, 10.501, -5000],
  /* 48 Cd */ [867.8, 8.69, 1817],
  /* 49 In */ [558.3, 7.31, 1863],
  /* 50 Sn */ [708.6, 7.287, -3500],
  /* 51 Sb */ [834.0, 6.685, -3000],
  /* 52 Te */ [869.3, 6.232, 1783],
  /* 53 I */ [1008.4, 4.93, 1811],
  /* 54 Xe */ [1170.4, 0.005887, 1898],
  /* 55 Cs */ [375.7, 1.873, 1860],
  /* 56 Ba */ [502.9, 3.594, 1808],
  /* 57 La */ [538.1, 6.145, 1839],
  /* 58 Ce */ [534.4, 6.77, 1803],
  /* 59 Pr */ [527.0, 6.773, 1885],
  /* 60 Nd */ [533.1, 7.007, 1885],
  /* 61 Pm */ [540.0, 7.26, 1945],
  /* 62 Sm */ [544.5, 7.52, 1879],
  /* 63 Eu */ [547.1, 5.243, 1901],
  /* 64 Gd */ [593.4, 7.895, 1880],
  /* 65 Tb */ [565.8, 8.229, 1843],
  /* 66 Dy */ [573.0, 8.55, 1886],
  /* 67 Ho */ [581.0, 8.795, 1878],
  /* 68 Er */ [589.3, 9.066, 1843],
  /* 69 Tm */ [596.7, 9.321, 1879],
  /* 70 Yb */ [603.4, 6.965, 1878],
  /* 71 Lu */ [523.5, 9.84, 1907],
  /* 72 Hf */ [658.5, 13.31, 1923],
  /* 73 Ta */ [761.0, 16.654, 1802],
  /* 74 W */ [770.0, 19.25, 1783],
  /* 75 Re */ [760.0, 21.02, 1925],
  /* 76 Os */ [840.0, 22.59, 1803],
  /* 77 Ir */ [880.0, 22.56, 1803],
  /* 78 Pt */ [870.0, 21.46, 1735],
  /* 79 Au */ [890.1, 19.282, -6000],
  /* 80 Hg */ [1007.1, 13.5336, -2000],
  /* 81 Tl */ [589.4, 11.85, 1861],
  /* 82 Pb */ [715.6, 11.342, -7000],
  /* 83 Bi */ [703.0, 9.807, 1753],
  /* 84 Po */ [812.1, 9.32, 1898],
  /* 85 At */ [899.0, 7.0, 1940],
  /* 86 Rn */ [1037.0, 0.00973, 1900],
  /* 87 Fr */ [380.0, 1.87, 1939],
  /* 88 Ra */ [509.3, 5.5, 1898],
  /* 89 Ac */ [499.0, 10.07, 1899],
  /* 90 Th */ [587.0, 11.72, 1829],
  /* 91 Pa */ [568.0, 15.37, 1913],
  /* 92 U */ [597.6, 18.95, 1789],
  /* 93 Np */ [604.5, 20.45, 1940],
  /* 94 Pu */ [584.7, 19.84, 1940],
  /* 95 Am */ [578.0, 13.69, 1944],
  /* 96 Cm */ [581.0, 13.51, 1944],
  /* 97 Bk */ [601.0, 14.79, 1949],
  /* 98 Cf */ [608.0, 15.1, 1950],
  /* 99 Es */ [619.0, 8.84, 1952],
  /* 100 Fm */ [627.0, null, 1952],
  /* 101 Md */ [635.0, null, 1955],
  /* 102 No */ [642.0, null, 1958],
  /* 103 Lr */ [470.0, null, 1961],
  /* 104 Rf */ [580.0, 23.2, 1969],
  /* 105 Db */ [665.0, 29.3, 1970],
  /* 106 Sg */ [757.0, 35.0, 1974],
  /* 107 Bh */ [740.0, 37.1, 1981],
  /* 108 Hs */ [730.0, 40.7, 1984],
  /* 109 Mt */ [800.0, 37.4, 1982],
  /* 110 Ds */ [960.0, 34.8, 1994],
  /* 111 Rg */ [1020.0, 28.7, 1994],
  /* 112 Cn */ [1155.0, 23.7, 1996],
  /* 113 Nh */ [704.9, 16.0, 2003],
  /* 114 Fl */ [823.9, 14.0, 1998],
  /* 115 Mc */ [538.4, 13.5, 2003],
  /* 116 Lv */ [723.6, 12.9, 2000],
  /* 117 Ts */ [742.9, 7.2, 2010],
  /* 118 Og */ [860.0, 5.0, 2002],
];

export const ELEMENT_EXTENDED_PROPS: readonly ElementExtendedProps[] =
  RAW_EXTENDED_PROPS.map(([firstIonizationKjMol, densityGCm3, discoveryYear]) => ({
    firstIonizationKjMol,
    densityGCm3,
    discoveryYear,
  }));

/* ==========================================================================
 * 同位素数据库（K12 核心及常见元素）
 * ========================================================================== */

export interface ElementIsotopeInfo {
  massNumber: number;
  notation: string;
  isStable: boolean;
  abundanceOrHalfLife: string;
  decayMode: string;
  applicationZh: string;
}

export const ELEMENT_ISOTOPES_MAP: Readonly<Record<string, readonly ElementIsotopeInfo[]>> = {
  H: [
    { massNumber: 1, notation: "¹H（氕）", isStable: true, abundanceOrHalfLife: "99.9885%", decayMode: "稳定", applicationZh: "普通水与有机物主要组成，核磁共振（¹H-NMR）核心核素" },
    { massNumber: 2, notation: "²H / D（氘）", isStable: true, abundanceOrHalfLife: "0.0115%", decayMode: "稳定", applicationZh: "重水（D₂O）核反应堆慢化剂、可控核聚变燃料" },
    { massNumber: 3, notation: "³H / T（氚）", isStable: false, abundanceOrHalfLife: "12.32 年", decayMode: "β⁻ 衰变", applicationZh: "D-T 核聚变燃料、自发光夜光管与生物示踪剂" },
  ],
  He: [
    { massNumber: 3, notation: "³He", isStable: true, abundanceOrHalfLife: "0.000137%", decayMode: "稳定", applicationZh: "极低温稀释制冷机、中子探测器及未来无中子核聚变研究" },
    { massNumber: 4, notation: "⁴He（α粒子）", isStable: true, abundanceOrHalfLife: "99.99986%", decayMode: "稳定", applicationZh: "液氦超导冷却、探空气球、放射性 α 衰变产物" },
  ],
  Li: [
    { massNumber: 6, notation: "⁶Li", isStable: true, abundanceOrHalfLife: "7.59%", decayMode: "稳定", applicationZh: "核聚变产氚增殖包层材料、热中子吸收" },
    { massNumber: 7, notation: "⁷Li", isStable: true, abundanceOrHalfLife: "92.41%", decayMode: "稳定", applicationZh: "锂离子电池正极材料、压水堆冷却剂 pH 调节" },
  ],
  C: [
    { massNumber: 12, notation: "¹²C", isStable: true, abundanceOrHalfLife: "98.93%", decayMode: "稳定", applicationZh: "相对原子质量基准核素（定义 ¹²C 质量为 12 u）" },
    { massNumber: 13, notation: "¹³C", isStable: true, abundanceOrHalfLife: "1.07%", decayMode: "稳定", applicationZh: "¹³C-尿素呼气试验检测幽门螺杆菌、有机结构 NMR 分析" },
    { massNumber: 14, notation: "¹⁴C", isStable: false, abundanceOrHalfLife: "5730 年", decayMode: "β⁻ 衰变", applicationZh: "考古文物与古生物化石放射性碳年代测定" },
  ],
  N: [
    { massNumber: 14, notation: "¹⁴N", isStable: true, abundanceOrHalfLife: "99.636%", decayMode: "稳定", applicationZh: "大气主要成分，吸收宇宙射线中子生成 ¹⁴C" },
    { massNumber: 15, notation: "¹⁵N", isStable: true, abundanceOrHalfLife: "0.364%", decayMode: "稳定", applicationZh: "DNA 半保留复制验证实验（梅塞尔森-斯塔尔实验）稳定同位素标记" },
  ],
  O: [
    { massNumber: 16, notation: "¹⁶O", isStable: true, abundanceOrHalfLife: "99.757%", decayMode: "稳定", applicationZh: "自然界最主要氧核素，呼吸与燃烧反应核心" },
    { massNumber: 17, notation: "¹⁷O", isStable: true, abundanceOrHalfLife: "0.038%", decayMode: "稳定", applicationZh: "氧化反应机理 NMR 示踪研究" },
    { massNumber: 18, notation: "¹⁸O", isStable: true, abundanceOrHalfLife: "0.205%", decayMode: "稳定", applicationZh: "光合作用 O₂ 来源验证（鲁宾-卡门实验）与古气候冰芯测温" },
  ],
  F: [
    { massNumber: 18, notation: "¹⁸F", isStable: false, abundanceOrHalfLife: "109.77 分钟", decayMode: "β⁺ 衰变", applicationZh: "医学 PET-CT 肿瘤显像示踪剂（¹⁸F-FDG）" },
    { massNumber: 19, notation: "¹⁹F", isStable: true, abundanceOrHalfLife: "100%", decayMode: "稳定", applicationZh: "自然界唯一稳定氟同位素，用于 ¹⁹F-NMR 药物分析" },
  ],
  Na: [
    { massNumber: 23, notation: "²³Na", isStable: true, abundanceOrHalfLife: "100%", decayMode: "稳定", applicationZh: "自然界唯一稳定钠同位素，高压钠灯与快堆液钠冷却剂" },
    { massNumber: 24, notation: "²⁴Na", isStable: false, abundanceOrHalfLife: "14.96 小时", decayMode: "β⁻ 衰变", applicationZh: "工业管道渗漏检测与血液循环示踪" },
  ],
  Mg: [
    { massNumber: 24, notation: "²⁴Mg", isStable: true, abundanceOrHalfLife: "78.99%", decayMode: "稳定", applicationZh: "轻质镁合金与叶绿素分子中心原子" },
    { massNumber: 25, notation: "²⁵Mg", isStable: true, abundanceOrHalfLife: "10.00%", decayMode: "稳定", applicationZh: "生物酶催化机制 NMR 研究" },
    { massNumber: 26, notation: "²⁶Mg", isStable: true, abundanceOrHalfLife: "11.01%", decayMode: "稳定", applicationZh: "太阳系早期陨石年代测定（²⁶Al→²⁶Mg 衰变链）" },
  ],
  Al: [
    { massNumber: 26, notation: "²⁶Al", isStable: false, abundanceOrHalfLife: "71.7 万年", decayMode: "β⁺ / 电子俘获", applicationZh: "星际介质伽马射线天文观测与陨石暴露年代测定" },
    { massNumber: 27, notation: "²⁷Al", isStable: true, abundanceOrHalfLife: "100%", decayMode: "稳定", applicationZh: "自然界唯一稳定铝同位素，航空铝合金与导线材料" },
  ],
  Si: [
    { massNumber: 28, notation: "²⁸Si", isStable: true, abundanceOrHalfLife: "92.22%", decayMode: "稳定", applicationZh: "超纯单晶硅球（阿伏伽德罗项目）与集成电路芯片" },
    { massNumber: 29, notation: "²⁹Si", isStable: true, abundanceOrHalfLife: "4.68%", decayMode: "稳定", applicationZh: "硅酸盐矿物与玻璃结构固体核磁共振分析" },
    { massNumber: 30, notation: "³⁰Si", isStable: true, abundanceOrHalfLife: "3.09%", decayMode: "稳定", applicationZh: "中子嬗变掺杂制取均匀 N 型硅半导体" },
  ],
  P: [
    { massNumber: 31, notation: "³¹P", isStable: true, abundanceOrHalfLife: "100%", decayMode: "稳定", applicationZh: "DNA/ATP 骨架元素，³¹P-NMR 用于生物能量代谢研究" },
    { massNumber: 32, notation: "³²P", isStable: false, abundanceOrHalfLife: "14.26 天", decayMode: "β⁻ 衰变", applicationZh: "赫尔希-蔡斯噬菌体侵染细菌实验（标记 DNA）" },
  ],
  S: [
    { massNumber: 32, notation: "³²S", isStable: true, abundanceOrHalfLife: "94.99%", decayMode: "稳定", applicationZh: "工业硫酸与蛋白质二硫键核心成分" },
    { massNumber: 34, notation: "³⁴S", isStable: true, abundanceOrHalfLife: "4.25%", decayMode: "稳定", applicationZh: "矿床成因与大气酸雨来源同位素溯源" },
    { massNumber: 35, notation: "³⁵S", isStable: false, abundanceOrHalfLife: "87.37 天", decayMode: "β⁻ 衰变", applicationZh: "赫尔希-蔡斯噬菌体侵染细菌实验（标记蛋白质外壳）" },
  ],
  Cl: [
    { massNumber: 35, notation: "³⁵Cl", isStable: true, abundanceOrHalfLife: "75.76%", decayMode: "稳定", applicationZh: "决定氯相对原子质量约为 35.45（约 3:1 丰度比经典考题）" },
    { massNumber: 37, notation: "³⁷Cl", isStable: true, abundanceOrHalfLife: "24.24%", decayMode: "稳定", applicationZh: "太阳中微子探测实验（霍姆斯泰克实验）靶核" },
  ],
  K: [
    { massNumber: 39, notation: "³⁹K", isStable: true, abundanceOrHalfLife: "93.26%", decayMode: "稳定", applicationZh: "农作物钾肥与人体神经电位维持" },
    { massNumber: 40, notation: "⁴⁰K", isStable: false, abundanceOrHalfLife: "12.48 亿年", decayMode: "β⁻ / 电子俘获", applicationZh: "地质岩石钾-氩（K-Ar）测年法，香蕉中含微量天然 ⁴⁰K" },
    { massNumber: 41, notation: "⁴¹K", isStable: true, abundanceOrHalfLife: "6.73%", decayMode: "稳定", applicationZh: "植物钾离子吸收动力学稳定同位素示踪" },
  ],
  Ca: [
    { massNumber: 40, notation: "⁴⁰Ca", isStable: true, abundanceOrHalfLife: "96.94%", decayMode: "稳定", applicationZh: "双幻数原子核，骨骼牙齿与石灰石主要钙同位素" },
    { massNumber: 44, notation: "⁴⁴Ca", isStable: true, abundanceOrHalfLife: "2.09%", decayMode: "稳定", applicationZh: "人体骨质疏松与钙吸收代谢示踪" },
  ],
  Fe: [
    { massNumber: 54, notation: "⁵⁴Fe", isStable: true, abundanceOrHalfLife: "5.845%", decayMode: "稳定", applicationZh: "钢铁冶金与天体核合成研究" },
    { massNumber: 56, notation: "⁵⁶Fe", isStable: true, abundanceOrHalfLife: "91.75%", decayMode: "稳定", applicationZh: "比结合能最高的原子核之一，恒星核聚变终点" },
    { massNumber: 57, notation: "⁵⁷Fe", isStable: true, abundanceOrHalfLife: "2.119%", decayMode: "稳定", applicationZh: "穆斯堡尔谱学研究铁氧化态与磁性结构" },
  ],
  Co: [
    { massNumber: 59, notation: "⁵⁹Co", isStable: true, abundanceOrHalfLife: "100%", decayMode: "稳定", applicationZh: "自然界唯一稳定钴同位素，锂电正极与高温合金" },
    { massNumber: 60, notation: "⁶⁰Co", isStable: false, abundanceOrHalfLife: "5.27 年", decayMode: "β⁻ + γ 衰变", applicationZh: "医疗 γ 刀放疗、医疗器械辐照灭菌与食品保鲜" },
  ],
  Cu: [
    { massNumber: 63, notation: "⁶³Cu", isStable: true, abundanceOrHalfLife: "69.15%", decayMode: "稳定", applicationZh: "导电铜线与精密合金，常用于同位素平均原子质量计算题" },
    { massNumber: 65, notation: "⁶⁵Cu", isStable: true, abundanceOrHalfLife: "30.85%", decayMode: "稳定", applicationZh: "铜矿溯源与人体铜代谢示踪" },
  ],
  Zn: [
    { massNumber: 64, notation: "⁶⁴Zn", isStable: true, abundanceOrHalfLife: "49.17%", decayMode: "稳定", applicationZh: "压水堆一回路防腐蚀添加剂与热镀锌" },
    { massNumber: 66, notation: "⁶⁶Zn", isStable: true, abundanceOrHalfLife: "27.73%", decayMode: "稳定", applicationZh: "生物酶活性中心锌同位素研究" },
  ],
  Br: [
    { massNumber: 79, notation: "⁷⁹Br", isStable: true, abundanceOrHalfLife: "50.69%", decayMode: "稳定", applicationZh: "质谱分析中产生标志性 1:1 双峰（M 与 M+2）" },
    { massNumber: 81, notation: "⁸¹Br", isStable: true, abundanceOrHalfLife: "49.31%", decayMode: "稳定", applicationZh: "溴化物阻燃剂与有机溴代物质谱鉴定" },
  ],
  Ag: [
    { massNumber: 107, notation: "¹⁰⁷Ag", isStable: true, abundanceOrHalfLife: "51.84%", decayMode: "稳定", applicationZh: "导电银浆、卤化银感光材料与抗菌敷料" },
    { massNumber: 109, notation: "¹⁰⁹Ag", isStable: true, abundanceOrHalfLife: "48.16%", decayMode: "稳定", applicationZh: "古代银币矿源考古与核反应堆控制棒" },
  ],
  I: [
    { massNumber: 127, notation: "¹²⁷I", isStable: true, abundanceOrHalfLife: "100%", decayMode: "稳定", applicationZh: "人体甲状腺激素必需稳定碘同位素" },
    { massNumber: 131, notation: "¹³¹I", isStable: false, abundanceOrHalfLife: "8.02 天", decayMode: "β⁻ + γ 衰变", applicationZh: "核医学治疗甲亢与甲状腺癌" },
  ],
  Cs: [
    { massNumber: 133, notation: "¹³³Cs", isStable: true, abundanceOrHalfLife: "100%", decayMode: "稳定", applicationZh: "铯原子钟定义国际单位制「秒」（9,192,631,770 次跃迁）" },
    { massNumber: 137, notation: "¹³⁷Cs", isStable: false, abundanceOrHalfLife: "30.17 年", decayMode: "β⁻ + γ 衰变", applicationZh: "工业料位计、辐照育种与核事故环境监测指标核素" },
  ],
  Au: [
    { massNumber: 197, notation: "¹⁹⁷Au", isStable: true, abundanceOrHalfLife: "100%", decayMode: "稳定", applicationZh: "卢瑟福 α 粒子散射金箔实验靶核，唯一天然稳定金同位素" },
    { massNumber: 198, notation: "¹⁹⁸Au", isStable: false, abundanceOrHalfLife: "2.69 天", decayMode: "β⁻ 衰变", applicationZh: "近距离肿瘤放射治疗与河流泥沙运移示踪" },
  ],
  Pb: [
    { massNumber: 206, notation: "²⁰⁶Pb", isStable: true, abundanceOrHalfLife: "24.1%", decayMode: "稳定", applicationZh: "²³⁸U 衰变链最终稳定产物，用于地质铀-铅定年" },
    { massNumber: 207, notation: "²⁰⁷Pb", isStable: true, abundanceOrHalfLife: "22.1%", decayMode: "稳定", applicationZh: "²³⁵U 衰变链最终稳定产物，用于测定地球年龄（约 45.5 亿年）" },
    { massNumber: 208, notation: "²⁰⁸Pb", isStable: true, abundanceOrHalfLife: "52.4%", decayMode: "稳定", applicationZh: "已知最重的稳定双幻数原子核（²³²Th 衰变终点）" },
  ],
  Ra: [
    { massNumber: 223, notation: "²²³Ra", isStable: false, abundanceOrHalfLife: "11.43 天", decayMode: "α 衰变", applicationZh: "靶向骨转移癌 α 粒子放射治疗药物" },
    { massNumber: 226, notation: "²²⁶Ra", isStable: false, abundanceOrHalfLife: "1600 年", decayMode: "α 衰变", applicationZh: "居里夫妇提纯发现的经典放射性核素" },
  ],
  U: [
    { massNumber: 235, notation: "²³⁵U", isStable: false, abundanceOrHalfLife: "7.04 亿年", decayMode: "α 衰变 / 核裂变", applicationZh: "天然易裂变核燃料（天然丰度约 0.72%），核电站链式反应核心" },
    { massNumber: 238, notation: "²³⁸U", isStable: false, abundanceOrHalfLife: "44.68 亿年", decayMode: "α 衰变", applicationZh: "天然丰度 99.27%，快中子增殖堆转化为 ²³⁹Pu 及地质定年" },
  ],
  Pu: [
    { massNumber: 238, notation: "²³⁸Pu", isStable: false, abundanceOrHalfLife: "87.7 年", decayMode: "α 衰变", applicationZh: "深空探测器（旅行者号、好奇号/毅力号火星车）核电池热源" },
    { massNumber: 239, notation: "²³⁹Pu", isStable: false, abundanceOrHalfLife: "24110 年", decayMode: "α 衰变 / 核裂变", applicationZh: "快中子增殖反应堆与 MOX 混合氧化物核燃料" },
  ],
};

/**
 * 获取指定元素的同位素列表；若未在精编表中，则根据原子序数与相对原子质量生成科学兜底同位素。
 */
export function getElementIsotopes(
  symbol: string,
  atomicNumber: number,
  atomicMassValue: number,
  nameZh: string,
): readonly ElementIsotopeInfo[] {
  const curated = ELEMENT_ISOTOPES_MAP[symbol];
  if (curated && curated.length > 0) return curated;

  const mainMass = Math.max(atomicNumber * 2, Math.round(atomicMassValue));
  const isRadioactive = atomicNumber === 43 || atomicNumber === 61 || atomicNumber >= 84;

  if (isRadioactive) {
    return [
      {
        massNumber: mainMass,
        notation: `${mainMass}${symbol}`,
        isStable: false,
        abundanceOrHalfLife: atomicNumber >= 104 ? "毫秒～秒级" : "人工/天然放射性",
        decayMode: atomicNumber >= 84 ? "α 衰变 / 自发裂变" : "β⁻ / 电子俘获",
        applicationZh: `${nameZh}最主要或最长寿放射性核素，用于核物理与放射化学研究`,
      },
      {
        massNumber: mainMass - 1,
        notation: `${mainMass - 1}${symbol}`,
        isStable: false,
        abundanceOrHalfLife: "短寿命放射性",
        decayMode: "α / β 衰变",
        applicationZh: `加速器核反应合成的相邻质量数同位素`,
      },
    ];
  }

  return [
    {
      massNumber: mainMass,
      notation: `${mainMass}${symbol}`,
      isStable: true,
      abundanceOrHalfLife: "主要天然稳定同位素",
      decayMode: "稳定",
      applicationZh: `构成自然界${nameZh}单质及其化合物的核心核素`,
    },
    {
      massNumber: mainMass + 1,
      notation: `${mainMass + 1}${symbol}`,
      isStable: true,
      abundanceOrHalfLife: "次要稳定/长寿同位素",
      decayMode: "稳定或弱放射性",
      applicationZh: `同位素地质溯源与精密质谱分析参考核素`,
    },
  ];
}

/* ==========================================================================
 * K12 常见化合物数据库（化合物组合器）
 * ========================================================================== */

export interface K12CompoundInfo {
  formula: string;
  nameZh: string;
  elements: readonly string[];
  categoryZh: string;
  stateZh: string;
  reactionZh: string;
  applicationZh: string;
}

export const K12_COMPOUNDS: readonly K12CompoundInfo[] = [
  { formula: "H2O", nameZh: "水", elements: ["H", "O"], categoryZh: "氧化物", stateZh: "无色液体", reactionZh: "2H₂O =通电= 2H₂↑ + O₂↑", applicationZh: "生命之源、最常用极性溶剂" },
  { formula: "H2O2", nameZh: "过氧化氢（双氧水）", elements: ["H", "O"], categoryZh: "过氧化物", stateZh: "无色液体", reactionZh: "2H₂O₂ =MnO₂= 2H₂O + O₂↑", applicationZh: "实验室绿色制氧、医用伤口消毒与漂白剂" },
  { formula: "HCl", nameZh: "氯化氢 / 盐酸", elements: ["H", "Cl"], categoryZh: "强酸", stateZh: "刺激性气体 / 无色溶液", reactionZh: "HCl + NaOH = NaCl + H₂O", applicationZh: "金属除锈、胃液助消化与重要化工原料" },
  { formula: "H2SO4", nameZh: "硫酸", elements: ["H", "S", "O"], categoryZh: "强酸", stateZh: "无色油状液体", reactionZh: "Zn + H₂SO₄(稀) = ZnSO₄ + H₂↑", applicationZh: "化肥生产、铅酸蓄电池电解液、浓硫酸作干燥剂" },
  { formula: "HNO3", nameZh: "硝酸", elements: ["H", "N", "O"], categoryZh: "强氧化性酸", stateZh: "无色挥发性液体", reactionZh: "Cu + 4HNO₃(浓) = Cu(NO₃)₂ + 2NO₂↑ + 2H₂O", applicationZh: "制造氮肥、炸药、染料与金属蚀刻" },
  { formula: "H2CO3", nameZh: "碳酸", elements: ["H", "C", "O"], categoryZh: "二元弱酸", stateZh: "水溶液（不稳定）", reactionZh: "H₂CO₃ ⇌ H₂O + CO₂↑", applicationZh: "碳酸饮料、溶洞喀斯特地貌形成机制" },
  { formula: "H3PO4", nameZh: "磷酸", elements: ["H", "P", "O"], categoryZh: "中强酸", stateZh: "无色粘稠液体/晶体", reactionZh: "H₃PO₄ + 3NaOH = Na₃PO₄ + 3H₂O", applicationZh: "磷肥生产、金属防锈磷化与饮料酸味剂" },
  { formula: "NH3", nameZh: "氨气", elements: ["N", "H"], categoryZh: "碱性气体/氢化物", stateZh: "无色刺激性气体", reactionZh: "N₂ + 3H₂ ⇌ 2NH₃（高温高压催化）", applicationZh: "制造氮肥、硝酸与工业液氨制冷剂" },
  { formula: "NaOH", nameZh: "氢氧化钠（烧碱/火碱）", elements: ["Na", "O", "H"], categoryZh: "强碱", stateZh: "白色易潮解固体", reactionZh: "2NaOH + CO₂ = Na₂CO₃ + H₂O", applicationZh: "制肥皂（皂化反应）、造纸、印染与实验室吸收酸性气体" },
  { formula: "KOH", nameZh: "氢氧化钾", elements: ["K", "O", "H"], categoryZh: "强碱", stateZh: "白色固体", reactionZh: "KOH + HCl = KCl + H₂O", applicationZh: "碱性电池电解液、钾盐制备与吸收 CO₂" },
  { formula: "Ca(OH)2", nameZh: "氢氧化钙（熟石灰）", elements: ["Ca", "O", "H"], categoryZh: "强碱（微溶）", stateZh: "白色粉末", reactionZh: "Ca(OH)₂ + CO₂ = CaCO₃↓ + H₂O", applicationZh: "澄清石灰水检验 CO₂、改良酸性土壤与波尔多液" },
  { formula: "Ba(OH)2", nameZh: "氢氧化钡", elements: ["Ba", "O", "H"], categoryZh: "强碱", stateZh: "白色晶体", reactionZh: "Ba(OH)₂ + H₂SO₄ = BaSO₄↓ + 2H₂O", applicationZh: "定量滴定与演示吸热反应（与 NH₄Cl 混合）" },
  { formula: "NaCl", nameZh: "氯化钠（食盐）", elements: ["Na", "Cl"], categoryZh: "盐", stateZh: "白色立方晶体", reactionZh: "2NaCl + 2H₂O =通电= 2NaOH + H₂↑ + Cl₂↑", applicationZh: "日常调味、0.9% 生理盐水、氯碱工业原料" },
  { formula: "Na2CO3", nameZh: "碳酸钠（纯碱/苏打）", elements: ["Na", "C", "O"], categoryZh: "正盐（水溶液呈碱性）", stateZh: "白色粉末", reactionZh: "Na₂CO₃ + 2HCl = 2NaCl + H₂O + CO₂↑", applicationZh: "玻璃制造、纺织洗涤、侯氏制碱法核心产品" },
  { formula: "NaHCO3", nameZh: "碳酸氢钠（小苏打）", elements: ["Na", "H", "C", "O"], categoryZh: "酸式盐", stateZh: "白色细小晶体", reactionZh: "2NaHCO₃ =△= Na₂CO₃ + H₂O + CO₂↑", applicationZh: "烘焙发酵粉、治疗胃酸过多与泡沫灭火器" },
  { formula: "Na2SO4", nameZh: "硫酸钠（芒硝）", elements: ["Na", "S", "O"], categoryZh: "盐", stateZh: "白色晶体", reactionZh: "Na₂SO₄ + BaCl₂ = BaSO₄↓ + 2NaCl", applicationZh: "造纸、玻璃与合成洗涤剂填充料" },
  { formula: "Na2O2", nameZh: "过氧化钠", elements: ["Na", "O"], categoryZh: "过氧化物", stateZh: "淡黄色固体", reactionZh: "2Na₂O₂ + 2CO₂ = 2Na₂CO₃ + O₂", applicationZh: "潜水艇与呼吸面具供氧剂、强氧化漂白剂" },
  { formula: "NaClO", nameZh: "次氯酸钠", elements: ["Na", "Cl", "O"], categoryZh: "含氧酸盐", stateZh: "水溶液（84消毒液主成分）", reactionZh: "NaClO + CO₂ + H₂O = NaHCO₃ + HClO", applicationZh: "家用 84 消毒液与织物漂白（严禁与洁厕灵混用）" },
  { formula: "CaCO3", nameZh: "碳酸钙（石灰石/大理石）", elements: ["Ca", "C", "O"], categoryZh: "难溶盐", stateZh: "白色固体", reactionZh: "CaCO₃ =高温= CaO + CO₂↑", applicationZh: "实验室制 CO₂、建筑材料、补钙剂与工业炼铁造渣" },
  { formula: "CaO", nameZh: "氧化钙（生石灰）", elements: ["Ca", "O"], categoryZh: "碱性氧化物", stateZh: "白色块状固体", reactionZh: "CaO + H₂O = Ca(OH)₂（剧烈放热）", applicationZh: "食品干燥剂、自热食品发热包与建筑石灰砂浆" },
  { formula: "CaCl2", nameZh: "氯化钙", elements: ["Ca", "Cl"], categoryZh: "盐", stateZh: "白色多孔固体", reactionZh: "CaCl₂ + Na₂CO₃ = CaCO₃↓ + 2NaCl", applicationZh: "中性干燥剂、冬季道路融雪剂" },
  { formula: "CuSO4", nameZh: "硫酸铜（无水/胆矾）", elements: ["Cu", "S", "O"], categoryZh: "重金属盐", stateZh: "白色粉末（遇水变蓝）", reactionZh: "Fe + CuSO₄ = FeSO₄ + Cu", applicationZh: "无水 CuSO₄ 检验水分、湿法炼铜与配制波尔多液" },
  { formula: "CuO", nameZh: "氧化铜", elements: ["Cu", "O"], categoryZh: "碱性氧化物", stateZh: "黑色粉末", reactionZh: "H₂ + CuO =△= Cu + H₂O", applicationZh: "验证 H₂/C/CO 还原性、催化剂与陶瓷着色剂" },
  { formula: "Cu(OH)2", nameZh: "氢氧化铜", elements: ["Cu", "O", "H"], categoryZh: "难溶弱碱", stateZh: "蓝色絮状沉淀", reactionZh: "Cu(OH)₂ =△= CuO + H₂O", applicationZh: "新制 Cu(OH)₂ 悬浊液加热检验醛基/葡萄糖（生成砖红色 Cu₂O）" },
  { formula: "Fe2O3", nameZh: "氧化铁（铁红/铁锈主成分）", elements: ["Fe", "O"], categoryZh: "碱性氧化物", stateZh: "红棕色粉末", reactionZh: "Fe₂O₃ + 3CO =高温= 2Fe + 3CO₂", applicationZh: "高炉炼铁原料（赤铁矿）、铝热反应焊轨与红棕色颜料" },
  { formula: "Fe3O4", nameZh: "四氧化三铁（磁性氧化铁）", elements: ["Fe", "O"], categoryZh: "复杂氧化物", stateZh: "黑色有磁性晶体", reactionZh: "3Fe + 2O₂ =点燃= Fe₃O₄", applicationZh: "磁铁矿炼铁原料、磁性记录材料与墨粉" },
  { formula: "FeCl3", nameZh: "氯化铁", elements: ["Fe", "Cl"], categoryZh: "盐（强氧化性）", stateZh: "棕黄色溶液/黑棕色固体", reactionZh: "2FeCl₃ + Cu = 2FeCl₂ + CuCl₂", applicationZh: "蚀刻铜印刷电路板、净水絮凝剂（水解生成氢氧化铁胶体）" },
  { formula: "Al2O3", nameZh: "氧化铝（刚玉）", elements: ["Al", "O"], categoryZh: "两性氧化物", stateZh: "白色高熔点固体", reactionZh: "2Al₂O₃(熔融) =通电/冰晶石= 4Al + 3O₂↑", applicationZh: "电解炼铝原料、耐火坩埚与人造红/蓝宝石" },
  { formula: "Al(OH)3", nameZh: "氢氧化铝", elements: ["Al", "O", "H"], categoryZh: "两性氢氧化物", stateZh: "白色胶状沉淀", reactionZh: "Al(OH)₃ + NaOH = NaAlO₂ + 2H₂O", applicationZh: "胃酸中和药物、明矾净水吸附悬浮物与阻燃剂" },
  { formula: "MgO", nameZh: "氧化镁", elements: ["Mg", "O"], categoryZh: "碱性氧化物", stateZh: "白色高熔点固体", reactionZh: "2Mg + O₂ =点燃= 2MgO", applicationZh: "耐高温耐火砖、冶炼炉衬里与抗酸药" },
  { formula: "KMnO4", nameZh: "高锰酸钾", elements: ["K", "Mn", "O"], categoryZh: "强氧化剂盐", stateZh: "暗紫色晶体", reactionZh: "2KMnO₄ =△= K₂MnO₄ + MnO₂ + O₂↑", applicationZh: "实验室加热制氧气、氧化还原滴定与稀溶液杀菌消毒" },
  { formula: "K2Cr2O7", nameZh: "重铬酸钾", elements: ["K", "Cr", "O"], categoryZh: "强氧化剂盐", stateZh: "橙红色晶体", reactionZh: "酸性条件下氧化乙醇由橙色变为绿色 Cr³⁺", applicationZh: "呼气酒精检测原理演示与经典氧化还原试剂" },
  { formula: "KClO3", nameZh: "氯酸钾", elements: ["K", "Cl", "O"], categoryZh: "含氧酸盐", stateZh: "白色晶体", reactionZh: "2KClO₃ =MnO₂/△= 2KCl + 3O₂↑", applicationZh: "实验室催化加热制氧气、火柴头氧化剂" },
  { formula: "MnO2", nameZh: "二氧化锰", elements: ["Mn", "O"], categoryZh: "氧化物/催化剂", stateZh: "黑色粉末", reactionZh: "MnO₂ + 4HCl(浓) =△= MnCl₂ + Cl₂↑ + 2H₂O", applicationZh: "H₂O₂/KClO₃ 制氧催化剂、干电池正极去极化剂" },
  { formula: "AgNO3", nameZh: "硝酸银", elements: ["Ag", "N", "O"], categoryZh: "可溶银盐", stateZh: "无色晶体（避光保存）", reactionZh: "AgNO₃ + NaCl = AgCl↓ + NaNO₃", applicationZh: "检验卤素离子（Cl⁻/Br⁻/I⁻）与配制银氨溶液检验醛基" },
  { formula: "AgCl", nameZh: "氯化银", elements: ["Ag", "Cl"], categoryZh: "难溶盐", stateZh: "白色沉淀（不溶于稀硝酸）", reactionZh: "2AgCl =光照= 2Ag + Cl₂↑", applicationZh: "定性/定量检验 Cl⁻、变色太阳镜光致变色材料" },
  { formula: "BaSO4", nameZh: "硫酸钡", elements: ["Ba", "S", "O"], categoryZh: "难溶盐", stateZh: "白色沉淀（不溶于酸）", reactionZh: "Ba²⁺ + SO₄²⁻ = BaSO₄↓", applicationZh: "医院消化道 X 射线造影「钡餐」、检验 SO₄²⁻" },
  { formula: "CO2", nameZh: "二氧化碳", elements: ["C", "O"], categoryZh: "酸性氧化物", stateZh: "无色无味气体", reactionZh: "CO₂ + Ca(OH)₂ = CaCO₃↓ + H₂O", applicationZh: "灭火器、干冰人工降雨、植物光合作用原料" },
  { formula: "CO", nameZh: "一氧化碳", elements: ["C", "O"], categoryZh: "不成盐氧化物", stateZh: "无色无味有毒气体", reactionZh: "2CO + O₂ =点燃= 2CO₂", applicationZh: "工业高炉炼铁还原剂、水煤气燃料（防煤气中毒）" },
  { formula: "SO2", nameZh: "二氧化硫", elements: ["S", "O"], categoryZh: "酸性氧化物", stateZh: "无色刺激性有毒气体", reactionZh: "2SO₂ + O₂ ⇌ 2SO₃（催化加热）", applicationZh: "工业接触法制硫酸中间体、品红褪色可逆漂白（酸雨成因）" },
  { formula: "NO2", nameZh: "二氧化氮", elements: ["N", "O"], categoryZh: "氮氧化物", stateZh: "红棕色刺激性气体", reactionZh: "2NO₂ ⇌ N₂O₄（可逆二聚）", applicationZh: "工业吸收制硝酸、演示压强/温度对化学平衡移动的影响" },
  { formula: "SiO2", nameZh: "二氧化硅（石英）", elements: ["Si", "O"], categoryZh: "酸性氧化物/共价晶体", stateZh: "无色坚硬晶体", reactionZh: "SiO₂ + 4HF = SiF₄↑ + 2H₂O", applicationZh: "光导纤维、石英玻璃、水泥与芯片硅原料" },
  { formula: "CH4", nameZh: "甲烷", elements: ["C", "H"], categoryZh: "烷烃（有机物）", stateZh: "无色无味可燃气体", reactionZh: "CH₄ + 2O₂ =点燃= CO₂ + 2H₂O", applicationZh: "天然气/沼气/可燃冰主要成分，清洁能源与化工原料" },
  { formula: "C2H4", nameZh: "乙烯", elements: ["C", "H"], categoryZh: "烯烃（有机物）", stateZh: "无色略带甜味气体", reactionZh: "C₂H₄ + Br₂ → CH₂Br-CH₂Br（加成褪色）", applicationZh: "石油化工核心原料（聚乙烯塑料）、植物果实催熟剂" },
  { formula: "C2H2", nameZh: "乙炔（电石气）", elements: ["C", "H"], categoryZh: "炔烃（有机物）", stateZh: "无色可燃气体", reactionZh: "CaC₂ + 2H₂O → Ca(OH)₂ + C₂H₂↑", applicationZh: "氧炔焰高温焊接切割金属、合成 PVC 单体" },
  { formula: "C2H5OH", nameZh: "乙醇（酒精）", elements: ["C", "H", "O"], categoryZh: "醇类（有机物）", stateZh: "无色易挥发液体", reactionZh: "2C₂H₅OH + O₂ =Cu/△= 2CH₃CHO + 2H₂O", applicationZh: "75% 医用消毒酒精、生物燃料与有机溶剂" },
  { formula: "CH3COOH", nameZh: "乙酸（醋酸）", elements: ["C", "H", "O"], categoryZh: "羧酸（有机弱酸）", stateZh: "无色刺激性液体", reactionZh: "CH₃COOH + C₂H₅OH ⇌ CH₃COOC₂H₅ + H₂O", applicationZh: "食醋主要成分、去除水垢与酯化反应" },
  { formula: "C6H12O6", nameZh: "葡萄糖", elements: ["C", "H", "O"], categoryZh: "单糖（有机物）", stateZh: "白色甜味晶体", reactionZh: "C₆H₁₂O₆ + 6O₂ → 6CO₂ + 6H₂O（供能）", applicationZh: "生物体主要直接能源物质、银镜反应检验醛基" },
];
