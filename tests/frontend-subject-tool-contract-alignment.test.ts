import { describe, expect, it } from "vitest";
import {
  deserializeBiologyLabState,
  deserializeChemistrySolutionLabState,
  deserializeCircuitLabState,
  deserializeFunctionGrapherState,
  deserializeGeographyAstronomyLabState,
  deserializeGeometryBoardState,
  deserializePeriodicTableState,
  deserializePhysicsEmThermoLabState,
  deserializePhysicsMechanicsLabState,
  deserializePhysicsOpticsLabState,
} from "@/features/subject-tools/state";

/**
 * 与 Go 后端 `server/internal/subjecttool/subjecttool_test.go` 中
 * `TestValidateAndSanitize_AllTenToolsContractAlignment` 使用完全一致的 10 款教具 JSON 样本，
 * 验证后端清洗输出可被前端 `state.ts` 完整无损反序列化。
 */
describe("全学科 10 款教具前后端嵌套状态契约对齐回归测试", () => {
  it("1. periodic-table 完整保留 phaseFilter / periodFilter / groupFilter / formulaInput", () => {
    const sample = {
      highlightedElements: ["Fe", "Cu", "Zn"],
      selectedElement: "Fe",
      categoryFilter: "transition-metal",
      searchQuery: "铁",
      phaseFilter: "solid",
      periodFilter: 4,
      groupFilter: 8,
      formulaInput: "Fe2O3",
    };
    const state = deserializePeriodicTableState(sample);
    expect(state).toEqual(sample);
  });

  it("2. math-function-grapher 完整保留极坐标/参数方程、积分、导数及 purple/teal 颜色", () => {
    const sample = {
      coordinateMode: "parametric",
      viewport: { xMin: -6, xMax: 6, yMin: -6, yMax: 6 },
      curves: [
        {
          id: "curve-1",
          expression: "3*cos(t)",
          expressionY: "2*sin(t)",
          color: "purple",
          visible: true,
          label: "椭圆",
          showDerivative: true,
          tMin: 0,
          tMax: 6.28,
        },
        {
          id: "curve-2",
          expression: "sin(x)",
          color: "teal",
          visible: true,
          showDerivative: false,
        },
      ],
      parameters: [{ name: "a", value: 2, min: -5, max: 5, step: 0.5 }],
      showKeyPoints: false,
      integral: { enabled: true, curveId: "curve-2", x1: 0, x2: 3.14 },
      angleMode: "deg",
    };
    const state = deserializeFunctionGrapherState(sample);
    expect(state.coordinateMode).toBe("parametric");
    expect(state.showKeyPoints).toBe(false);
    expect(state.angleMode).toBe("deg");
    expect(state.curves).toHaveLength(2);
    expect(state.curves[0]).toMatchObject({
      id: "curve-1",
      expression: "3*cos(t)",
      expressionY: "2*sin(t)",
      color: "purple",
      showDerivative: true,
      tMin: 0,
      tMax: 6.28,
    });
    expect(state.curves[1]).toMatchObject({
      id: "curve-2",
      color: "teal",
      showDerivative: false,
    });
    expect(state.integral).toEqual({
      enabled: true,
      curveId: "curve-2",
      x1: 0,
      x2: 3.14,
    });
  });

  it("3. geometry-function-board 完整保留 circumcircle / incircle 与 dynamicScene", () => {
    const sample = {
      presetId: "circumcircle",
      viewport: { xMin: -6, xMax: 6, yMin: -5, yMax: 7 },
      functions: [],
      parameters: [],
      shapes: [],
      dynamicScene: {
        objects: [
          { id: "pA", kind: "free-point", x: -3, y: -1, label: "A" },
          { id: "pB", kind: "free-point", x: 3, y: -1, label: "B" },
          { id: "pC", kind: "free-point", x: 0, y: 3.5, label: "C" },
          { id: "tri", kind: "polygon", pointIds: ["pA", "pB", "pC"], showMetrics: true },
        ],
      },
    };
    const state = deserializeGeometryBoardState(sample);
    expect(state.presetId).toBe("circumcircle");
    expect(state.dynamicScene).toEqual(sample.dynamicScene);

    const incircleState = deserializeGeometryBoardState({ presetId: "incircle" });
    expect(incircleState.presetId).toBe("incircle");
  });

  it("4. circuit-lab 完整保留 sourceMode 与 acFrequencyHz", () => {
    const sample = {
      presetId: "mixed",
      sourceMode: "ac",
      acFrequencyHz: 60,
      voltageV: 12,
      mainSwitchClosed: true,
      branchSwitchClosed: false,
      components: [{ id: "r1", kind: "resistor", label: "R1", resistanceOhm: 8 }],
    };
    const state = deserializeCircuitLabState(sample);
    expect(state.presetId).toBe("mixed");
    expect(state.sourceMode).toBe("ac");
    expect(state.acFrequencyHz).toBe(60);
    expect(state.voltageV).toBe(12);
    expect(state.branchSwitchClosed).toBe(false);
    expect(state.components.find((c) => c.id === "r1")?.resistanceOhm).toBe(8);
  });

  it("5. physics-mechanics-lab 完整保留 activeTab 与 incline / pendulum / projectile 嵌套子对象", () => {
    const sample = {
      activeTab: "projectile",
      incline: { angleDeg: 35, massKg: 5, frictionCoeff: 0.25, gravity: 9.8 },
      pendulum: { lengthM: 1.8, massKg: 2, initialAngleDeg: 40, damping: 0.1, gravity: 9.8 },
      projectile: { v0: 28, angleDeg: 50, h0: 10, gravity: 9.8, airDragEnabled: true },
    };
    expect(deserializePhysicsMechanicsLabState(sample)).toEqual(sample);
  });

  it("6. physics-optics-lab 完整保留 activeTab 与 lens / refraction 嵌套子对象", () => {
    const sample = {
      activeTab: "refraction",
      lens: { lensType: "concave", objectDistanceCm: 22, focalLengthCm: 12, objectHeightCm: 5 },
      refraction: { incidentAngleDeg: 42, n1: 1.33, n2: 1.52 },
    };
    expect(deserializePhysicsOpticsLabState(sample)).toEqual(sample);
  });

  it("7. chemistry-solution-lab 完整保留 activeTab 与 titration / solubility 嵌套子对象", () => {
    const sample = {
      activeTab: "solubility",
      titration: {
        analyteId: "ch3cooh",
        titrantId: "naoh",
        analyteConcM: 0.2,
        analyteVolMl: 30,
        titrantConcM: 0.15,
        titrantVolMl: 18,
        addedWaterMl: 20,
        indicatorId: "methyl-orange",
      },
      solubility: {
        soluteId: "kmno4",
        soluteMoles: 0.6,
        solventVolL: 0.8,
      },
    };
    expect(deserializeChemistrySolutionLabState(sample)).toEqual(sample);
  });

  it("8. physics-em-thermo-lab 完整保留 activeTab 与 fields / faraday / lorentz / gas 嵌套子对象", () => {
    const sample = {
      activeTab: "lorentz",
      fields: {
        subMode: "magnet",
        magnetSource: "solenoid",
        magnetFlipped: true,
        charges: [{ id: "q1", x: 180, y: 150, qUc: 6 }],
        probeX: 260,
        probeY: 140,
        compassX: 320,
        compassY: 120,
        showFieldLines: true,
        showEquipotentials: false,
        showVectors: true,
      },
      faraday: {
        coilTurns: 8,
        fieldStrengthT: 1.6,
        magnetX: 0.4,
        magnetFlipped: true,
        autoOscillate: true,
      },
      lorentz: {
        fieldMode: "velocity-selector",
        particlePreset: "alpha",
        chargeE: 2,
        massU: 4,
        v0Kms: 250,
        magneticB_mT: 40,
        electricE_kVm: 35,
      },
      gas: {
        processType: "isothermal",
        moles: 2.5,
        temperatureK: 420,
        volumeL: 15,
      },
    };
    expect(deserializePhysicsEmThermoLabState(sample)).toEqual(sample);
  });

  it("9. biology-lab 完整保留 activeTab 与 microscope / genetics / dna / enzymePhoto 嵌套子对象", () => {
    const sample = {
      activeTab: "enzyme-photo",
      microscope: {
        specimenId: "onion-plasmolysis",
        objectiveMag: 100,
        coarseFocus: 62,
        fineFocus: 48,
        apertureBrightness: 75,
        solutionTonicity: "hypertonic",
        selectedOrganelleId: "vacuole",
      },
      genetics: { mode: "dihybrid", parent1Genotype: "AaBb", parent2Genotype: "Aabb" },
      dna: {
        templateStrand: "ATGGCCATTGTA",
        mutationKind: "substitution",
        mutationIndex: 6,
        mutationBase: "G",
      },
      enzymePhoto: {
        subMode: "photosynthesis",
        temperatureC: 40,
        pH: 6.5,
        substrateConc: 70,
        inhibitor: "competitive",
        lightIntensity: 85,
        co2ConcPpm: 650,
        photoTempC: 28,
      },
    };
    expect(deserializeBiologyLabState(sample)).toEqual(sample);
  });

  it("10. geography-astronomy-lab 完整保留 activeTab 与 earthOrbit / contour / circulation / timezone 嵌套子对象", () => {
    const sample = {
      activeTab: "timezone",
      earthOrbit: { dayOfYear: 355, obliquityDeg: 23.44, observerLatDeg: 40 },
      contour: { terrainId: "saddle", pointAX: 20, pointAY: 30, pointBX: 80, pointBY: 70 },
      circulation: {
        layerMode: "ocean-currents",
        seasonMonth: 1,
        selectedFeatureId: "kuroshio",
      },
      timezone: {
        baseCityId: "tokyo",
        baseHour: 14,
        baseMinute: 30,
        baseDateStr: "2026-12-22",
        destCityId: "london",
        flightHours: 13.5,
      },
    };
    expect(deserializeGeographyAstronomyLabState(sample)).toEqual(sample);
  });
});
