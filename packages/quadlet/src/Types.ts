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
  BuildSecret,
  CommonTypedProps,
  HealthCheck,
  HealthOnFailure,
  NetworkAttachment,
  NetworkSubnet,
  PortMapping,
  QuadletInstall,
  QuadletRef,
  QuadletSettings,
  SecretMount,
  SecretRef,
  SharedTypedProps,
  StartupHealthCheck,
  TmpfsMount,
  TypedBuildProps,
  TypedContainerProps,
  TypedKubeProps,
  TypedNetworkProps,
  TypedPodProps,
  TypedPullProps,
  TypedVolumeProps,
  VolumeMount,
} from "./internal/typed.ts";
