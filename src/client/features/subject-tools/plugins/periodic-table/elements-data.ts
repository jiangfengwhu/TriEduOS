import type { ElementCategoryKey } from "../../types";
import { ELEMENT_EXTENDED_PROPS } from "./elements-extended-data";
import {
  ELEMENT_PHYSICAL_PROPS,
  type ElementPhase,
} from "./elements-properties";

export { PHASE_LABEL_MAP, PHASE_META, type ElementPhase } from "./elements-properties";

export type ChemicalElementCategory = Exclude<ElementCategoryKey, "all">;

export interface ChemicalElementInfo {
  atomicNumber: number;
  symbol: string;
  nameZh: string;
  nameEn: string;
  atomicMass: string;
  /** 数值化相对原子质量（用于摩尔质量计算） */
  atomicMassValue: number;
  period: number;
  group: number;
  /** 表格渲染行（1-7 主表，9 镧系，10 锕系） */
  displayRow: number;
  /** 表格渲染列（1-18） */
  displayCol: number;
  category: ChemicalElementCategory;
  electronShells: string;
  electronConfig: string;
  electronegativity: number | null;
  atomicRadiusPm: number | null;
  firstIonizationKjMol: number | null;
  densityGCm3: number | null;
  discoveryYear: number | null;
  meltingPointC: number | null;
  boilingPointC: number | null;
  phase: ElementPhase;
  commonValences: string;
  k12Notes: string;
  applications: string;
}

export interface ElementCategoryMeta {
  key: ElementCategoryKey;
  labelZh: string;
  cellClass: string;
  badgeClass: string;
}

/**
 * 严格遵循 Looseleaf 哑光纸感与双主题可读性的元素分类样式令牌。
 */
export const ELEMENT_CATEGORY_META: readonly ElementCategoryMeta[] = [
  {
    key: "all",
    labelZh: "全部 118 种",
    cellClass: "border-line-soft bg-paper",
    badgeClass: "border-line-soft bg-paper-shade text-ink",
  },
  {
    key: "alkali-metal",
    labelZh: "碱金属",
    cellClass: "border-red/45 bg-red/10",
    badgeClass: "border-red/40 bg-red/12 text-ink",
  },
  {
    key: "alkaline-earth",
    labelZh: "碱土金属",
    cellClass: "border-marker/45 bg-marker/12",
    badgeClass: "border-marker/40 bg-marker/15 text-ink",
  },
  {
    key: "transition-metal",
    labelZh: "过渡金属",
    cellClass: "border-ink-you/40 bg-ink-you/10",
    badgeClass: "border-ink-you/35 bg-ink-you/12 text-ink",
  },
  {
    key: "post-transition",
    labelZh: "主族金属",
    cellClass: "border-ink-muted/40 bg-paper-shade/85",
    badgeClass: "border-ink-muted/35 bg-paper-shade text-ink",
  },
  {
    key: "metalloid",
    labelZh: "类金属",
    cellClass: "border-green/45 bg-green/10",
    badgeClass: "border-green/40 bg-green/12 text-ink",
  },
  {
    key: "nonmetal",
    labelZh: "非金属",
    cellClass: "border-green/55 bg-green/16",
    badgeClass: "border-green/45 bg-green/18 text-ink",
  },
  {
    key: "halogen",
    labelZh: "卤素",
    cellClass: "border-marker/55 bg-marker/18",
    badgeClass: "border-marker/45 bg-marker/20 text-ink",
  },
  {
    key: "noble-gas",
    labelZh: "稀有气体",
    cellClass: "border-ink-you/55 bg-ink-you/16",
    badgeClass: "border-ink-you/45 bg-ink-you/18 text-ink",
  },
  {
    key: "lanthanide",
    labelZh: "镧系",
    cellClass: "border-marker/35 bg-paper-shade/70",
    badgeClass: "border-marker/35 bg-paper-shade text-ink",
  },
  {
    key: "actinide",
    labelZh: "锕系",
    cellClass: "border-red/35 bg-paper-shade/70",
    badgeClass: "border-red/35 bg-paper-shade text-ink",
  },
];

export const CATEGORY_META_MAP: Record<ElementCategoryKey, ElementCategoryMeta> =
  Object.fromEntries(
    ELEMENT_CATEGORY_META.map((item) => [item.key, item]),
  ) as Record<ElementCategoryKey, ElementCategoryMeta>;

// [原子序数, 符号, 中文名, 英文名, 相对原子质量, 周期, 族, 分类, 电子层排布, 常见化合价, K12 性质与反应要点]
type ElementTuple = readonly [
  number,
  string,
  string,
  string,
  string,
  number,
  number,
  ChemicalElementCategory,
  string,
  string,
  string,
];

const RAW_ELEMENTS: readonly ElementTuple[] = [
  [1, "H", "氢", "Hydrogen", "1.008", 1, 1, "nonmetal", "1", "+1, -1", "密度最小的气体，具有可燃性与还原性；点燃纯净氢气发出淡蓝色火焰并生成水（2H₂ + O₂ =点燃= 2H₂O）。"],
  [2, "He", "氦", "Helium", "4.0026", 1, 18, "noble-gas", "2", "0", "最外层 2 电子稳定结构，化学性质极不活泼；常用于填充安全探空气球及低温保护气。"],
  [3, "Li", "锂", "Lithium", "6.94", 2, 1, "alkali-metal", "2, 1", "+1", "密度最小的金属，可浮于煤油表面（常封存于石蜡中）；在空气中燃烧生成氧化锂（Li₂O），广泛用于锂离子电池。"],
  [4, "Be", "铍", "Beryllium", "9.0122", 2, 2, "alkaline-earth", "2, 2", "+2", "轻质碱土金属，氧化铍与氢氧化铍呈两性（与铝存在对角线规则相似性）。"],
  [5, "B", "硼", "Boron", "10.81", 2, 13, "metalloid", "2, 3", "+3", "典型类金属，单质硬度高；硼酸（H₃BO₃）是一元弱酸，常用于配制缓冲溶液与防腐剂。"],
  [6, "C", "碳", "Carbon", "12.011", 2, 14, "nonmetal", "2, 4", "+2, +4, -4", "有机物骨架元素，同素异形体有金刚石、石墨、C₆₀；高温下具还原性（C + 2CuO =高温= 2Cu + CO₂↑）。"],
  [7, "N", "氮", "Nitrogen", "14.007", 2, 15, "nonmetal", "2, 5", "-3, +2, +4, +5", "空气中体积分数约 78%，N≡N 键能大故常温稳定；高温高压催化下合成氨（N₂ + 3H₂ ⇌ 2NH₃），是氮循环核心。"],
  [8, "O", "氧", "Oxygen", "15.999", 2, 16, "nonmetal", "2, 6", "-2, -1", "地壳中含量最高的元素，支持燃烧与呼吸；实验室常用高锰酸钾、氯酸钾或过氧化氢制取氧气。"],
  [9, "F", "氟", "Fluorine", "18.998", 2, 17, "halogen", "2, 7", "-1", "非金属性最强的元素，无正化合价；F₂ 与水剧烈反应生成 HF 和 O₂，氢氟酸可腐蚀玻璃（SiO₂）。"],
  [10, "Ne", "氖", "Neon", "20.180", 2, 18, "noble-gas", "2, 8", "0", "8 电子稳定结构，通电时发出醒目的红橙色光，广泛用于霓虹灯和高压指示灯。"],
  [11, "Na", "钠", "Sodium", "22.990", 3, 1, "alkali-metal", "2, 8, 1", "+1", "活泼碱金属，保存在煤油中；与水剧烈反应「浮、熔、游、响、红」（2Na + 2H₂O = 2NaOH + H₂↑），焰色试验呈黄色。"],
  [12, "Mg", "镁", "Magnesium", "24.305", 3, 2, "alkaline-earth", "2, 8, 2", "+2", "在空气中燃烧发出耀眼白光（2Mg + O₂ =点燃= 2MgO），也能在 CO₂ 中燃烧生成 MgO 和 C，不能用 CO₂ 灭火。"],
  [13, "Al", "铝", "Aluminium", "26.982", 3, 13, "post-transition", "2, 8, 3", "+3", "地壳中含量最高的金属，表面易形成致密 Al₂O₃ 保护膜；铝、氧化铝与氢氧化铝均既能与酸反应又能与强碱反应。"],
  [14, "Si", "硅", "Silicon", "28.085", 3, 14, "metalloid", "2, 8, 4", "+4, -4", "地壳含量第二，重要半导体材料（芯片、光伏）；SiO₂ 用于制造光导纤维，硅酸盐是玻璃、水泥与陶瓷主要成分。"],
  [15, "P", "磷", "Phosphorus", "30.974", 3, 15, "nonmetal", "2, 8, 5", "-3, +3, +5", "有白磷（着火点约 40℃，水下保存）与红磷（用于测定空气中氧气含量，燃烧产生大量白烟 P₂O₅）。"],
  [16, "S", "硫", "Sulfur", "32.06", 3, 16, "nonmetal", "2, 8, 6", "-2, +4, +6", "淡黄色固体，在纯氧中燃烧呈蓝紫色火焰生成刺激性 SO₂；浓硫酸具有吸水性、脱水性与强氧化性。"],
  [17, "Cl", "氯", "Chlorine", "35.45", 3, 17, "halogen", "2, 8, 7", "-1, +1, +5, +7", "黄绿色有毒气体，实验室用 MnO₂ 与浓盐酸共热制取；与水反应生成 HCl 和具漂白性的 HClO，可制漂白粉。"],
  [18, "Ar", "氩", "Argon", "39.948", 3, 18, "noble-gas", "2, 8, 8", "0", "空气中含量最多的稀有气体（约 0.93%），常作金属焊接与灯泡填充的惰性保护气。"],
  [19, "K", "钾", "Potassium", "39.098", 4, 1, "alkali-metal", "2, 8, 8, 1", "+1", "比钠更活泼，与水反应更剧烈甚至起火；焰色试验透过蓝色钴玻璃呈紫色，钾肥可增强农作物抗倒伏能力。"],
  [20, "Ca", "钙", "Calcium", "40.078", 4, 2, "alkaline-earth", "2, 8, 8, 2", "+2", "人体骨骼与牙齿核心元素；CaCO₃（石灰石）高温分解得生石灰 CaO，加水生成熟石灰 Ca(OH)₂（澄清石灰水检验 CO₂）。"],
  [21, "Sc", "钪", "Scandium", "44.956", 4, 3, "transition-metal", "2, 8, 9, 2", "+3", "首个过渡金属元素，铝钪合金质轻高强，用于航空航天器材。"],
  [22, "Ti", "钛", "Titanium", "47.867", 4, 4, "transition-metal", "2, 8, 10, 2", "+2, +3, +4", "耐腐蚀、高比强度且生物相容性优异，被称为「未来金属」，用于人工骨骼与航空发动机。"],
  [23, "V", "钒", "Vanadium", "50.942", 4, 5, "transition-metal", "2, 8, 11, 2", "+2, +3, +4, +5", "具有多种鲜明价态颜色；V₂O₅ 是工业接触法制硫酸（2SO₂ + O₂ ⇌ 2SO₃）的常用催化剂。"],
  [24, "Cr", "铬", "Chromium", "51.996", 4, 6, "transition-metal", "2, 8, 13, 1", "+2, +3, +6", "硬度极高的金属，用于不锈钢防锈与电镀；酸性 K₂Cr₂O₇ 具强氧化性，遇乙醇由橙色变为绿色。"],
  [25, "Mn", "锰", "Manganese", "54.938", 4, 7, "transition-metal", "2, 8, 13, 2", "+2, +4, +7", "MnO₂ 常作过氧化氢分解催化剂；KMnO₄ 呈紫红色，具强氧化性，是实验室制氧与氧化还原滴定常用试剂。"],
  [26, "Fe", "铁", "Iron", "55.845", 4, 8, "transition-metal", "2, 8, 14, 2", "+2, +3", "在纯氧中剧烈燃烧火星四射生成黑色 Fe₃O₄；Fe²⁺（浅绿）易被氧化为 Fe³⁺（黄色，遇 KSCN 呈血红色）。"],
  [27, "Co", "钴", "Cobalt", "58.933", 4, 9, "transition-metal", "2, 8, 15, 2", "+2, +3", "磁性过渡金属，用于锂电池正极材料与高温合金；无水 CoCl₂ 遇水由蓝变粉红，可检验水分。"],
  [28, "Ni", "镍", "Nickel", "58.693", 4, 10, "transition-metal", "2, 8, 16, 2", "+2, +3", "耐腐蚀银白色金属，常作烯烃加氢催化剂，用于不锈钢、镍氢电池与硬币合金。"],
  [29, "Cu", "铜", "Copper", "63.546", 4, 11, "transition-metal", "2, 8, 18, 1", "+1, +2", "紫红色金属，优良导电导热体；不与稀盐酸反应，与浓/稀硝酸反应；CuSO₄·5H₂O（胆矾）为蓝色晶体。"],
  [30, "Zn", "锌", "Zinc", "65.38", 4, 12, "transition-metal", "2, 8, 18, 2", "+2", "实验室常用锌粒与稀硫酸制取氢气（Zn + H₂SO₄ = ZnSO₄ + H₂↑）；用于钢铁镀锌防锈（牺牲阳极保护法）。"],
  [31, "Ga", "镓", "Gallium", "69.723", 4, 13, "post-transition", "2, 8, 18, 3", "+3", "熔点仅 29.76℃，置于掌心即可熔化；砷化镓（GaAs）与氮化镓（GaN）是重要高频与 LED 半导体材料。"],
  [32, "Ge", "锗", "Germanium", "72.630", 4, 14, "metalloid", "2, 8, 18, 4", "+2, +4", "门捷列夫预言的「类硅」元素，优良半导体与红外光学材料。"],
  [33, "As", "砷", "Arsenic", "74.922", 4, 15, "metalloid", "2, 8, 18, 5", "-3, +3, +5", "类金属，常见氧化物 As₂O₃（砒霜）有剧毒；在半导体工业中用于制砷化镓。"],
  [34, "Se", "硒", "Selenium", "78.971", 4, 16, "nonmetal", "2, 8, 18, 6", "-2, +4, +6", "具有光电导效应，曾用于复印机感光鼓；也是人体必需微量抗氧化元素。"],
  [35, "Br", "溴", "Bromine", "79.904", 4, 17, "halogen", "2, 8, 18, 7", "-1, +1, +5", "常温下唯一的液态非金属（深红棕色，易挥发，水封保存）；溴水常用于检验烯烃/炔烃的不饱和双键/三键。"],
  [36, "Kr", "氪", "Krypton", "83.798", 4, 18, "noble-gas", "2, 8, 18, 8", "0, +2", "稀有气体，用于高速摄影闪光灯与高能效保温中空玻璃填充。"],
  [37, "Rb", "铷", "Rubidium", "85.468", 5, 1, "alkali-metal", "2, 8, 18, 8, 1", "+1", "极活泼碱金属，遇水剧烈爆炸；用于高精度原子钟与光电管。"],
  [38, "Sr", "锶", "Strontium", "87.62", 5, 2, "alkaline-earth", "2, 8, 18, 8, 2", "+2", "焰色试验呈鲜艳洋红色，广泛用于节日红色烟花与信号弹。"],
  [39, "Y", "钇", "Yttrium", "88.906", 5, 3, "transition-metal", "2, 8, 18, 9, 2", "+3", "稀土金属，用于制造钇钡铜氧（YBCO）高温超导材料与激光晶体。"],
  [40, "Zr", "锆", "Zirconium", "91.224", 5, 4, "transition-metal", "2, 8, 18, 10, 2", "+4", "耐高温耐腐蚀，中子吸收截面极小，用于核反应堆燃料棒包壳与氧化锆陶瓷。"],
  [41, "Nb", "铌", "Niobium", "92.906", 5, 5, "transition-metal", "2, 8, 18, 12, 1", "+5", "耐高温超导金属，用于医用磁共振（MRI）超导磁体线材与特种钢。"],
  [42, "Mo", "钼", "Molybdenum", "95.95", 5, 6, "transition-metal", "2, 8, 18, 13, 1", "+4, +6", "高熔点金属，加入钢中提高耐热与耐磨性；也是固氮酶活性中心元素。"],
  [43, "Tc", "锝", "Technetium", "98", 5, 7, "transition-metal", "2, 8, 18, 13, 2", "+4, +7", "首个完全由人工合成的放射性元素，⁹⁹ᵐTc 广泛用于核医学影像诊断。"],
  [44, "Ru", "钌", "Ruthenium", "101.07", 5, 8, "transition-metal", "2, 8, 18, 15, 1", "+3, +4", "铂族贵金属，广泛用作烯烃复分解等有机合成高效催化剂。"],
  [45, "Rh", "铑", "Rhodium", "102.91", 5, 9, "transition-metal", "2, 8, 18, 16, 1", "+3", "高反光、极耐腐蚀铂族金属，是汽车尾气三元催化转化器的核心贵金属之一。"],
  [46, "Pd", "钯", "Palladium", "106.42", 5, 10, "transition-metal", "2, 8, 18, 18", "+2, +4", "极强储氢能力（可吸收自身体积数百倍氢气），广泛用于催化加氢与偶联反应。"],
  [47, "Ag", "银", "Silver", "107.87", 5, 11, "transition-metal", "2, 8, 18, 18, 1", "+1", "导电导热性最好的金属；AgNO₃ 与 Cl⁻ 反应生成不溶于稀硝酸的白色沉淀 AgCl，用于检验氯离子；银镜反应检验醛基。"],
  [48, "Cd", "镉", "Cadmium", "112.41", 5, 12, "transition-metal", "2, 8, 18, 18, 2", "+2", "重金属有毒元素，曾用于镍镉电池与核反应堆控制棒，需严格防控土壤与水体污染。"],
  [49, "In", "铟", "Indium", "114.82", 5, 13, "post-transition", "2, 8, 18, 18, 3", "+3", "质地极软的银白色金属；氧化铟锡（ITO）透明导电膜广泛用于手机触摸屏与液晶显示器。"],
  [50, "Sn", "锡", "Tin", "118.71", 5, 14, "post-transition", "2, 8, 18, 18, 4", "+2, +4", "青铜（铜锡合金）与电子无铅焊料的主要成分，也用于镀锡铁皮（马口铁）防锈。"],
  [51, "Sb", "锑", "Antimony", "121.76", 5, 15, "metalloid", "2, 8, 18, 18, 5", "-3, +3, +5", "类金属，具有「热缩冷胀」特性，传统用于活字印刷合金，现代用于阻燃剂与半导体。"],
  [52, "Te", "碲", "Tellurium", "127.60", 5, 16, "metalloid", "2, 8, 18, 18, 6", "-2, +4, +6", "类金属，碲化镉（CdTe）用于薄膜太阳能电池，碲化铋用于半导体制冷片。"],
  [53, "I", "碘", "Iodine", "126.90", 5, 17, "halogen", "2, 8, 18, 18, 7", "-1, +1, +5, +7", "紫黑色固体，易升华；淀粉遇单质碘（I₂）变蓝色，加碘食盐中添加 KIO₃ 预防甲状腺肿大。"],
  [54, "Xe", "氙", "Xenon", "131.29", 5, 18, "noble-gas", "2, 8, 18, 18, 8", "0, +2, +4, +6", "稀有气体中最早合成化合物的元素之一，用于汽车氙气大灯与航天器离子推进器。"],
  [55, "Cs", "铯", "Cesium", "132.91", 6, 1, "alkali-metal", "2, 8, 18, 18, 8, 1", "+1", "非放射性碱金属中金属性最强，遇水剧烈爆炸；¹³³Cs 原子跃迁频率定义了国际单位制「秒」。"],
  [56, "Ba", "钡", "Barium", "137.33", 6, 2, "alkaline-earth", "2, 8, 18, 18, 8, 2", "+2", "BaCl₂ 用于检验 SO₄²⁻（生成不溶于稀硝酸的白色沉淀 BaSO₄）；BaSO₄ 又称「钡餐」用于消化道 X 射线造影。"],
  [57, "La", "镧", "Lanthanum", "138.91", 6, 3, "lanthanide", "2, 8, 18, 18, 9, 2", "+3", "镧系首元素，稀土金属，用于高折射率相机光学玻璃与储氢合金。"],
  [58, "Ce", "铈", "Cerium", "140.12", 6, 3, "lanthanide", "2, 8, 18, 19, 9, 2", "+3, +4", "地壳中丰度最高的稀土元素，广泛用于玻璃抛光粉、打火石与尾气催化助剂。"],
  [59, "Pr", "镨", "Praseodymium", "140.91", 6, 3, "lanthanide", "2, 8, 18, 21, 8, 2", "+3", "稀土金属，用于护目镜滤光玻璃与高强度永磁体合金。"],
  [60, "Nd", "钕", "Neodymium", "144.24", 6, 3, "lanthanide", "2, 8, 18, 22, 8, 2", "+3", "钕铁硼（Nd₂Fe₁₄B）是目前磁能积最强的永磁材料，广泛用于风力发电机与新能源汽车电机。"],
  [61, "Pm", "钷", "Promethium", "145", 6, 3, "lanthanide", "2, 8, 18, 23, 8, 2", "+3", "镧系中唯一的放射性元素，曾用于微型核电池与夜光涂料。"],
  [62, "Sm", "钐", "Samarium", "150.36", 6, 3, "lanthanide", "2, 8, 18, 24, 8, 2", "+2, +3", "钐钴永磁体耐高温性能优异，适用于航天与高温电机场景。"],
  [63, "Eu", "铕", "Europium", "151.96", 6, 3, "lanthanide", "2, 8, 18, 25, 8, 2", "+2, +3", "稀土发光材料核心激活剂，可发出鲜明红光或蓝光，用于荧光粉与钞票防伪。"],
  [64, "Gd", "钆", "Gadolinium", "157.25", 6, 3, "lanthanide", "2, 8, 18, 25, 9, 2", "+3", "强顺磁性稀土金属，其配合物广泛用作磁共振成像（MRI）造影剂。"],
  [65, "Tb", "铽", "Terbium", "158.93", 6, 3, "lanthanide", "2, 8, 18, 27, 8, 2", "+3", "绿色荧光粉重要发光中心，也用于磁致伸缩传感材料。"],
  [66, "Dy", "镝", "Dysprosium", "162.50", 6, 3, "lanthanide", "2, 8, 18, 28, 8, 2", "+3", "加入钕铁硼永磁体可显著提升高温抗退磁能力。"],
  [67, "Ho", "钬", "Holmium", "164.93", 6, 3, "lanthanide", "2, 8, 18, 29, 8, 2", "+3", "具有极强磁矩，用于医用钬激光手术设备与磁性聚束极靴。"],
  [68, "Er", "铒", "Erbium", "167.26", 6, 3, "lanthanide", "2, 8, 18, 30, 8, 2", "+3", "掺铒光纤放大器（EDFA）是现代远距离光纤通信网络的关键器件。"],
  [69, "Tm", "铥", "Thulium", "168.93", 6, 3, "lanthanide", "2, 8, 18, 31, 8, 2", "+3", "较为稀有的稀土金属，用于便携式 X 射线源与医用光纤激光器。"],
  [70, "Yb", "镱", "Ytterbium", "173.05", 6, 3, "lanthanide", "2, 8, 18, 32, 8, 2", "+2, +3", "用于高功率工业光纤激光器与超精密光学晶格原子钟。"],
  [71, "Lu", "镥", "Lutetium", "174.97", 6, 3, "lanthanide", "2, 8, 18, 32, 9, 2", "+3", "镧系最重、密度最大的元素，用于 PET 医学影像闪烁晶体与石油裂化催化剂。"],
  [72, "Hf", "铪", "Hafnium", "178.49", 6, 4, "transition-metal", "2, 8, 18, 32, 10, 2", "+4", "氧化铪（HfO₂）是先进制程芯片中的高介电常数（High-k）栅极绝缘材料。"],
  [73, "Ta", "钽", "Tantalum", "180.95", 6, 5, "transition-metal", "2, 8, 18, 32, 11, 2", "+5", "极耐酸腐蚀与高温，用于高频电子钽电容器与外科植入物。"],
  [74, "W", "钨", "Tungsten", "183.84", 6, 6, "transition-metal", "2, 8, 18, 32, 12, 2", "+4, +6", "熔点最高的金属（约 3422℃），用于白炽灯灯丝与碳化钨硬质合金刀具。"],
  [75, "Re", "铼", "Rhenium", "186.21", 6, 7, "transition-metal", "2, 8, 18, 32, 13, 2", "+4, +7", "极稀有高熔点金属，加入镍基单晶高温合金制造喷气发动机涡轮叶片。"],
  [76, "Os", "锇", "Osmium", "190.23", 6, 8, "transition-metal", "2, 8, 18, 32, 14, 2", "+4, +8", "自然界密度最大的金属（22.59 g/cm³），极硬且耐磨，用于高档钢笔笔尖合金。"],
  [77, "Ir", "铱", "Iridium", "192.22", 6, 9, "transition-metal", "2, 8, 18, 32, 15, 2", "+3, +4", "耐腐蚀性极强，铂铱合金曾用于制作国际千克原器；地层铱异常是恐龙灭绝撞击假说的重要证据。"],
  [78, "Pt", "铂", "Platinum", "195.08", 6, 10, "transition-metal", "2, 8, 18, 32, 17, 1", "+2, +4", "贵金属（白金），化学性质稳定，广泛用于氢燃料电池电极催化剂、实验室惰性电极与首饰。"],
  [79, "Au", "金", "Gold", "196.97", 6, 11, "transition-metal", "2, 8, 18, 32, 18, 1", "+1, +3", "延展性最好、化学性质极稳定，不溶于单一强酸，可溶于王水（浓盐酸与浓硝酸 3:1 混合液）。"],
  [80, "Hg", "汞", "Mercury", "200.59", 6, 12, "transition-metal", "2, 8, 18, 32, 18, 2", "+1, +2", "常温下唯一的液态金属（水银），有毒且易挥发；曾用于体温计与气压计，破损时可用硫粉覆盖处理。"],
  [81, "Tl", "铊", "Thallium", "204.38", 6, 13, "post-transition", "2, 8, 18, 32, 18, 3", "+1, +3", "剧毒重金属，化合物可用于特种红外光学晶体与高温超导研究，需严格管控。"],
  [82, "Pb", "铅", "Lead", "207.2", 6, 14, "post-transition", "2, 8, 18, 32, 18, 4", "+2, +4", "密度大、质软、防辐射能力强；用于铅酸蓄电池电极与 X 射线防护屏，需防铅中毒。"],
  [83, "Bi", "铋", "Bismuth", "208.98", 6, 15, "post-transition", "2, 8, 18, 32, 18, 5", "+3, +5", "最重且近乎稳定的重金属之一，毒性极低；凝固时体积膨胀，可生长出彩虹色阶梯晶体。"],
  [84, "Po", "钋", "Polonium", "209", 6, 16, "post-transition", "2, 8, 18, 32, 18, 6", "+2, +4", "居里夫妇发现的强放射性元素，释放 α 粒子，曾用于航天器放射性同位素热源。"],
  [85, "At", "砹", "Astatine", "210", 6, 17, "halogen", "2, 8, 18, 32, 18, 7", "-1, +1", "地壳中自然存量最稀少的放射性卤素元素，半衰期极短。"],
  [86, "Rn", "氡", "Radon", "222", 6, 18, "noble-gas", "2, 8, 18, 32, 18, 8", "0", "无色无味放射性稀有气体，来源于岩石与土壤中铀/镭衰变，室内装修需注意通风排氡。"],
  [87, "Fr", "钫", "Francium", "223", 7, 1, "alkali-metal", "2, 8, 18, 32, 18, 8, 1", "+1", "放射性极强的碱金属，自然界极罕见，最长半衰期仅约 22 分钟。"],
  [88, "Ra", "镭", "Radium", "226", 7, 2, "alkaline-earth", "2, 8, 18, 32, 18, 8, 2", "+2", "居里夫妇从沥青铀矿中提取的强放射性碱土金属，推动了近代放射化学与核物理发展。"],
  [89, "Ac", "锕", "Actinium", "227", 7, 3, "actinide", "2, 8, 18, 32, 18, 9, 2", "+3", "锕系首元素，强放射性银白色金属，在暗处因电离周围空气呈淡蓝光。"],
  [90, "Th", "钍", "Thorium", "232.04", 7, 3, "actinide", "2, 8, 18, 32, 18, 10, 2", "+4", "地壳储量高于铀的放射性元素，是第四代钍基熔盐核反应堆的潜在核燃料。"],
  [91, "Pa", "镤", "Protactinium", "231.04", 7, 3, "actinide", "2, 8, 18, 32, 20, 9, 2", "+4, +5", "稀有高毒性放射性锕系元素，用于地质年代测定的放射性同位素示踪。"],
  [92, "U", "铀", "Uranium", "238.03", 7, 3, "actinide", "2, 8, 18, 32, 21, 9, 2", "+4, +6", "最重要的天然核燃料，²³⁵U 吸收慢中子可发生可控核裂变并释放巨大核能。"],
  [93, "Np", "镎", "Neptunium", "237", 7, 3, "actinide", "2, 8, 18, 32, 22, 9, 2", "+3, +4, +5", "首个被人工合成的超铀元素，由铀吸收中子衰变产生。"],
  [94, "Pu", "钚", "Plutonium", "244", 7, 3, "actinide", "2, 8, 18, 32, 24, 8, 2", "+3, +4", "人造核燃料与深空探测器放射性同位素热电发生器（RTG，如好奇号火星车）能源核心。"],
  [95, "Am", "镅", "Americium", "243", 7, 3, "actinide", "2, 8, 18, 32, 25, 8, 2", "+3", "²⁴¹Am 曾广泛用于电离式烟雾报警器中的微量放射源。"],
  [96, "Cm", "锔", "Curium", "247", 7, 3, "actinide", "2, 8, 18, 32, 25, 9, 2", "+3", "以居里夫妇命名的人工放射性元素，用于火星车 α 粒子 X 射线光谱仪分析岩石成分。"],
  [97, "Bk", "锫", "Berkelium", "247", 7, 3, "actinide", "2, 8, 18, 32, 27, 8, 2", "+3, +4", "人工合成超铀元素，主要作为靶材料用于合成更重的超重元素。"],
  [98, "Cf", "锎", "Californium", "251", 7, 3, "actinide", "2, 8, 18, 32, 28, 8, 2", "+3", "²⁵²Cf 是极强的中子发射源，用于核反应堆启动点火与矿物中子活化分析。"],
  [99, "Es", "锿", "Einsteinium", "252", 7, 3, "actinide", "2, 8, 18, 32, 29, 8, 2", "+3", "以爱因斯坦命名的人工放射性元素，仅在核科研领域微量制取。"],
  [100, "Fm", "镄", "Fermium", "257", 7, 3, "actinide", "2, 8, 18, 32, 30, 8, 2", "+3", "以费米命名的人工超铀元素，是可通过中子轰击轻元素制得的最重元素。"],
  [101, "Md", "钔", "Mendelevium", "258", 7, 3, "actinide", "2, 8, 18, 32, 31, 8, 2", "+2, +3", "为纪念元素周期表创立者门捷列夫而命名的人工合成元素。"],
  [102, "No", "锘", "Nobelium", "259", 7, 3, "actinide", "2, 8, 18, 32, 32, 8, 2", "+2, +3", "以诺贝尔命名的超重锕系元素，在水溶液中 +2 价异常稳定。"],
  [103, "Lr", "铹", "Lawrencium", "266", 7, 3, "actinide", "2, 8, 18, 32, 32, 8, 3", "+3", "锕系最后一个元素，以回旋加速器发明者劳伦斯命名。"],
  [104, "Rf", "𬬻", "Rutherfordium", "267", 7, 4, "transition-metal", "2, 8, 18, 32, 32, 10, 2", "+4", "首个超锕系人工合成元素，以原子核物理学家卢瑟福命名。"],
  [105, "Db", "𬭊", "Dubnium", "268", 7, 5, "transition-metal", "2, 8, 18, 32, 32, 11, 2", "+5", "人工合成超重元素，以俄罗斯杜布纳核研究基地命名。"],
  [106, "Sg", "𬭳", "Seaborgium", "269", 7, 6, "transition-metal", "2, 8, 18, 32, 32, 12, 2", "+6", "以超铀化学先驱西博格命名，化学性质与钨相似。"],
  [107, "Bh", "𬭛", "Bohrium", "270", 7, 7, "transition-metal", "2, 8, 18, 32, 32, 13, 2", "+7", "以量子力学奠基人玻尔命名的人工合成超重元素。"],
  [108, "Hs", "𬭶", "Hassium", "277", 7, 8, "transition-metal", "2, 8, 18, 32, 32, 14, 2", "+8", "人工合成超重元素，可形成挥发性四氧化物 HsO₄（类似 OsO₄）。"],
  [109, "Mt", "鿏", "Meitnerium", "278", 7, 9, "transition-metal", "2, 8, 18, 32, 32, 15, 2", "+3", "以核裂变发现者之一莉泽·迈特纳命名的人工超重元素。"],
  [110, "Ds", "𫟼", "Darmstadtium", "281", 7, 10, "transition-metal", "2, 8, 18, 32, 32, 16, 2", "+2, +4", "由德国达姆施塔特重离子研究所人工合成的超重元素。"],
  [111, "Rg", "𬬭", "Roentgenium", "282", 7, 11, "transition-metal", "2, 8, 18, 32, 32, 17, 2", "+3", "以 X 射线发现者伦琴命名的第 11 族人工超重元素。"],
  [112, "Cn", "鿔", "Copernicium", "285", 7, 12, "transition-metal", "2, 8, 18, 32, 32, 18, 2", "+2", "以天文学家哥白尼命名，受相对论效应影响具有较强挥发性。"],
  [113, "Nh", "鿭", "Nihonium", "286", 7, 13, "post-transition", "2, 8, 18, 32, 32, 18, 3", "+1, +3", "首个由亚洲科研团队合成并命名的超重元素。"],
  [114, "Fl", "𫓧", "Flerovium", "289", 7, 14, "post-transition", "2, 8, 18, 32, 32, 18, 4", "+2", "处于核物理「稳定岛」理论研究前沿的超重元素。"],
  [115, "Mc", "镆", "Moscovium", "290", 7, 15, "post-transition", "2, 8, 18, 32, 32, 18, 5", "+1, +3", "人工合成第 15 族超重元素，半衰期为毫秒级。"],
  [116, "Lv", "𫟷", "Livermorium", "293", 7, 16, "post-transition", "2, 8, 18, 32, 32, 18, 6", "+2", "人工合成第 16 族超重元素，仅用于核结构前沿研究。"],
  [117, "Ts", "鿬", "Tennessine", "294", 7, 17, "halogen", "2, 8, 18, 32, 32, 18, 7", "-1, +1", "最重的人工合成第 17 族元素，填补第七周期卤素空位。"],
  [118, "Og", "鿫", "Oganesson", "294", 7, 18, "noble-gas", "2, 8, 18, 32, 32, 18, 8", "0, +2", "目前元素周期表原子序数最大的元素，以超重核物理学家奥加涅相命名。"],
];

function computeGridPosition(
  atomicNumber: number,
  period: number,
  group: number,
): { displayRow: number; displayCol: number } {
  if (atomicNumber >= 57 && atomicNumber <= 71) {
    return { displayRow: 9, displayCol: atomicNumber - 57 + 3 };
  }
  if (atomicNumber >= 89 && atomicNumber <= 103) {
    return { displayRow: 10, displayCol: atomicNumber - 89 + 3 };
  }
  return { displayRow: period, displayCol: group };
}

function parseAtomicMassValue(raw: string): number {
  const cleaned = raw.replace(/[()[\]]/g, "").trim();
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) ? num : 0;
}

export const PERIODIC_ELEMENTS: readonly ChemicalElementInfo[] = RAW_ELEMENTS.map((tuple, idx) => {
  const [
    atomicNumber,
    symbol,
    nameZh,
    nameEn,
    atomicMass,
    period,
    group,
    category,
    electronShells,
    commonValences,
    k12Notes,
  ] = tuple;
  const { displayRow, displayCol } = computeGridPosition(atomicNumber, period, group);
  const phys = ELEMENT_PHYSICAL_PROPS[idx] ?? {
    electronegativity: null,
    atomicRadiusPm: null,
    meltingPointC: null,
    boilingPointC: null,
    phase: "solid" as ElementPhase,
    electronConfig: "",
    applications: "",
  };
  const ext = ELEMENT_EXTENDED_PROPS[idx] ?? {
    firstIonizationKjMol: null,
    densityGCm3: null,
    discoveryYear: null,
  };
  return {
    atomicNumber,
    symbol,
    nameZh,
    nameEn,
    atomicMass,
    atomicMassValue: parseAtomicMassValue(atomicMass),
    period,
    group,
    displayRow,
    displayCol,
    category,
    electronShells,
    electronConfig: phys.electronConfig,
    electronegativity: phys.electronegativity,
    atomicRadiusPm: phys.atomicRadiusPm,
    firstIonizationKjMol: ext.firstIonizationKjMol,
    densityGCm3: ext.densityGCm3,
    discoveryYear: ext.discoveryYear,
    meltingPointC: phys.meltingPointC,
    boilingPointC: phys.boilingPointC,
    phase: phys.phase,
    commonValences,
    k12Notes,
    applications: phys.applications,
  };
});

export const ELEMENT_BY_SYMBOL: ReadonlyMap<string, ChemicalElementInfo> = new Map(
  PERIODIC_ELEMENTS.map((el) => [el.symbol, el]),
);

export function findElementByToken(token: string | number | null | undefined): ChemicalElementInfo | null {
  if (token === null || token === undefined) return null;
  const raw = String(token).trim();
  if (!raw) return null;
  const asNum = Number(raw);
  if (Number.isInteger(asNum) && asNum >= 1 && asNum <= 118) {
    return PERIODIC_ELEMENTS[asNum - 1] ?? null;
  }
  const lower = raw.toLowerCase();
  return (
    PERIODIC_ELEMENTS.find(
      (el) =>
        el.symbol.toLowerCase() === lower ||
        el.nameZh === raw ||
        el.nameEn.toLowerCase() === lower,
    ) ?? null
  );
}
