/**
 * TriEduOS 学科互动教具插件系统统一入口（仅导出轻量协议、注册表、编解码与宿主组件，严禁静态导出插件实现）。
 */
export type {
  BoardViewport,
  BuiltinSubjectToolId,
  CircuitComponentConfig,
  CircuitLabToolState,
  CircuitPresetId,
  ElementCategoryKey,
  FunctionCurveItem,
  GeometryFunctionBoardState,
  GeometryPresetId,
  GeometryShapeItem,
  ParameterSliderItem,
  PeriodicTableToolState,
  SubjectTag,
  SubjectToolContextProps,
  SubjectToolId,
  SubjectToolMode,
  SubjectToolOpenInWorkbenchPayload,
  SubjectToolPlugin,
  SubjectToolRole,
  SubjectToolStateMap,
  SubjectToolTheme,
} from "./types";

export {
  createCircuitPresetComponents,
  createDefaultCircuitLabState,
  createDefaultGeometryBoardState,
  createDefaultPeriodicTableState,
  deserializeCircuitLabState,
  deserializeGeometryBoardState,
  deserializePeriodicTableState,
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
