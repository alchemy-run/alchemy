import * as Provider from "alchemy/Provider";
import * as Layer from "effect/Layer";
import { Build, BuildProvider } from "./Build.ts";
import { Container, ContainerProvider } from "./Container.ts";
import { Image, ImageProvider } from "./Image.ts";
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
    Provider.collection([Container, Pod, Network, Volume, Secret, Image, Build]),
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
      ),
    ),
  );
