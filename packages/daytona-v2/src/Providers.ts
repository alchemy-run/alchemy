import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { DaytonaV2Auth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
import { Image, ImageProvider } from "./Image.ts";
import { ProjectApiKey, ProjectApiKeyProvider } from "./ProjectApiKey.ts";
import { Registry, RegistryProvider } from "./Registry.ts";
import { Sandbox, SandboxProvider } from "./Sandbox.ts";
import { SandboxPort, SandboxPortProvider } from "./SandboxPort.ts";
import { Secret, SecretProvider } from "./Secret.ts";
import { Snapshot, SnapshotProvider } from "./Snapshot.ts";
import { Volume, VolumeProvider } from "./Volume.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("DaytonaV2") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Daytona v2 providers and credentials: every Daytona v2 resource and the
 * `DaytonaV2` AuthProvider so `alchemy profile edit` can configure it.
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Image,
      ProjectApiKey,
      Registry,
      Sandbox,
      SandboxPort,
      Secret,
      Snapshot,
      Volume,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ImageProvider(),
        ProjectApiKeyProvider(),
        RegistryProvider(),
        SandboxProvider(),
        SandboxPortProvider(),
        SecretProvider(),
        SnapshotProvider(),
        VolumeProvider(),
      ),
    ),
    Layer.provideMerge(Credentials.fromAuthProvider()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(DaytonaV2Auth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
