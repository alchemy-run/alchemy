import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { DaytonaV2Auth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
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
import { Reservation, ReservationProvider } from "./Reservation.ts";
import { Sandbox, SandboxProvider } from "./Sandbox.ts";
import { SandboxPort, SandboxPortProvider } from "./SandboxPort.ts";
import { Secret, SecretProvider } from "./Secret.ts";
import { ServiceAccount, ServiceAccountProvider } from "./ServiceAccount.ts";
import { Snapshot, SnapshotProvider } from "./Snapshot.ts";
import { Volume, VolumeProvider } from "./Volume.ts";
import { Webhooks, WebhooksProvider } from "./Webhooks.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("DaytonaV2") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof makeProviders>>;

/**
 * Daytona v2 resource providers without default credentials or HTTP client.
 * Supply your own `Credentials` and `HttpClient` layers (for custom endpoints,
 * token exchange, or local contract testing).
 */
export const bareProviders = () =>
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
      Reservation,
      Sandbox,
      SandboxPort,
      Secret,
      ServiceAccount,
      Snapshot,
      Volume,
      Webhooks,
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
        ReservationProvider(),
        SandboxProvider(),
        SandboxPortProvider(),
        SecretProvider(),
        ServiceAccountProvider(),
        SnapshotProvider(),
        VolumeProvider(),
        WebhooksProvider(),
      ),
    ),
  );

const makeProviders = () =>
  bareProviders().pipe(
    Layer.provideMerge(Credentials.fromAuthProvider()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(DaytonaV2Auth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );

let cached: ReturnType<typeof makeProviders> | undefined;

/**
 * Daytona v2 providers and credentials: every Daytona v2 resource and the
 * `DaytonaV2` AuthProvider so `alchemy profile edit` can configure it.
 */
export const providers = () => (cached ??= makeProviders());
