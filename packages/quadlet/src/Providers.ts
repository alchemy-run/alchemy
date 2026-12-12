import * as Provider from "alchemy/Provider";
import * as Layer from "effect/Layer";
import { Artifact, ArtifactProvider } from "./Artifact.ts";
import { Build, BuildProvider } from "./Build.ts";
import { Container, ContainerProvider } from "./Container.ts";
import { Image, ImageProvider } from "./Image.ts";
import { QuadletTransports } from "./internal/host.ts";
import { Kube, KubeProvider } from "./Kube.ts";
import { Network, NetworkProvider } from "./Network.ts";
import { Pod, PodProvider } from "./Pod.ts";
import { Secret, SecretProvider } from "./Secret.ts";
import { Volume, VolumeProvider } from "./Volume.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Quadlet") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Registers the Quadlet resource providers.
 *
 * Files are written to, and observed on, the machine each resource's `host`
 * names, and on the machine that runs the deploy when it has none.
 *
 * ```typescript
 * providers: Quadlet.providers(),
 * ```
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([Container, Pod, Network, Volume, Secret, Image, Build, Kube, Artifact]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ContainerProvider(),
        PodProvider(),
        NetworkProvider(),
        VolumeProvider(),
        SecretProvider(),
        ImageProvider(),
        BuildProvider(),
        KubeProvider(),
        ArtifactProvider(),
      ).pipe(
        // One set of transports for every provider: an SSH connection per host serves them all.
        Layer.provide(QuadletTransports.layer),
      ),
    ),
  );
