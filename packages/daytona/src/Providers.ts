import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { ApiKey, ApiKeyProvider } from "./ApiKey.ts";
import { DaytonaAuth } from "./AuthProvider.ts";
import { AutomaticTopUp, AutomaticTopUpProvider } from "./AutomaticTopUp.ts";
import { BalanceNotification, BalanceNotificationProvider } from "./BalanceNotification.ts";
import { BillingContact, BillingContactProvider } from "./BillingContact.ts";
import { BillingPlan, BillingPlanProvider } from "./BillingPlan.ts";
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
      AutomaticTopUp,
      BalanceNotification,
      BillingContact,
      BillingPlan,
      Image,
      OrgApiKey,
      Organization,
      OrganizationInvitation,
      OrganizationMember,
      OrganizationOtelConfig,
      OrganizationRole,
      Project,
      ApiKey,
      ProjectMember,
      ProjectServiceAccount,
      Region,
      RegionProxyToken,
      RegionRegistrationToken,
      Registry,
      Reservation,
      Sandbox,
      Secret,
      ServiceAccount,
      Snapshot,
      Volume,
      Webhooks,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        AutomaticTopUpProvider(),
        BalanceNotificationProvider(),
        BillingContactProvider(),
        BillingPlanProvider(),
        ImageProvider(),
        OrgApiKeyProvider(),
        OrganizationProvider(),
        OrganizationInvitationProvider(),
        OrganizationMemberProvider(),
        OrganizationOtelConfigProvider(),
        OrganizationRoleProvider(),
        ProjectProvider(),
        ApiKeyProvider(),
        ProjectMemberProvider(),
        ProjectServiceAccountProvider(),
        RegionProvider(),
        RegionProxyTokenProvider(),
        RegionRegistrationTokenProvider(),
        RegistryProvider(),
        ReservationProvider(),
        SandboxProvider(),
        SecretProvider(),
        ServiceAccountProvider(),
        SnapshotProvider(),
        VolumeProvider(),
        WebhooksProvider(),
      ),
    ),
    Layer.provideMerge(Credentials.fromAuthProvider()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(DaytonaAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
