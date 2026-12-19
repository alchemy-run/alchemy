import { Retry as Auth0Retry } from "@distilled.cloud/auth0/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { Action, ActionProvider } from "./Action.ts";
import { ActionModule, ActionModuleProvider } from "./ActionModule.ts";
import { Auth0Auth } from "./AuthProvider.ts";
import { BotDetection, BotDetectionProvider } from "./BotDetection.ts";
import { Branding, BrandingProvider } from "./Branding.ts";
import { BrandingTheme, BrandingThemeProvider } from "./BrandingTheme.ts";
import {
  BreachedPasswordDetection,
  BreachedPasswordDetectionProvider,
} from "./BreachedPasswordDetection.ts";
import { BruteForceProtection, BruteForceProtectionProvider } from "./BruteForceProtection.ts";
import { Captcha, CaptchaProvider } from "./Captcha.ts";
import { CimdClient, CimdClientProvider } from "./CimdClient.ts";
import { Client, ClientProvider } from "./Client.ts";
import { ClientCredential, ClientCredentialProvider } from "./ClientCredential.ts";
import { ClientGrant, ClientGrantProvider } from "./ClientGrant.ts";
import { ClientProfile, ClientProfileProvider } from "./ClientProfile.ts";
import { Connection, ConnectionProvider } from "./Connection.ts";
import {
  ConnectionDirectoryProvisioning,
  ConnectionDirectoryProvisioningProvider,
} from "./ConnectionDirectoryProvisioning.ts";
import { ConnectionKey, ConnectionKeyProvider } from "./ConnectionKey.ts";
import { ConnectionProfile, ConnectionProfileProvider } from "./ConnectionProfile.ts";
import {
  ConnectionScimConfiguration,
  ConnectionScimConfigurationProvider,
} from "./ConnectionScimConfiguration.ts";
import { ConnectionScimToken, ConnectionScimTokenProvider } from "./ConnectionScimToken.ts";
import * as Credentials from "./Credentials.ts";
import { CustomDomain, CustomDomainProvider } from "./CustomDomain.ts";
import { DefaultCustomDomain, DefaultCustomDomainProvider } from "./DefaultCustomDomain.ts";
import { EmailProvider, EmailProviderProvider } from "./EmailProvider.ts";
import { EmailTemplate, EmailTemplateProvider } from "./EmailTemplate.ts";
import { EncryptionKey, EncryptionKeyProvider } from "./EncryptionKey.ts";
import { EventStream, EventStreamProvider } from "./EventStream.ts";
import { Flow, FlowProvider } from "./Flow.ts";
import { FlowVaultConnection, FlowVaultConnectionProvider } from "./FlowVaultConnection.ts";
import { Form, FormProvider } from "./Form.ts";
import { GuardianConfig, GuardianConfigProvider } from "./GuardianConfig.ts";
import { GuardianDuoConfig, GuardianDuoConfigProvider } from "./GuardianDuoConfig.ts";
import { GuardianEmailConfig, GuardianEmailConfigProvider } from "./GuardianEmailConfig.ts";
import { GuardianFactor, GuardianFactorProvider } from "./GuardianFactor.ts";
import { GuardianPhoneConfig, GuardianPhoneConfigProvider } from "./GuardianPhoneConfig.ts";
import { GuardianPolicy, GuardianPolicyProvider } from "./GuardianPolicy.ts";
import { GuardianPushConfig, GuardianPushConfigProvider } from "./GuardianPushConfig.ts";
import * as Retry from "./internal/Retry.ts";
import { LogStream, LogStreamProvider } from "./LogStream.ts";
import { NetworkAcl, NetworkAclProvider } from "./NetworkAcl.ts";
import { Organization, OrganizationProvider } from "./Organization.ts";
import { OrganizationClient, OrganizationClientProvider } from "./OrganizationClient.ts";
import {
  OrganizationClientGrant,
  OrganizationClientGrantProvider,
} from "./OrganizationClientGrant.ts";
import {
  OrganizationDiscoveryDomain,
  OrganizationDiscoveryDomainProvider,
} from "./OrganizationDiscoveryDomain.ts";
import { PhoneProvider, PhoneProviderProvider } from "./PhoneProvider.ts";
import {
  PhoneProviderProtection,
  PhoneProviderProtectionProvider,
} from "./PhoneProviderProtection.ts";
import { PhoneTemplate, PhoneTemplateProvider } from "./PhoneTemplate.ts";
import { Prompt, PromptProvider } from "./Prompt.ts";
import { PromptCustomText, PromptCustomTextProvider } from "./PromptCustomText.ts";
import { PromptPartial, PromptPartialProvider } from "./PromptPartial.ts";
import { PromptRendering, PromptRenderingProvider } from "./PromptRendering.ts";
import { RateLimitPolicy, RateLimitPolicyProvider } from "./RateLimitPolicy.ts";
import { ResourceServer, ResourceServerProvider } from "./ResourceServer.ts";
import { RiskAssessment, RiskAssessmentProvider } from "./RiskAssessment.ts";
import { Role, RoleProvider } from "./Role.ts";
import { SelfServiceProfile, SelfServiceProfileProvider } from "./SelfServiceProfile.ts";
import {
  SelfServiceProfileCustomText,
  SelfServiceProfileCustomTextProvider,
} from "./SelfServiceProfileCustomText.ts";
import {
  SupplementalSignalConfig,
  SupplementalSignalConfigProvider,
} from "./SupplementalSignalConfig.ts";
import {
  SuspiciousIpThrottling,
  SuspiciousIpThrottlingProvider,
} from "./SuspiciousIpThrottling.ts";
import { Tenant, TenantProvider } from "./Tenant.ts";
import { TokenExchangeProfile, TokenExchangeProfileProvider } from "./TokenExchangeProfile.ts";
import {
  UniversalLoginTemplate,
  UniversalLoginTemplateProvider,
} from "./UniversalLoginTemplate.ts";
import { User, UserProvider } from "./User.ts";
import { UserAttributeProfile, UserAttributeProfileProvider } from "./UserAttributeProfile.ts";

export { Credentials } from "@distilled.cloud/auth0/Credentials";

export class Providers extends Provider.ProviderCollection<Providers>()("Auth0") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Auth0 providers and credentials. Registers the Auth0 AuthProvider so
 * `alchemy profile edit` can configure it, and wires the Management API
 * credentials, retry policy and HTTP client the resource providers use.
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Action,
      ActionModule,
      Branding,
      BrandingTheme,
      BruteForceProtection,
      BotDetection,
      BreachedPasswordDetection,
      Captcha,
      PhoneProvider,
      PhoneProviderProtection,
      PhoneTemplate,
      SuspiciousIpThrottling,
      CimdClient,
      Client,
      ClientCredential,
      ClientGrant,
      ClientProfile,
      Connection,
      ConnectionDirectoryProvisioning,
      ConnectionKey,
      ConnectionProfile,
      CustomDomain,
      DefaultCustomDomain,
      EncryptionKey,
      PromptPartial,
      UniversalLoginTemplate,
      ConnectionScimConfiguration,
      ConnectionScimToken,
      EmailProvider,
      EmailTemplate,
      EventStream,
      Flow,
      FlowVaultConnection,
      Form,
      GuardianConfig,
      GuardianDuoConfig,
      GuardianEmailConfig,
      GuardianFactor,
      GuardianPhoneConfig,
      GuardianPolicy,
      GuardianPushConfig,
      LogStream,
      NetworkAcl,
      Organization,
      OrganizationClient,
      OrganizationClientGrant,
      OrganizationDiscoveryDomain,
      ResourceServer,
      Prompt,
      RateLimitPolicy,
      UserAttributeProfile,
      PromptCustomText,
      PromptRendering,
      RiskAssessment,
      Role,
      SelfServiceProfile,
      SelfServiceProfileCustomText,
      SupplementalSignalConfig,
      Tenant,
      TokenExchangeProfile,
      User,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ActionProvider(),
        ActionModuleProvider(),
        BrandingProvider(),
        BrandingThemeProvider(),
        BruteForceProtectionProvider(),
        BotDetectionProvider(),
        BreachedPasswordDetectionProvider(),
        CaptchaProvider(),
        PhoneProviderProvider(),
        PhoneProviderProtectionProvider(),
        PhoneTemplateProvider(),
        SuspiciousIpThrottlingProvider(),
        CimdClientProvider(),
        ClientProvider(),
        ClientCredentialProvider(),
        ClientGrantProvider(),
        ClientProfileProvider(),
        ConnectionProvider(),
        ConnectionDirectoryProvisioningProvider(),
        ConnectionKeyProvider(),
        ConnectionProfileProvider(),
        CustomDomainProvider(),
        DefaultCustomDomainProvider(),
        EncryptionKeyProvider(),
        PromptPartialProvider(),
        UniversalLoginTemplateProvider(),
        ConnectionScimConfigurationProvider(),
        ConnectionScimTokenProvider(),
        EmailProviderProvider(),
        EmailTemplateProvider(),
        EventStreamProvider(),
        FlowProvider(),
        FlowVaultConnectionProvider(),
        FormProvider(),
        GuardianConfigProvider(),
        GuardianDuoConfigProvider(),
        GuardianEmailConfigProvider(),
        GuardianFactorProvider(),
        GuardianPhoneConfigProvider(),
        GuardianPolicyProvider(),
        GuardianPushConfigProvider(),
        LogStreamProvider(),
        NetworkAclProvider(),
        OrganizationProvider(),
        OrganizationClientProvider(),
        OrganizationClientGrantProvider(),
        OrganizationDiscoveryDomainProvider(),
        ResourceServerProvider(),
        PromptProvider(),
        RateLimitPolicyProvider(),
        UserAttributeProfileProvider(),
        PromptCustomTextProvider(),
        PromptRenderingProvider(),
        RiskAssessmentProvider(),
        RoleProvider(),
        SelfServiceProfileProvider(),
        SelfServiceProfileCustomTextProvider(),
        SupplementalSignalConfigProvider(),
        TenantProvider(),
        TokenExchangeProfileProvider(),
        UserProvider(),
      ),
    ),
    Layer.provideMerge(Layer.succeed(Auth0Retry, Retry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(Auth0Auth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
