import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { Agent, AgentProvider } from "./Agent.ts";
import { AnthropicAuth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
import { Deployment, DeploymentProvider } from "./Deployment.ts";
import { Environment, EnvironmentProvider } from "./Environment.ts";
import { Memory, MemoryProvider } from "./Memory.ts";
import { MemoryStore, MemoryStoreProvider } from "./MemoryStore.ts";
import { Skill, SkillProvider } from "./Skill.ts";
import { UserProfile, UserProfileProvider } from "./UserProfile.ts";
import { Vault, VaultProvider } from "./Vault.ts";
import { VaultCredential, VaultCredentialProvider } from "./VaultCredential.ts";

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
      Deployment,
      Environment,
      Memory,
      MemoryStore,
      Skill,
      UserProfile,
      Vault,
      VaultCredential,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        AgentProvider(),
        DeploymentProvider(),
        EnvironmentProvider(),
        MemoryProvider(),
        MemoryStoreProvider(),
        SkillProvider(),
        UserProfileProvider(),
        VaultProvider(),
        VaultCredentialProvider(),
      ),
    ),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(AnthropicAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
