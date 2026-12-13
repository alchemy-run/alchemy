import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { DepotAuth } from "./AuthProvider.ts";
import { Project, ProjectProvider } from "./Build/Project.ts";
import { ProjectToken, ProjectTokenProvider } from "./Build/ProjectToken.ts";
import { TrustPolicy, TrustPolicyProvider } from "./Build/TrustPolicy.ts";
import { Secret, SecretProvider } from "./CI/Secret.ts";
import { Variable, VariableProvider } from "./CI/Variable.ts";
import { Repository, RepositoryProvider } from "./Code/Repository.ts";
import { Ruleset, RulesetProvider } from "./Code/Ruleset.ts";
import * as Credentials from "./Credentials.ts";
import { Assignment, AssignmentProvider } from "./Network/Assignment.ts";
import { Profile, ProfileProvider } from "./Network/Profile.ts";
import { AccessToken, AccessTokenProvider } from "./Registry/AccessToken.ts";
import {
  Repository as RegistryRepository,
  RepositoryProvider as RegistryRepositoryProvider,
} from "./Registry/Repository.ts";
import { RetentionPolicy, RetentionPolicyProvider } from "./Registry/RetentionPolicy.ts";
import { Upstream, UpstreamProvider } from "./Registry/Upstream.ts";
import { Sandbox, SandboxProvider } from "./Sandboxes/Sandbox.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Depot") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/** Depot resource providers and profile-based credentials. */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Project,
      ProjectToken,
      TrustPolicy,
      Secret,
      Variable,
      Repository,
      Ruleset,
      Assignment,
      Profile,
      RetentionPolicy,
      RegistryRepository,
      AccessToken,
      Upstream,
      Sandbox,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ProjectProvider(),
        ProjectTokenProvider(),
        TrustPolicyProvider(),
        SecretProvider(),
        VariableProvider(),
        RepositoryProvider(),
        RulesetProvider(),
        AssignmentProvider(),
        ProfileProvider(),
        RetentionPolicyProvider(),
        RegistryRepositoryProvider(),
        AccessTokenProvider(),
        UpstreamProvider(),
        SandboxProvider(),
      ),
    ),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(DepotAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
