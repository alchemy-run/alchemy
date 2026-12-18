import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { Agent, AgentProvider } from "./Agent.ts";
import { AnthropicAuth } from "./AuthProvider.ts";
import {
  ClaudeCodeGroupSettings,
  ClaudeCodeGroupSettingsProvider,
} from "./ClaudeCodeGroupSettings.ts";
import { ClaudeCodeSettings, ClaudeCodeSettingsProvider } from "./ClaudeCodeSettings.ts";
import { ClaudeTagBundle, ClaudeTagBundleProvider } from "./ClaudeTagBundle.ts";
import { ClaudeTagSlackChannel, ClaudeTagSlackChannelProvider } from "./ClaudeTagSlackChannel.ts";
import {
  ClaudeTagSlackWorkspace,
  ClaudeTagSlackWorkspaceProvider,
} from "./ClaudeTagSlackWorkspace.ts";
import { ComplianceSettings, ComplianceSettingsProvider } from "./ComplianceSettings.ts";
import * as Credentials from "./Credentials.ts";
import { Deployment, DeploymentProvider } from "./Deployment.ts";
import { Environment, EnvironmentProvider } from "./Environment.ts";
import { ExternalKey, ExternalKeyProvider } from "./ExternalKey.ts";
import { ExternalStorage, ExternalStorageProvider } from "./ExternalStorage.ts";
import { FederationIssuer, FederationIssuerProvider } from "./FederationIssuer.ts";
import { FederationRule, FederationRuleProvider } from "./FederationRule.ts";
import { Invite, InviteProvider } from "./Invite.ts";
import { IpAllowlist, IpAllowlistProvider } from "./IpAllowlist.ts";
import { Memory, MemoryProvider } from "./Memory.ts";
import { MemoryStore, MemoryStoreProvider } from "./MemoryStore.ts";
import { Plugin, PluginProvider } from "./Plugin.ts";
import { PluginMarketplace, PluginMarketplaceProvider } from "./PluginMarketplace.ts";
import { RbacGroup, RbacGroupProvider } from "./RbacGroup.ts";
import { ServiceAccount, ServiceAccountProvider } from "./ServiceAccount.ts";
import {
  ServiceAccountWorkspaceMember,
  ServiceAccountWorkspaceMemberProvider,
} from "./ServiceAccountWorkspaceMember.ts";
import { Skill, SkillProvider } from "./Skill.ts";
import { SpendLimit, SpendLimitProvider } from "./SpendLimit.ts";
import { TelemetryDestination, TelemetryDestinationProvider } from "./TelemetryDestination.ts";
import { Tunnel, TunnelProvider } from "./Tunnel.ts";
import { TunnelCertificate, TunnelCertificateProvider } from "./TunnelCertificate.ts";
import { UserProfile, UserProfileProvider } from "./UserProfile.ts";
import { Vault, VaultProvider } from "./Vault.ts";
import { VaultCredential, VaultCredentialProvider } from "./VaultCredential.ts";
import { WebhookEndpoint, WebhookEndpointProvider } from "./WebhookEndpoint.ts";
import { Workspace, WorkspaceProvider } from "./Workspace.ts";
import { WorkspaceMember, WorkspaceMemberProvider } from "./WorkspaceMember.ts";
import { WorkspaceRateLimit, WorkspaceRateLimitProvider } from "./WorkspaceRateLimit.ts";

export { Credentials } from "@distilled.cloud/anthropic/Credentials";

export class Providers extends Provider.ProviderCollection<Providers>()("Anthropic") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Anthropic providers and credentials. Wires up every Anthropic resource and
 * registers the Anthropic AuthProvider so `alchemy profile edit --add
 * Anthropic` can configure it.
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Agent,
      ComplianceSettings,
      Deployment,
      Environment,
      Invite,
      IpAllowlist,
      FederationIssuer,
      FederationRule,
      ServiceAccount,
      ServiceAccountWorkspaceMember,
      Memory,
      MemoryStore,
      Skill,
      ClaudeCodeSettings,
      ClaudeTagBundle,
      ClaudeTagSlackWorkspace,
      PluginMarketplace,
      ClaudeTagSlackChannel,
      Plugin,
      ClaudeCodeGroupSettings,
      ExternalKey,
      ExternalStorage,
      SpendLimit,
      WebhookEndpoint,
      RbacGroup,
      TelemetryDestination,
      Tunnel,
      TunnelCertificate,
      UserProfile,
      Vault,
      VaultCredential,
      Workspace,
      WorkspaceMember,
      WorkspaceRateLimit,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        AgentProvider(),
        ComplianceSettingsProvider(),
        DeploymentProvider(),
        EnvironmentProvider(),
        InviteProvider(),
        IpAllowlistProvider(),
        FederationIssuerProvider(),
        FederationRuleProvider(),
        ServiceAccountProvider(),
        ServiceAccountWorkspaceMemberProvider(),
        MemoryProvider(),
        MemoryStoreProvider(),
        SkillProvider(),
        ClaudeCodeSettingsProvider(),
        ClaudeTagBundleProvider(),
        ClaudeTagSlackWorkspaceProvider(),
        PluginMarketplaceProvider(),
        ClaudeTagSlackChannelProvider(),
        PluginProvider(),
        ClaudeCodeGroupSettingsProvider(),
        ExternalKeyProvider(),
        ExternalStorageProvider(),
        SpendLimitProvider(),
        WebhookEndpointProvider(),
        RbacGroupProvider(),
        TelemetryDestinationProvider(),
        TunnelProvider(),
        TunnelCertificateProvider(),
        UserProfileProvider(),
        VaultProvider(),
        VaultCredentialProvider(),
        WorkspaceProvider(),
        WorkspaceMemberProvider(),
        WorkspaceRateLimitProvider(),
      ),
    ),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(Credentials.adminProvidedOrDefault()),
    Layer.provideMerge(Credentials.oauthProvidedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(AnthropicAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
