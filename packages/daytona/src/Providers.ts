import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { DaytonaAuth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
import { v0Providers, v0Resources } from "./internal/V0State.ts";
import { Image, ImageProvider } from "./Image.ts";
import { Organization, OrganizationProvider } from "./Organization.ts";
import {
  OrganizationInvitation,
  OrganizationInvitationProvider,
} from "./OrganizationInvitation.ts";
import { OrganizationMember, OrganizationMemberProvider } from "./OrganizationMember.ts";
import {
  OrganizationOtelConfig,
  OrganizationOtelConfigProvider,
} from "./OrganizationOtelConfig.ts";
import { OrganizationRole, OrganizationRoleProvider } from "./OrganizationRole.ts";
import { OrgApiKey, OrgApiKeyProvider } from "./OrgApiKey.ts";
import { Project, ProjectProvider } from "./Project.ts";
import { ProjectApiKey, ProjectApiKeyProvider } from "./ProjectApiKey.ts";
import { ProjectMember, ProjectMemberProvider } from "./ProjectMember.ts";
import { ProjectServiceAccount, ProjectServiceAccountProvider } from "./ProjectServiceAccount.ts";
import { Region, RegionProvider } from "./Region.ts";
import { RegionProxyToken, RegionProxyTokenProvider } from "./RegionProxyToken.ts";
import {
  RegionRegistrationToken,
  RegionRegistrationTokenProvider,
} from "./RegionRegistrationToken.ts";
import { Registry, RegistryProvider } from "./Registry.ts";
import { Sandbox, SandboxProvider } from "./Sandbox.ts";
import { SandboxPort, SandboxPortProvider } from "./SandboxPort.ts";
import { Secret, SecretProvider } from "./Secret.ts";
import { ServiceAccount, ServiceAccountProvider } from "./ServiceAccount.ts";
import { Snapshot, SnapshotProvider } from "./Snapshot.ts";
import { Volume, VolumeProvider } from "./Volume.ts";
import { Webhooks, WebhooksProvider } from "./Webhooks.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Daytona") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Daytona providers and credentials: every Daytona resource and the
 * `Daytona` AuthProvider so `alchemy profile edit` can configure it.
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Image,
      OrgApiKey,
      Organization,
      OrganizationInvitation,
      OrganizationMember,
      OrganizationOtelConfig,
      OrganizationRole,
      Project,
      ProjectApiKey,
      ProjectMember,
      ProjectServiceAccount,
      Region,
      RegionProxyToken,
      RegionRegistrationToken,
      Registry,
      Sandbox,
      SandboxPort,
      Secret,
      ServiceAccount,
      Snapshot,
      Volume,
      Webhooks,
      // State the v0 provider wrote under its own type ids: refused, never misread.
      ...v0Resources,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ImageProvider(),
        OrgApiKeyProvider(),
        OrganizationProvider(),
        OrganizationInvitationProvider(),
        OrganizationMemberProvider(),
        OrganizationOtelConfigProvider(),
        OrganizationRoleProvider(),
        ProjectProvider(),
        ProjectApiKeyProvider(),
        ProjectMemberProvider(),
        ProjectServiceAccountProvider(),
        RegionProvider(),
        RegionProxyTokenProvider(),
        RegionRegistrationTokenProvider(),
        RegistryProvider(),
        SandboxProvider(),
        SandboxPortProvider(),
        SecretProvider(),
        ServiceAccountProvider(),
        SnapshotProvider(),
        VolumeProvider(),
        WebhooksProvider(),
        v0Providers(),
      ),
    ),
    Layer.provideMerge(Credentials.fromAuthProvider()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(DaytonaAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
