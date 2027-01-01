/**
 * TriEduOS 学科互动教具插件系统统一入口（仅导出轻量协议、注册表、编解码与宿主组件，严禁静态导出插件实现）。
 */
export type {
  BoardViewport,
  BuiltinSubjectToolId,
  ChemistrySolutionLabState,
  ChemistrySolutionTab,
  CircuitComponentConfig,
  CircuitLabToolState,
  CircuitPresetId,
  CircuitSourceMode,
  ElementCategoryKey,
  ElementPhaseFilter,
  FunctionCurveItem,
  FunctionGrapherToolState,
  GeometryFunctionBoardState,
  GeometryPresetId,
  GeometryShapeItem,
  GraphCoordinateMode,
  GraphCurveColor,
  GraphCurveItem,
  GraphIntegralConfig,
  IndicatorId,
  LensType,
  MechanicsExperimentTab,
  OpticsExperimentTab,
  ParameterSliderItem,
  PeriodicTableToolState,
  PhysicsMechanicsLabState,
  PhysicsOpticsLabState,
  SciCalcHistoryItem,
  SoluteId,
  SubjectTag,
  SubjectToolContextProps,
  SubjectToolId,
  SubjectToolMode,
  SubjectToolOpenInWorkbenchPayload,
  SubjectToolPlugin,
  SubjectToolRole,
  SubjectToolStateMap,
  SubjectToolTheme,
  TitrationAnalyteId,
  TitrationTitrantId,
} from "./types";

export {
  createCircuitPresetComponents,
  createDefaultChemistrySolutionLabState,
  createDefaultCircuitLabState,
  createDefaultFunctionGrapherState,
  createDefaultGeometryBoardState,
  createDefaultPeriodicTableState,
  createDefaultPhysicsMechanicsLabState,
  createDefaultPhysicsOpticsLabState,
  deserializeChemistrySolutionLabState,
  deserializeCircuitLabState,
  deserializeFunctionGrapherState,
  deserializeGeometryBoardState,
  deserializePeriodicTableState,
  deserializePhysicsMechanicsLabState,
  deserializePhysicsOpticsLabState,
  serializeToolStateSafe,
} from "./state";

export {
  BUILTIN_SUBJECT_TOOL_IDS,
  filterSubjectToolSlashCommands,
  getSubjectTagLabel,
  getSubjectToolPlugin,
  listSubjectToolPlugins,
  normalizeSubjectTag,
  partitionSubjectToolPluginsBySubject,
  registerSubjectToolPlugin,
  unregisterSubjectToolPlugin,
  type PartitionedSubjectTools,
} from "./registry";

export {
  extractSubjectToolBlocks,
  parseSubjectToolBlocks,
  removeSubjectToolBlockAt,
  replaceSubjectToolBlockAt,
  serializeSubjectToolBlock,
  stripSubjectToolBlocksForSpeech,
  type SubjectToolBlockMatch,
  type SubjectToolBlockPayload,
  type SubjectToolContentSegment,
} from "./block-codec";

export { SubjectToolHost, type SubjectToolHostProps } from "./SubjectToolHost";
export {
  SubjectToolContentRenderer,
  type SubjectToolContentRendererProps,
} from "./SubjectToolContentRenderer";
export {
  OPEN_SUBJECT_TOOL_WORKBENCH_EVENT,
  openSubjectToolWorkbench,
  type SubjectToolWorkbenchLaunchPayload,
} from "./workbench-bus";
export {
  SubjectToolWorkspaceLayout,
  type SubjectToolWorkspaceLayoutProps,
} from "./SubjectToolWorkspaceLayout";
export {
  clientDeltaToMathDelta,
  clientPointToMath,
  clientPointToSvgPoint,
  svgPointToMath,
  useSvgCanvasInteraction,
  type Point2D,
  type SvgElementCoordinateSource,
  type SvgScreenCtmLike,
  type UseSvgCanvasInteractionOptions,
} from "./useSvgCanvasInteraction";
