import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_SUBJECT_TOOL_IDS,
  createDefaultBiologyLabState,
  createDefaultGeographyAstronomyLabState,
  createDefaultPhysicsEmThermoLabState,
  deserializeBiologyLabState,
  deserializeGeographyAstronomyLabState,
  deserializePhysicsEmThermoLabState,
  filterSubjectToolSlashCommands,
  getSubjectToolPlugin,
  partitionSubjectToolPluginsBySubject,
} from "@/features/subject-tools";
import {
  COULOMB_K,
  computeCoilFluxMwb,
  computeIdealGasMetrics,
  evaluateElectricField,
  evaluateFaradayInduction,
  evaluateMagneticField,
  GAS_R,
  sampleElectricVectorGrid,
  sampleMaxwellSpeedDistribution,
  sampleThermodynamicPvCurve,
  solveLorentzMotion,
  traceElectricFieldLines,
} from "@/features/subject-tools/plugins/physics-em-thermo-lab/em-thermo-engine";
import PhysicsEmThermoLabPlugin from "@/features/subject-tools/plugins/physics-em-thermo-lab/PhysicsEmThermoLabPlugin";
import {
  analyzeDnaCentralDogma,
  buildPunnettSquare,
  CODON_TABLE,
  computeMicroscopeOptics,
  formatMutationEffectZh,
  simulateGeneticCrossTrials,
  solveEnzymeKinetics,
  solvePhotosynthesisRespiration,
} from "@/features/subject-tools/plugins/biology-lab/biology-engine";
import BiologyLabPlugin from "@/features/subject-tools/plugins/biology-lab/BiologyLabPlugin";
import PhysicsMechanicsLabPlugin from "@/features/subject-tools/plugins/physics-mechanics-lab/PhysicsMechanicsLabPlugin";
import {
  CIRCULATION_FEATURES,
  computeFlightArrival,
  computeSolarMetrics,
  computeWindBeltSeasonShiftDeg,
  convertWorldTimes,
  evaluateTerrainElevation,
  generateTerrainProfile,
} from "@/features/subject-tools/plugins/geography-astronomy-lab/geo-astronomy-engine";
import GeographyAstronomyLabPlugin from "@/features/subject-tools/plugins/geography-astronomy-lab/GeographyAstronomyLabPlugin";

describe("新增三大 K12 学科互动教具插件完整单元测试（物理电磁热力学 / 生物 / 地理天文）", () => {
  describe("0. 统一注册、10 款插件齐备与容错反序列化", () => {
    it("全站内置学科教具达到 10 款，物理/生物/地理学科推荐与斜杠检索准确", () => {
      expect(BUILTIN_SUBJECT_TOOL_IDS).toHaveLength(10);
      expect(BUILTIN_SUBJECT_TOOL_IDS).toContain("physics-em-thermo-lab");
      expect(BUILTIN_SUBJECT_TOOL_IDS).toContain("biology-lab");
      expect(BUILTIN_SUBJECT_TOOL_IDS).toContain("geography-astronomy-lab");

      for (const id of [
        "physics-em-thermo-lab",
        "biology-lab",
        "geography-astronomy-lab",
      ] as const) {
        const plugin = getSubjectToolPlugin(id);
        expect(plugin).toBeDefined();
        expect(typeof plugin?.lazyLoader).toBe("function");
      }

      const physPart = partitionSubjectToolPluginsBySubject("高中物理", "teacher");
      expect(physPart.matched.map((p) => p.id)).toContain("physics-em-thermo-lab");

      const bioPart = partitionSubjectToolPluginsBySubject("高中生物", "student");
      expect(bioPart.matched.map((p) => p.id)).toEqual(["biology-lab"]);

      const geoPart = partitionSubjectToolPluginsBySubject("地理", "teacher");
      expect(geoPart.matched.map((p) => p.id)).toEqual(["geography-astronomy-lab"]);

      expect(filterSubjectToolSlashCommands("法拉第", "物理").map((p) => p.id)).toContain(
        "physics-em-thermo-lab",
      );
      expect(filterSubjectToolSlashCommands("庞氏方格", "生物").map((p) => p.id)).toContain(
        "biology-lab",
      );
      expect(filterSubjectToolSlashCommands("等高线", "地理").map((p) => p.id)).toContain(
        "geography-astronomy-lab",
      );
    });

    it("3 款插件的状态反序列化对非法输入与越界值安全回退", () => {
      const em = deserializePhysicsEmThermoLabState({
        activeTab: "invalid-tab",
        faraday: { coilTurns: 999, fieldStrengthT: -5 },
        gas: { temperatureK: 5000, volumeL: 0 },
      });
      expect(em.activeTab).toBe(createDefaultPhysicsEmThermoLabState().activeTab);
      expect(em.faraday.coilTurns).toBe(10);
      expect(em.faraday.fieldStrengthT).toBe(0.2);
      expect(em.gas.temperatureK).toBe(900);
      expect(em.gas.volumeL).toBe(5);

      const bio = deserializeBiologyLabState({
        activeTab: "dna",
        microscope: { objectiveMag: 999 },
        dna: { templateStrand: "123!@#tacgga" },
      });
      expect(bio.activeTab).toBe("dna");
      expect(bio.microscope.objectiveMag).toBe(createDefaultBiologyLabState().microscope.objectiveMag);
      expect(bio.dna.templateStrand).toBe("TACGGA");

      const geo = deserializeGeographyAstronomyLabState({
        activeTab: "timezone",
        earthOrbit: { dayOfYear: 999, observerLatDeg: 150 },
        timezone: { baseHour: 99, baseDateStr: "bad-date" },
      });
      expect(geo.activeTab).toBe("timezone");
      expect(geo.earthOrbit.dayOfYear).toBe(365);
      expect(geo.earthOrbit.observerLatDeg).toBe(90);
      expect(geo.timezone.baseHour).toBe(23);
      expect(geo.timezone.baseDateStr).toBe(
        createDefaultGeographyAstronomyLabState().timezone.baseDateStr,
      );
    });
  });

  describe("1. physics-em-thermo-lab：电磁场、法拉第感应、洛伦兹力与理想气体引擎", () => {
    it("静电场库仑定律与电势精确，电场线追踪与磁场翻转方向正确", () => {
      // 单点电荷 q = +1 μC 位于 (200, 160)，在右侧 1m (300, 160) 处 E ≈ k*q/1^2 ≈ 8987.55 N/C
      const charges = [{ id: "q1", x: 200, y: 160, qUc: 1 }];
      const sample = evaluateElectricField(charges, 300, 160);
      expect(sample.ex).toBeGreaterThan(0);
      expect(Math.abs(sample.ey)).toBeLessThan(1e-6);
      expect(sample.magnitude).toBeCloseTo((COULOMB_K * 1e-6) / Math.pow(1.0025, 1.5), 2);
      expect(sample.potentialV).toBeGreaterThan(8000);

      const lines = traceElectricFieldLines(
        [
          { id: "q1", x: 210, y: 160, qUc: 4 },
          { id: "q2", x: 390, y: 160, qUc: -4 },
        ],
        600,
        320,
      );
      expect(lines.length).toBeGreaterThanOrEqual(6);
      expect(sampleElectricVectorGrid(charges).length).toBeGreaterThan(20);

      const magNormal = evaluateMagneticField("bar", false, 300, 160);
      const magFlipped = evaluateMagneticField("bar", true, 300, 160);
      expect(magNormal.bx).toBeGreaterThan(0);
      expect(magFlipped.bx).toBeLessThan(0);
    });

    it("法拉第电磁感应满足 ε = -N·ΔΦ/Δt 与磁通量中心极值", () => {
      const fluxCenter = computeCoilFluxMwb(0, 1.0, false);
      const fluxFar = computeCoilFluxMwb(0.9, 1.0, false);
      expect(fluxCenter).toBeGreaterThan(fluxFar);

      const ind = evaluateFaradayInduction({
        coilTurns: 8,
        fieldStrengthT: 1.5,
        magnetFlipped: false,
        prevMagnetX: -0.6,
        nextMagnetX: -0.2,
        dtSec: 0.05,
      });
      // 磁通量增大，感应电动势为负（楞次定律阻碍磁通量增加）
      expect(ind.emfV).toBeLessThan(0);
      expect(ind.bulbBrightness).toBeGreaterThan(0);
      expect(ind.lenzNote).toContain("阻碍");
    });

    it("带电粒子洛伦兹力回旋半径 R = mv/(qB)、周期与速度选择器 v = E/B 精确", () => {
      const res = solveLorentzMotion({
        fieldMode: "magnetic",
        chargeE: 1,
        massU: 1,
        v0Kms: 200,
        magneticB_mT: 50,
        electricE_kVm: 10,
      });
      // v_sel = E / B = 10000 / 0.05 = 200000 m/s = 200 km/s
      expect(res.selectorVelocityKms).toBeCloseTo(200, 3);
      expect(res.selectorBalanced).toBe(true);
      expect(res.cyclotronRadiusM).toBeGreaterThan(0.03);
      expect(res.cyclotronPeriodUs).toBeGreaterThan(1);
      expect(res.trajectory.length).toBeGreaterThan(30);

      const electricRes = solveLorentzMotion({
        fieldMode: "electric",
        chargeE: -1,
        massU: 0.00055,
        v0Kms: 300,
        magneticB_mT: 20,
        electricE_kVm: 20,
      });
      // 负电荷在向下匀强电场中向上偏转（y 减小）
      const lastPt = electricRes.trajectory[electricRes.trajectory.length - 1];
      expect(lastPt.y).toBeLessThan(160);
    });

    it("理想气体满足 PV = nRT，升温使方均根速率增大且麦克斯韦分布与 P-V 曲线有效", () => {
      const g300 = computeIdealGasMetrics(2, 300, 20);
      const g600 = computeIdealGasMetrics(2, 600, 20);
      expect(g300.pressureKpa).toBeCloseTo((2 * GAS_R * 300) / 20, 4);
      expect(g600.pressureKpa).toBeCloseTo(g300.pressureKpa * 2, 4);
      expect(g600.vRmsMs).toBeCloseTo(g300.vRmsMs * Math.SQRT2, 3);
      expect(sampleMaxwellSpeedDistribution(300, 14)).toHaveLength(14);
      expect(sampleThermodynamicPvCurve("adiabatic", 2, 300, 20).length).toBeGreaterThan(10);
    });
  });

  describe("2. biology-lab：显微镜质壁分离、孟德尔庞氏方格、64 密码子翻译与酶光合曲线", () => {
    it("虚拟显微镜倍率、准焦模糊度与质壁分离渗透压计算准确", () => {
      const sharp = computeMicroscopeOptics({
        specimenId: "onion-plasmolysis",
        objectiveMag: 40,
        coarseFocus: 50,
        fineFocus: 50,
        solutionTonicity: "hypertonic",
      });
      expect(sharp.totalMagnification).toBe(400);
      expect(sharp.blurPx).toBe(0);
      expect(sharp.sharpnessScore).toBe(100);
      expect(sharp.protoplastScale).toBeLessThan(0.8);

      const blurry = computeMicroscopeOptics({
        specimenId: "plant",
        objectiveMag: 100,
        coarseFocus: 10,
        fineFocus: 90,
        solutionTonicity: "isotonic",
      });
      expect(blurry.blurPx).toBeGreaterThan(4);
      expect(blurry.sharpnessScore).toBeLessThan(50);
    });

    it("庞氏方格准确支持单基因 3:1、ABO 血型与双基因 9:3:3:1，并支持千次随机模拟", () => {
      const mono = buildPunnettSquare("monohybrid", "Aa", "Aa");
      expect(mono.cells).toHaveLength(4);
      expect(mono.phenotypeRatios[0].ratioPercent).toBe(75);
      expect(mono.phenotypeRatios[1].ratioPercent).toBe(25);

      const abo = buildPunnettSquare("abo", "IAi", "IBi");
      expect(abo.phenotypeRatios.map((p) => p.label).sort()).toEqual([
        "A 型血",
        "AB 型血",
        "B 型血",
        "O 型血",
      ]);

      const di = buildPunnettSquare("dihybrid", "YyRr", "YyRr");
      expect(di.cells).toHaveLength(16);
      expect(di.phenotypeRatios.map((p) => p.count)).toEqual([9, 3, 3, 1]);

      const sim = simulateGeneticCrossTrials(di, 1000);
      const total = sim.reduce((acc, item) => acc + item.count, 0);
      expect(total).toBe(1000);
    });

    it("内置完整 64 密码子表，准确完成 DNA 复制/转录/翻译与四类点突变判定", () => {
      expect(Object.keys(CODON_TABLE)).toHaveLength(64);
      expect(CODON_TABLE.AUG.isStart).toBe(true);
      expect(CODON_TABLE.UAA.isStop).toBe(true);
      expect(CODON_TABLE.UAG.isStop).toBe(true);
      expect(CODON_TABLE.UGA.isStop).toBe(true);

      // 模板链 TAC GGA CTA CCG ATT -> mRNA AUG CCU GAU GGC UAA -> Met-Pro-Asp-Gly (STOP)
      const wild = analyzeDnaCentralDogma({
        templateStrand: "TACGGACTACCGATT",
        mutationKind: "none",
        mutationIndex: 0,
        mutationBase: "A",
      });
      expect(wild.mrnaStrand).toBe("AUGCCUGAUGGCUAA");
      expect(wild.wildTypeProtein).toEqual(["Met", "Pro", "Asp", "Gly"]);
      expect(wild.basePairs[0].hydrogenBonds).toBe(2); // T-A = 2 氢键
      expect(wild.basePairs[2].hydrogenBonds).toBe(3); // C-G = 3 氢键

      // 同义突变：第 6 位 A -> G（CCU -> CCC 均为 Pro）
      const syn = analyzeDnaCentralDogma({
        templateStrand: "TACGGACTACCGATT",
        mutationKind: "substitution",
        mutationIndex: 5,
        mutationBase: "G",
      });
      expect(syn.mutationEffect).toBe("synonymous");

      // 错义突变：第 4 位 G -> T（CCU -> ACU，Pro -> Thr）
      const mis = analyzeDnaCentralDogma({
        templateStrand: "TACGGACTACCGATT",
        mutationKind: "substitution",
        mutationIndex: 3,
        mutationBase: "T",
      });
      expect(mis.mutationEffect).toBe("missense");

      // 移码突变：插入 1 个碱基
      const fs = analyzeDnaCentralDogma({
        templateStrand: "TACGGACTACCGATT",
        mutationKind: "insertion",
        mutationIndex: 4,
        mutationBase: "A",
      });
      expect(fs.mutationEffect).toBe("frameshift");
    });

    it("酶促米氏方程区分竞争性/非竞争性抑制与高温失活，光合作用准确计算光补偿点", () => {
      const base = solveEnzymeKinetics({
        temperatureC: 37,
        pH: 7,
        substrateConc: 40,
        inhibitor: "none",
      });
      const comp = solveEnzymeKinetics({
        temperatureC: 37,
        pH: 7,
        substrateConc: 40,
        inhibitor: "competitive",
      });
      const noncomp = solveEnzymeKinetics({
        temperatureC: 37,
        pH: 7,
        substrateConc: 40,
        inhibitor: "noncompetitive",
      });
      const hot = solveEnzymeKinetics({
        temperatureC: 70,
        pH: 7,
        substrateConc: 40,
        inhibitor: "none",
      });

      expect(comp.effectiveKm).toBeGreaterThan(base.effectiveKm);
      expect(noncomp.effectiveVmax).toBeLessThan(base.effectiveVmax);
      expect(hot.isDenatured).toBe(true);
      expect(hot.currentRate).toBe(0);

      const photo = solvePhotosynthesisRespiration({
        lightIntensity: 60,
        co2ConcPpm: 400,
        photoTempC: 25,
      });
      expect(photo.netPhotoRate).toBeCloseTo(photo.grossPhotoRate - photo.respirationRate, 5);
      expect(photo.lightCompensationPoint).toBeGreaterThan(0);
      expect(photo.lightCompensationPoint).toBeLessThan(photo.lightSaturationPoint);
    });
  });

  describe("3. geography-astronomy-lab：太阳高度角、等高线剖面、环流板块与全球时区引擎", () => {
    it("春分/夏至太阳直射点、正午太阳高度角与北极圈极昼计算精确", () => {
      // 春分 day=80：赤道正午太阳高度角 = 90°，全球昼夜平分 12h
      const eq = computeSolarMetrics({ dayOfYear: 80, obliquityDeg: 23.44, observerLatDeg: 0 });
      expect(Math.abs(eq.solarDeclinationDeg)).toBeLessThan(0.5);
      expect(eq.noonAltitudeDeg).toBeCloseTo(90, 0);
      expect(eq.daylightHours).toBeCloseTo(12, 1);

      // 夏至 day=172：北极圈（66.6°N）出现极昼
      const summerArctic = computeSolarMetrics({
        dayOfYear: 172,
        obliquityDeg: 23.44,
        observerLatDeg: 67,
      });
      expect(summerArctic.solarDeclinationDeg).toBeGreaterThan(23);
      expect(summerArctic.polarState).toBe("polar-day");
      expect(summerArctic.daylightHours).toBe(24);
    });

    it("等高线地形高程函数与 A-B 剖面相对高差、陡崖大坡度计算准确", () => {
      expect(evaluateTerrainElevation("peak", 50, 50)).toBeGreaterThan(
        evaluateTerrainElevation("peak", 10, 10),
      );
      expect(evaluateTerrainElevation("basin", 50, 50)).toBeLessThan(
        evaluateTerrainElevation("basin", 10, 10),
      );

      const cliffProf = generateTerrainProfile({
        terrainId: "cliff",
        pointAX: 20,
        pointAY: 50,
        pointBX: 80,
        pointBY: 50,
      });
      expect(cliffProf.relativeHeightM).toBeGreaterThan(300);
      expect(cliffProf.maxSlopeDeg).toBeGreaterThan(30);
    });

    it("气压带风带季节偏移、洋流板块词典与全球时区/国际日界线换算准确", () => {
      expect(computeWindBeltSeasonShiftDeg(7)).toBeGreaterThan(0);
      expect(computeWindBeltSeasonShiftDeg(1)).toBeLessThan(0);
      expect(CIRCULATION_FEATURES.length).toBeGreaterThanOrEqual(10);

      // 北京（东八区）10:00 -> 伦敦（中时区）02:00，纽约（西五区）前一日 21:00
      const world = convertWorldTimes({
        baseCityId: "beijing",
        baseHour: 10,
        baseMinute: 0,
        baseDateStr: "2026-06-21",
      });
      const london = world.find((w) => w.city.id === "london");
      const ny = world.find((w) => w.city.id === "new-york");
      expect(london?.zoneTimeStr).toBe("02:00");
      expect(ny?.zoneTimeStr).toBe("21:00");
      expect(ny?.dayShift).toBe(-1);

      // 北京 10:00 飞往纽约 14 小时：UTC 02:00 + 14h = UTC 16:00 -> 纽约 UTC-5 当日 11:00
      const flight = computeFlightArrival({
        originCityId: "beijing",
        destCityId: "new-york",
        baseHour: 10,
        baseMinute: 0,
        baseDateStr: "2026-06-21",
        flightHours: 14,
      });
      expect(flight.arrivalStr).toBe("11:00");
      expect(flight.arrivalDateStr).toBe("2026-06-21");
      expect(flight.crossesDateline).toBe(true);
    });
  });

  describe("4. 三款新插件全 12 个 Tab SSR 渲染完整性验证", () => {
    it("physics-em-thermo-lab 全部 4 个 Tab SSR 渲染正常", () => {
      for (const tab of ["fields", "faraday", "lorentz", "gas"] as const) {
        const html = renderToStaticMarkup(
          React.createElement(PhysicsEmThermoLabPlugin, {
            theme: "light",
            subject: "物理",
            mode: "interactive",
            initialState: { activeTab: tab },
          }),
        );
        expect(html).toContain('data-testid="physics-em-thermo-lab-plugin"');
        expect(html).toContain(`data-testid="em-thermo-${tab}-view"`);
        expect(html).toContain('data-workspace-layout="canvas-top-two-col"');
      }
    });

    it("biology-lab 全部 4 个 Tab SSR 渲染正常", () => {
      for (const tab of ["microscope", "genetics", "dna", "enzyme-photo"] as const) {
        const html = renderToStaticMarkup(
          React.createElement(BiologyLabPlugin, {
            theme: "dark",
            subject: "生物",
            mode: "interactive",
            initialState: { activeTab: tab },
          }),
        );
        expect(html).toContain('data-testid="biology-lab-plugin"');
        expect(html).toContain(`data-testid="bio-${tab}-view"`);
        expect(html).toContain('data-workspace-layout="canvas-top-two-col"');
      }
    });

    it("geography-astronomy-lab 全部 4 个 Tab SSR 渲染正常", () => {
      for (const tab of ["earth-orbit", "contour", "circulation", "timezone"] as const) {
        const html = renderToStaticMarkup(
          React.createElement(GeographyAstronomyLabPlugin, {
            theme: "light",
            subject: "地理",
            mode: "interactive",
            initialState: { activeTab: tab },
          }),
        );
        expect(html).toContain('data-testid="geography-astronomy-lab-plugin"');
        expect(html).toContain(`data-testid="geo-${tab}-view"`);
        expect(html).toContain('data-workspace-layout="canvas-top-two-col"');
      }
    });

    it("生物显微镜深色模式暗场适配、细胞器中文标注及 DNA 突变判定中文化正确", () => {
      expect(formatMutationEffectZh("none")).toBe("无突变");
      expect(formatMutationEffectZh("synonymous")).toBe("同义突变");
      expect(formatMutationEffectZh("silent")).toBe("同义突变");
      expect(formatMutationEffectZh("missense")).toBe("错义突变");
      expect(formatMutationEffectZh("nonsense")).toBe("无义突变");
      expect(formatMutationEffectZh("frameshift")).toBe("移码突变");

      const darkMicroscopeHtml = renderToStaticMarkup(
        React.createElement(BiologyLabPlugin, {
          theme: "dark",
          subject: "生物",
          mode: "interactive",
          initialState: { activeTab: "microscope", microscope: { specimenId: "plant" } },
        }),
      );
      expect(darkMicroscopeHtml).toContain('data-microscope-theme="dark"');
      expect(darkMicroscopeHtml).toContain("var(--ll-desk-deep, #111413)");
      expect(darkMicroscopeHtml).toContain('data-testid="bio-microscope-labels"');
      for (const label of ["细胞壁", "细胞膜", "细胞核", "线粒体", "叶绿体", "内质网", "液泡", "高尔基体"]) {
        expect(darkMicroscopeHtml).toContain(label);
      }

      const dnaHtml = renderToStaticMarkup(
        React.createElement(BiologyLabPlugin, {
          theme: "light",
          subject: "生物",
          mode: "interactive",
          initialState: { activeTab: "dna" },
        }),
      );
      expect(dnaHtml).toContain("突变判定：无突变");
      expect(dnaHtml).not.toContain("突变判定：none");
    });

    it("物理电磁与热力学 P-V 图表过程名称中文化并包含 P/V 坐标轴与参考网格", () => {
      const cases = [
        ["isochoric", "等容过程"],
        ["isobaric", "等压过程"],
        ["isothermal", "等温过程"],
        ["adiabatic", "绝热过程"],
      ] as const;
      for (const [processType, expectedZh] of cases) {
        const html = renderToStaticMarkup(
          React.createElement(PhysicsEmThermoLabPlugin, {
            theme: "light",
            subject: "物理",
            mode: "interactive",
            initialState: { activeTab: "gas", gas: { processType } },
          }),
        );
        expect(html).toContain(`P-V 热力学过程轨迹（${expectedZh}）`);
        expect(html).not.toContain(`（${processType}）`);
        expect(html).toContain('data-testid="em-gas-pv-chart"');
        expect(html).toContain("pv-axis-arrow");
        expect(html).toContain("体积 V (L)");
      }
    });

    it("地理天文地球公转节气标签与夏至位置地球圆球保持安全间距不重叠", () => {
      const html = renderToStaticMarkup(
        React.createElement(GeographyAstronomyLabPlugin, {
          theme: "light",
          subject: "地理",
          mode: "interactive",
          initialState: { activeTab: "earth-orbit", earthOrbit: { dayOfYear: 172 } },
        }),
      );
      // 夏至标签 y=62，椭圆顶部地球圆心 y=152-62=90、半径 11 -> 顶部边缘 y=79，留出 >= 15px 间距
      expect(html).toContain('y="62"');
      expect(html).toContain('data-testid="geo-solar-term-summer"');
      expect(html).toContain('data-testid="geo-solar-term-winter"');
      expect(html).toContain('data-testid="geo-solar-term-spring"');
      expect(html).toContain('data-testid="geo-solar-term-autumn"');
    });

    it("物理力学斜面受力图包含微调后的质量与摩擦力标注", () => {
      const html = renderToStaticMarkup(
        React.createElement(PhysicsMechanicsLabPlugin, {
          theme: "light",
          subject: "物理",
          mode: "interactive",
          initialState: { activeTab: "incline" },
        }),
      );
      expect(html).toContain('data-testid="mechanics-incline-mass-label"');
      expect(html).toContain('data-testid="mechanics-incline-friction-label"');
    });
  });
});
