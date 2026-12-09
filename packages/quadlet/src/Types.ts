/** The props, attributes and typed sections shared by every Quadlet resource. */
export type {
  CompanionAttributes,
  QuadletAttributes,
  QuadletLookup,
  QuadletProps,
  QuadletSection,
  QuadletValue,
} from "./internal/quadlet.ts";
export type { BuildSource, RegistryAuth } from "./internal/stage.ts";
export type { UnitScope, UnitState } from "./internal/systemctl.ts";
export type {
  HealthCheck,
  HealthOnFailure,
  NetworkAttachment,
  PortMapping,
  QuadletRef,
  SecretMount,
  SecretRef,
  SharedTypedProps,
  TmpfsMount,
  TypedContainerProps,
  VolumeMount,
} from "./internal/typed.ts";
