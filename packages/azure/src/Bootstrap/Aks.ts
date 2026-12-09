/**
 * Runtime bootstrap for Effect-native `Kubernetes.Deployment` and
 * `Kubernetes.Job` workloads on AKS (`Azure.ContainerService.ManagedCluster`),
 * on the shared container runtime path. Credentials come from the pod's
 * Microsoft Entra Workload ID (the token file the AKS workload identity
 * webhook projects into the pod).
 */
import { fromManagedIdentity } from "@distilled.cloud/azure/Credentials";
import {
  bootstrap as run,
  type ContainerMode,
  type ContainerPlatformLayers,
} from "alchemy/Runtime/ContainerProcess";

export const bootstrap = <E>(
  entrypoint: unknown,
  platform: ContainerPlatformLayers<E>,
  mode: ContainerMode,
) =>
  run(
    entrypoint,
    platform,
    mode,
    fromManagedIdentity(),
    mode === "server" ? "AKS Kubernetes Deployment" : "AKS Kubernetes Job",
  );
