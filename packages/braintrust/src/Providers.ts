import { Retry as BraintrustRetry } from "@distilled.cloud/braintrust/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { Acl, AclProvider } from "./Acl.ts";
import { AiSecret, AiSecretProvider } from "./AiSecret.ts";
import { BraintrustAuth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
import { CustomColumn, CustomColumnProvider } from "./CustomColumn.ts";
import { Dataset, DatasetProvider } from "./Dataset.ts";
import { DatasetSnapshot, DatasetSnapshotProvider } from "./DatasetSnapshot.ts";
import { Environment, EnvironmentProvider } from "./Environment.ts";
import { EnvVar, EnvVarProvider } from "./EnvVar.ts";
import { Experiment, ExperimentProvider } from "./Experiment.ts";
import { Function as BraintrustFunction, FunctionProvider } from "./Function.ts";
import { Group, GroupProvider } from "./Group.ts";
import { IngestKey, IngestKeyProvider } from "./IngestKey.ts";
import { McpServer, McpServerProvider } from "./McpServer.ts";
import { Project, ProjectProvider } from "./Project.ts";
import { ProjectAutomation, ProjectAutomationProvider } from "./ProjectAutomation.ts";
import { ProjectGroup, ProjectGroupProvider } from "./ProjectGroup.ts";
import { ProjectScore, ProjectScoreProvider } from "./ProjectScore.ts";
import { ProjectTag, ProjectTagProvider } from "./ProjectTag.ts";
import { Prompt, PromptProvider } from "./Prompt.ts";
import { ResolveHttp as ResolvePromptHttp } from "./Prompts/Resolve.ts";
import { Role, RoleProvider } from "./Role.ts";
import { ServiceToken, ServiceTokenProvider } from "./ServiceToken.ts";
import { SpanIframe, SpanIframeProvider } from "./SpanIframe.ts";
import { View, ViewProvider } from "./View.ts";

export { Credentials } from "@distilled.cloud/braintrust/Credentials";

export class Providers extends Provider.ProviderCollection<Providers>()("Braintrust") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Braintrust providers and credentials. Wires up all 22 Braintrust resources
 * and registers the Braintrust AuthProvider so `alchemy profile edit` can
 * configure it.
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Acl,
      AiSecret,
      CustomColumn,
      Dataset,
      DatasetSnapshot,
      Environment,
      EnvVar,
      Experiment,
      BraintrustFunction,
      Group,
      IngestKey,
      McpServer,
      Project,
      ProjectAutomation,
      ProjectGroup,
      ProjectScore,
      ProjectTag,
      Prompt,
      Role,
      ServiceToken,
      SpanIframe,
      View,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        AclProvider(),
        AiSecretProvider(),
        CustomColumnProvider(),
        DatasetProvider(),
        DatasetSnapshotProvider(),
        EnvironmentProvider(),
        EnvVarProvider(),
        ExperimentProvider(),
        FunctionProvider(),
        GroupProvider(),
        IngestKeyProvider(),
        McpServerProvider(),
        ProjectProvider(),
        ProjectAutomationProvider(),
        ProjectGroupProvider(),
        ProjectScoreProvider(),
        ProjectTagProvider(),
        PromptProvider(),
        RoleProvider(),
        ServiceTokenProvider(),
        SpanIframeProvider(),
        ViewProvider(),
      ),
    ),
    // Plan-time data sources (`Braintrust.Prompts.resolve`) read with the
    // deploy credential, so their layers sit beside the providers.
    Layer.provideMerge(ResolvePromptHttp),
    Layer.provideMerge(Layer.succeed(BraintrustRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(BraintrustAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
