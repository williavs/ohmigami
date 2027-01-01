// Public entry point for src/wiring/.
export { BASICS_GROUP_ID, HOBBY_BASICS_IDS, HOBBY_BASICS_ORDER, HOBBY_BASICS_SET, isHobbyBasic } from './basics.ts';
export { classifyCatalog, inspectEntry, inspectPartWiring, resolveRelaySpec } from './catalog.ts';
export {
  NAMED_PART_BY_ID,
  NAMED_PART_SPECS,
  PINOUT_FAMILIES,
  isGenericPinHeader,
  packageChoicesFor,
  type NamedPartSpec,
  type NamedWiringFamily,
  type PackageChoiceGroup,
  type PinoutFamilyId,
} from './named-parts.ts';
export { planCircuit, rewireExistingSpec } from './plan.ts';
export { WiringWorkerClient } from './run.ts';
export {
  PLAIN_KIND_GROUPS,
  SEARCH_SYNONYMS,
  buildSearchable,
  matchQueryScore,
  normQuery,
  plainGroupForKind,
  type SearchableItem,
} from './synonyms.ts';
export {
  BATTERY_TABLE,
  BOARD_PROFILES,
  DCDC_78XX_IDS,
  DISPLAY_TABLE,
  HELPERS,
  HIGH_VOLTAGE_BUZZERS,
  NUMBERED_RELAY_TABLE,
  SENSOR_TABLE,
  classifyPinLabel,
  isMainsPart,
  type BoardProfile,
} from './tables.ts';
export type {
  AddedPartNote,
  CatalogWiringSummary,
  ElectricalSummary,
  OpenPinNote,
  PartWiringInfo,
  PickItem,
  PinJob,
  WirePlanOk,
  WirePlanOptions,
  WirePlanRefusal,
  WirePlanResult,
  WiringProgram,
  WiringStatus,
} from './types.ts';
