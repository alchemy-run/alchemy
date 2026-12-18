import {
  Credentials,
  fromClientAssertion,
  fromClientSecret,
  fromManagedIdentity,
} from "@distilled.cloud/azure";
import type { ConfigError } from "@distilled.cloud/core/errors";
import * as Binding from "alchemy/Binding";
import type * as Bundle from "alchemy/Bundle/Bundle";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { isResourceOfType, type ResourceLike } from "alchemy/Resource";
import { CurrentRuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { RoleAssignment } from "./Authorization/RoleAssignment.ts";
import { Application } from "./Entra/Application.ts";
import { ApplicationPassword } from "./Entra/ApplicationPassword.ts";
import {
  ENTRA_TOKEN_EXCHANGE_AUDIENCE,
  FederatedIdentityCredential,
} from "./Entra/FederatedIdentityCredential.ts";
import { ServicePrincipal } from "./Entra/ServicePrincipal.ts";

/**
 * How an Azure binding reaches Azure from its host:
 *
 * - the host runs as an Azure managed identity (Functions, App Service,
 *   Container Apps, Container Instances, VMs, an AKS pod with workload
 *   identity): the roles are assigned to that identity, and calls use its
 *   managed-identity tokens;
 * - the host runs as a Google service account (Cloud Run, Cloud Functions):
 *   Alchemy creates an Entra application and service principal with a
 *   federated identity credential that trusts that account's Google ID
 *   tokens, and assigns the roles to the service principal. The host
 *   exchanges an ID token for Azure tokens; no secret is created;
 * - the host runs as an AWS IAM role (Lambda, ECS, EC2, App Runner, Batch,
 *   an EKS pod): the same, with a federated identity credential that
 *   trusts the role's tokens from the AWS account's outbound identity
 *   federation issuer. The host gets a token with `sts:GetWebIdentityToken`;
 *   no secret is created;
 * - the host's platform issues OIDC tokens for an audience it declares at
 *   deploy (a Cloudflare Worker's `oidc_token` binding): the same, with a
 *   federated identity credential that trusts that host's tokens. The host
 *   exchanges its token for Azure tokens; no secret is created;
 * - any other host (a Fly Service, a GKE pod, a Worker under `alchemy
 *   dev`): Alchemy creates an Entra application, service principal, and
 *   client secret for it, assigns the roles to that service principal, and
 *   binds the secret into the host's env. A Fly
 *   Machine's token names the Machine (`<org>:<app>:<machine>`), and a
 *   federated identity credential matches its subject exactly, so it can't
 *   trust every Machine of an App;
 * - no host (a script or deploy-time Action): nothing is bound and calls use
 *   the deployer's credentials.
 *
 * Import it as a namespace. A binding resolves its operations with
 * {@link withCredentials} and gets its `bind` from {@link Bind} when its layer
 * is built, then binds behind its own `__ALCHEMY_RUNTIME__` guard:
 *
 * ```ts
 * Effect.gen(function* () {
 *   const enqueue = yield* AzureBindings.withCredentials(queue.MessagesEnqueue);
 *   const bind = yield* AzureBindings.Bind;
 *   return Effect.fn(function* (jobs: Storage.Queue) {
 *     if (!globalThis.__ALCHEMY_RUNTIME__) {
 *       yield* bind`Azure.Storage.QueueSend(${jobs})`({
 *         roleAssignments: [
 *           { roleDefinitionId: BuiltInRole.StorageQueueDataMessageSender, scope: jobs.queueId },
 *         ],
 *       });
 *     }
 *     return (text) => enqueue({ url: …, queueName: …, MessageText: text });
 *   });
 * })
 * ```
 */

/** One Azure RBAC role a binding needs, on the narrowest scope that works. */
export interface HostRoleAssignment {
  /**
   * A built-in role GUID (`Azure.Authorization.BuiltInRole.*`) or the ID of
   * an `Azure.Authorization.RoleDefinition` the binding creates when the
   * built-in role is broader than its data actions.
   */
  readonly roleDefinitionId: string;
  /** ARM ID the role is assigned on: the bound resource, never wider. */
  readonly scope: string;
}

/** What an Azure binding attaches to its host. */
export interface HostBinding {
  /** The RBAC roles the binding needs. */
  readonly roleAssignments?: Input<HostRoleAssignment>[];
  /** Env vars the binding reads at runtime. */
  readonly env?: Record<string, unknown>;
}

/** Value of `__ALCHEMY_HOST_IDENTITY__` in a bundle that runs as a managed identity. */
export const MANAGED_IDENTITY = "Azure.ManagedIdentity";

/** Rolldown input options, as `Bundle.build` takes them (azure has no direct rolldown dependency). */
type BundleInputOptions = Parameters<typeof Bundle.build>[0];

/**
 * Build options for a bundle that runs on a host with an Azure managed
 * identity (Functions, App Service, Container Apps, Container Instances,
 * VMs, AKS workload identity): defines `__ALCHEMY_HOST_IDENTITY__` as
 * `"Azure.ManagedIdentity"` so the bundler drops the created-secret
 * credentials path. Every Azure host bundler applies it.
 */
export const managedIdentityHostBundle = (input: BundleInputOptions): BundleInputOptions => ({
  ...input,
  transform: {
    ...input.transform,
    define: {
      ...input.transform?.define,
      "globalThis.__ALCHEMY_HOST_IDENTITY__": JSON.stringify(MANAGED_IDENTITY),
    },
  },
});

/**
 * Env vars holding the client secret Alchemy creates for a host that has no
 * managed identity. Only {@link Bind} sets them, and only on that path, so
 * at runtime their presence is the whole decision.
 */
export const IDENTITY_ENV = {
  tenantId: "ALCHEMY_AZURE_TENANT_ID",
  clientId: "ALCHEMY_AZURE_CLIENT_ID",
  clientSecret: "ALCHEMY_AZURE_CLIENT_SECRET",
} as const;

/**
 * Env var naming the Entra application a federated host (a Google service
 * account, an AWS role) exchanges its platform token for; its tenant is in
 * `ALCHEMY_AZURE_TENANT_ID`. Only {@link Bind} sets it, on those paths only.
 */
const FEDERATED_CLIENT_ID_ENV = "ALCHEMY_AZURE_FEDERATED_CLIENT_ID";

/** The issuer of Google ID tokens. */
const GOOGLE_ISSUER = "https://accounts.google.com";

/**
 * Whether a host runs its code as a Google service account that can fetch ID
 * tokens from the metadata server: Cloud Run and Cloud Functions. Not a GKE
 * pod: its Workload Identity principal has no ID tokens. Deploy-time only.
 *
 * TODO: don't hard-code GCP host types in the Azure package, as in
 * `AWSBindings.runsAsGoogleServiceAccount`.
 */
export const runsAsGoogleServiceAccount = (host: ResourceLike): boolean => {
  switch (host.Type) {
    case "GCP.Run.Service":
    case "GCP.Run.Job":
    case "GCP.Run.WorkerPool":
    case "GCP.CloudFunctions.Function":
      return true;
    default:
      return false;
  }
};

/**
 * The attribute holding the IAM role ARN each AWS host type runs as.
 *
 * TODO: don't hard-code AWS host types in the Azure package, as in
 * `GCPBindings`.
 */
const AWS_ROLE_ARN_ATTRIBUTE: Record<string, string> = {
  "AWS.Lambda.Function": "roleArn",
  "AWS.Lambda.WebFunction": "roleArn",
  "AWS.ECS.Task": "taskRoleArn",
  "AWS.ECS.Service": "taskRoleArn",
  "AWS.EC2.Instance": "roleArn",
  "AWS.AutoScaling.LaunchTemplate": "roleArn",
  "AWS.AppRunner.Service": "instanceRoleArn",
  "AWS.Batch.JobDefinition": "jobRoleArn",
};

/** An `AWS.EKS.Cluster`, or a cluster connection authenticating as `aws-eks`. */
const isEksCluster = (cluster: unknown): boolean => {
  if (isResourceOfType(cluster, "AWS.EKS.Cluster")) return true;
  const value = cluster as { auth?: { kind?: string }; connection?: { auth?: { kind?: string } } };
  return value?.auth?.kind === "aws-eks" || value?.connection?.auth?.kind === "aws-eks";
};

/** A Kubernetes workload on an EKS cluster, which runs as a Pod Identity role. */
const isEksWorkload = (host: ResourceLike): boolean =>
  (host.Type === "Kubernetes.Deployment" || host.Type === "Kubernetes.Job") &&
  isEksCluster(host.Props?.cluster);

/**
 * Whether a host runs its code as an AWS IAM role: Lambda, ECS, EC2, an EC2
 * launch template, App Runner, Batch, or a Kubernetes workload on EKS (Pod
 * Identity). Deploy-time only.
 */
export const runsAsAwsRole = (host: ResourceLike): boolean =>
  Object.hasOwn(AWS_ROLE_ARN_ATTRIBUTE, host.Type) || isEksWorkload(host);

/** The ARN of the IAM role an AWS host runs as (see {@link runsAsAwsRole}). */
const awsRoleArnOf = (host: ResourceLike): Output.Output<string> => {
  const attrs = host as unknown as Record<string, Output.Output<unknown>>;
  if (isEksWorkload(host)) {
    // The EKS adapter's identity state: the generated Pod Identity role.
    return Output.map(attrs.identity!, (identity) => (identity as { roleArn: string }).roleArn);
  }
  return attrs[AWS_ROLE_ARN_ATTRIBUTE[host.Type]!]! as Output.Output<string>;
};

/**
 * `AWS.IAM.OutboundWebIdentityFederation` from `@alchemy.run/aws`, an
 * optional peer: only a stack with an AWS host has it. Loaded at deploy, by
 * a specifier the bundler can't follow, so no host bundle includes it.
 */
interface OutboundFederationModule {
  readonly OutboundWebIdentityFederation: Effect.Effect<
    (
      id: string,
      props: Record<string, never>,
    ) => Effect.Effect<{ readonly issuer: Output.Output<string> }>
  >;
}
const OUTBOUND_FEDERATION_MODULE = "@alchemy.run/aws/IAM/OutboundWebIdentityFederation";
const loadOutboundFederation = Effect.promise(
  () => import(/* @vite-ignore */ OUTBOUND_FEDERATION_MODULE) as Promise<OutboundFederationModule>,
);

/**
 * Whether a host runs its code as an Azure managed identity: an Azure
 * Function, a Function App, a Web App, a Container App or Container Apps
 * job, a container group, a VM, or a Kubernetes workload on an AKS cluster
 * with workload identity. Deploy-time only: it reads the host's props.
 */
export const runsAsManagedIdentity = (host: ResourceLike): boolean => {
  switch (host.Type) {
    case "Azure.Functions.Function":
    case "Azure.Web.FunctionApp":
    case "Azure.Web.WebApp":
    case "Azure.ContainerApps.ContainerApp":
    case "Azure.ContainerApps.Job":
    case "Azure.ContainerInstance.ContainerGroup":
    case "Azure.Compute.VirtualMachine":
      return true;
    case "Kubernetes.Deployment":
    case "Kubernetes.Job":
      return isWorkloadIdentityCluster(host.Props?.cluster);
    default:
      return false;
  }
};

/** An `Azure.ContainerService.ManagedCluster` with workload identity enabled. */
const isWorkloadIdentityCluster = (cluster: unknown): boolean =>
  isResourceOfType(cluster, "Azure.ContainerService.ManagedCluster") &&
  (cluster as { Props?: { workloadIdentityEnabled?: unknown } }).Props?.workloadIdentityEnabled ===
    true;

/** Label a grant `Allow(<host>, <label>)`, as `host.bind` records it. */
const allow = (label: TemplateStringsArray): TemplateStringsArray => {
  const strings = ["Allow(", `, ${label[0]}`, ...label.slice(1)];
  strings[strings.length - 1] += ")";
  // A template-strings array is a frozen string array with `raw`; TS has no
  // constructor for one.
  return Object.assign(strings, { raw: strings }) as unknown as TemplateStringsArray;
};

/** A binding label with its arguments filled in, e.g. `Azure.Storage.QueueSend(Jobs)`. */
const renderLabel = (label: TemplateStringsArray, args: readonly unknown[]) =>
  label
    .flatMap((part, i) => {
      if (i >= args.length) return [part];
      const arg = args[i];
      const logicalId = (arg as { LogicalId?: unknown } | undefined)?.LogicalId;
      return [
        part,
        typeof arg === "string" ? arg : typeof logicalId === "string" ? logicalId : String(i),
      ];
    })
    .join("");

type BindTarget = {
  bind: (...args: unknown[]) => (data: unknown) => Effect.Effect<void>;
};

/** `Binding.Host` is typed `ResourceLike`; every declared resource also has `bind`. */
const isBindTarget = (host: ResourceLike): host is ResourceLike & BindTarget =>
  "bind" in host && typeof host.bind === "function";

const toOutput = (value: unknown) => (Output.isOutput(value) ? value : Output.literal(value));

/** The signature {@link Bind} yields. */
export type BindHost = (
  label: TemplateStringsArray,
  ...args: unknown[]
) => (data: HostBinding) => Effect.Effect<void>;

/**
 * The `bind` for a binding's layer: yield it while the layer is built, then
 * call it from the returned function, behind a literal
 * `if (!globalThis.__ALCHEMY_RUNTIME__)` so the bundler drops it. It attaches
 * the binding to its host labelled `Allow(<host>, <label>)`:
 *
 * - a host that runs as a managed identity gets the data through its own
 *   `bind`: its provider assigns `roleAssignments` to the identity and sets
 *   `env`;
 * - any other host gets an Entra application `<host>AzureIdentity`, its
 *   service principal and a client secret; each role is assigned to that
 *   service principal with an `Azure.Authorization.RoleAssignment`, and
 *   `ALCHEMY_AZURE_TENANT_ID`, `ALCHEMY_AZURE_CLIENT_ID`,
 *   `ALCHEMY_AZURE_CLIENT_SECRET` (Redacted) and `env` are bound into the
 *   host's env.
 *
 * ```ts
 * Effect.gen(function* () {
 *   const bind = yield* AzureBindings.Bind;
 *   return Effect.fn(function* (container: Storage.BlobContainer) {
 *     if (!globalThis.__ALCHEMY_RUNTIME__) {
 *       yield* bind`Azure.Storage.BlobContainerRead(${container})`({ roleAssignments: [ … ] });
 *     }
 *   });
 * })
 * ```
 */
export const Bind: Effect.Effect<BindHost> = Effect.gen(function* () {
  // Bindings only bind at deploy, so a host bundle captures nothing here
  // and drops the identity resources.
  if (globalThis.__ALCHEMY_RUNTIME__) return () => () => Effect.void;
  const EntraApplication = yield* Application;
  const EntraServicePrincipal = yield* ServicePrincipal;
  const EntraApplicationPassword = yield* ApplicationPassword;
  const EntraFederatedIdentityCredential = yield* FederatedIdentityCredential;
  const AzureRoleAssignment = yield* RoleAssignment;

  return (label: TemplateStringsArray, ...args: unknown[]) =>
    Effect.fn(function* (data: HostBinding) {
      const host = yield* Binding.Host;
      if (host === undefined) return;

      if (runsAsManagedIdentity(host)) {
        if (!isBindTarget(host)) {
          return yield* Effect.die(`${host.Type} ${host.LogicalId} has no bind.`);
        }
        return yield* host.bind(allow(label), host, ...args)(data);
      }

      // Every other host gets an Entra application and service principal
      // of its own, which takes the roles.
      const id = `${host.LogicalId}AzureIdentity`;
      const app = yield* EntraApplication(id, {
        displayName: `Alchemy: Azure access for ${host.LogicalId}`.slice(0, 120),
        notes: `Created by Alchemy for ${host.Type} ${host.LogicalId} to call Azure.`,
      });
      const principal = yield* EntraServicePrincipal(`${id}Principal`, { appId: app.appId });
      const grants = data.roleAssignments ?? [];
      const rendered = renderLabel(label, args);
      const grantId = rendered.replace(/[^A-Za-z0-9]+/g, "");
      // The resources the binding is on, by logical ID.
      const bound = args
        .map((arg) => (arg as { LogicalId?: unknown } | undefined)?.LogicalId)
        .filter((logicalId): logicalId is string => typeof logicalId === "string");
      for (const [index, grant] of grants.entries()) {
        const { roleDefinitionId, scope } = grant as HostRoleAssignment;
        // Azure allows one assignment of a role on a scope per principal
        // (`RoleAssignmentExists`), and two bindings on one resource can
        // need the same role (BlobContainerWrite and BlobContainerReadWrite
        // both need Storage Blob Data Contributor). A built-in role on the
        // bound resources is one declaration, keyed by role and resources,
        // which the engine collapses into one assignment.
        const shared = typeof roleDefinitionId === "string" && bound.length > 0;
        yield* AzureRoleAssignment(
          shared
            ? `${id}${bound.join("")}Role${roleDefinitionId.replace(/[^A-Za-z0-9]+/g, "")}`
            : `${id}${grantId}${grants.length > 1 ? index : ""}`,
          {
            scope,
            roleDefinitionId,
            principalId: principal.objectId,
            // Skips the directory lookup that fails while the new service
            // principal replicates.
            principalType: "ServicePrincipal",
            description: (shared
              ? `${host.LogicalId}: role on ${bound.join(", ")}`
              : `${host.LogicalId}: ${rendered}`
            ).slice(0, 200),
          },
        );
      }
      const runtime = (yield* CurrentRuntimeContext)!;
      yield* runtime.set(IDENTITY_ENV.tenantId, app.tenantId);
      for (const [name, value] of Object.entries(data.env ?? {})) {
        yield* runtime.set(name, toOutput(value));
      }

      if (runsAsGoogleServiceAccount(host)) {
        // Google ID tokens carry the account's unique ID as `sub`.
        yield* EntraFederatedIdentityCredential(`${id}Federation`, {
          applicationObjectId: app.objectId,
          issuer: GOOGLE_ISSUER,
          subject: (host as unknown as { serviceAccountUniqueId: Output.Output<string> })
            .serviceAccountUniqueId,
          description: `Google service account of ${host.Type} ${host.LogicalId}`,
        });
        yield* runtime.set(FEDERATED_CLIENT_ID_ENV, app.appId);
        return;
      }

      if (runsAsAwsRole(host)) {
        // The account's issuer signs every role's tokens; it is one setting
        // per account, shared by every stack in it, so it is never turned
        // off by a destroy.
        const { OutboundWebIdentityFederation } = yield* loadOutboundFederation;
        const AwsOutboundFederation = yield* OutboundWebIdentityFederation;
        const federation = yield* AwsOutboundFederation(
          "AwsOutboundWebIdentityFederation",
          {},
        ).pipe(RemovalPolicy.retain());
        // The role's tokens carry its ARN as `sub`.
        yield* EntraFederatedIdentityCredential(`${id}Federation`, {
          applicationObjectId: app.objectId,
          issuer: federation.issuer,
          subject: awsRoleArnOf(host),
          description: `IAM role of ${host.Type} ${host.LogicalId}`,
        });
        if (!isBindTarget(host)) {
          return yield* Effect.die(`${host.Type} ${host.LogicalId} has no bind.`);
        }
        // The role may get tokens for Entra only.
        yield* host.bind(
          allow(AZURE_WEB_IDENTITY_TOKEN_LABEL),
          host,
        )({
          policyStatements: [
            {
              Effect: "Allow",
              Action: ["sts:GetWebIdentityToken"],
              Resource: ["*"],
              Condition: {
                "ForAllValues:StringEquals": {
                  "sts:IdentityTokenAudience": ENTRA_TOKEN_EXCHANGE_AUDIENCE,
                },
                Null: { "sts:IdentityTokenAudience": "false" },
              },
            },
          ],
        });
        yield* runtime.set(FEDERATED_CLIENT_ID_ENV, app.appId);
        return;
      }

      // The host's platform issues tokens for an audience it declares at
      // deploy: a Cloudflare Worker adds an `oidc_token` binding. Entra
      // verifies RS256 signatures only.
      const oidc =
        runtime.oidcAudience === undefined
          ? undefined
          : yield* runtime.oidcAudience({
              name: "Azure",
              audience: ENTRA_TOKEN_EXCHANGE_AUDIENCE,
              alg: "RS256",
            });
      if (oidc !== undefined) {
        yield* EntraFederatedIdentityCredential(`${id}Federation`, {
          applicationObjectId: app.objectId,
          issuer: oidc.issuer,
          subject: oidc.subject,
          description: `OIDC tokens of ${host.Type} ${host.LogicalId}`,
        });
        yield* runtime.set(FEDERATED_CLIENT_ID_ENV, app.appId);
        return;
      }

      const secret = yield* EntraApplicationPassword(`${id}Secret`, {
        applicationObjectId: app.objectId,
        displayName: "alchemy",
      });
      yield* runtime.set(IDENTITY_ENV.clientId, app.appId);
      yield* runtime.set(IDENTITY_ENV.clientSecret, secret.secretText);
    });
});

/** The label of the grant that lets an AWS host's role get tokens for Entra. */
const AZURE_WEB_IDENTITY_TOKEN_LABEL = Object.assign(["Azure.WebIdentityToken"], {
  raw: ["Azure.WebIdentityToken"],
}) as unknown as TemplateStringsArray;

/** The `Credentials` service value a credentials layer holds. */
// A host whose identity env can't make credentials (a tenant that isn't a
// URL path segment) can run no binding, so its `ConfigError` is a defect.
const credentialsOf = (layer: Layer.Layer<Credentials, ConfigError>) =>
  Layer.build(layer).pipe(
    Effect.scoped,
    Effect.map((context) => Context.get(context, Credentials)),
    Effect.orDie,
  );

/** A failure to get a platform token, as `fromClientAssertion` reports it. */
const assertionFailure =
  (source: string) => (cause: { readonly message?: string; readonly _tag?: string }) => ({
    message: `${source}: ${cause.message || cause._tag || "unknown error"}`,
  });

/**
 * A Google ID token for Entra's token exchange audience, fetched from the
 * metadata server as the host's runtime service account. Fetched again for
 * every Azure token the credentials request.
 */
const googleIdToken = Effect.gen(function* () {
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const response = yield* client.execute(
    HttpClientRequest.get(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity",
    ).pipe(
      HttpClientRequest.setHeader("Metadata-Flavor", "Google"),
      HttpClientRequest.setUrlParams({ audience: ENTRA_TOKEN_EXCHANGE_AUDIENCE }),
    ),
  );
  return Redacted.make((yield* response.text).trim());
}).pipe(
  Effect.provide(FetchHttpClient.layer),
  Effect.mapError(assertionFailure("Cannot get a Google ID token from the metadata server")),
);

/**
 * A JWT for Entra's token exchange audience from IAM outbound identity
 * federation, requested with the host role's own credentials (env, container
 * or instance metadata) from STS in the host's region: `GetWebIdentityToken`
 * has no global endpoint. Its `sub` is the role's ARN.
 */
const awsWebIdentityToken = Effect.gen(function* () {
  // Loaded on AWS hosts only: the Node credential chain has no browser build.
  const aws = yield* Effect.promise(() => import("@distilled.cloud/aws/Credentials"));
  const sts = yield* Effect.promise(() => import("@distilled.cloud/aws/sts"));
  const region = yield* Config.String("AWS_REGION").pipe(
    Config.orElse(() => Config.String("AWS_DEFAULT_REGION")),
    Config.withDefault("us-east-1"),
  );
  const response = yield* sts
    .getWebIdentityToken({
      Audience: [ENTRA_TOKEN_EXCHANGE_AUDIENCE],
      SigningAlgorithm: "RS256",
      DurationSeconds: 300,
      region,
    })
    .pipe(Effect.provide(Layer.mergeAll(aws.fromNodeProviderChain(), FetchHttpClient.layer)));
  const token = response.WebIdentityToken;
  if (token === undefined) {
    return yield* Effect.fail({ message: "STS returned no WebIdentityToken" });
  }
  return token;
}).pipe(Effect.mapError(assertionFailure("Cannot get a web identity token from AWS STS")));

/**
 * Resolve a distilled operation with the host's Azure credentials, once when the binding's layer is built:
 *
 * - in a bundle built with {@link managedIdentityHostBundle}: the host's
 *   managed identity (`fromManagedIdentity`);
 * - in a bundle of a Google-service-account or AWS-role host that {@link Bind}
 *   federated: the host's Google ID token or IAM role token, exchanged at
 *   Microsoft Entra ID (`fromClientAssertion`);
 * - on a host whose platform issues OIDC tokens (a Cloudflare Worker) that
 *   {@link Bind} federated: its token, exchanged the same way;
 * - on a host {@link Bind} created a client secret for: that secret
 *   (`fromClientSecret`), read back from the runtime env;
 * - otherwise as-is (the deployer's credentials).
 *
 * Each operation asks for its own token audience (`tokenFor(scope)`).
 */
export const withCredentials: <Op>(operation: Effect.Effect<Op, never, any>) => Effect.Effect<Op> =
  Effect.fn(function* <Op>(operation: Effect.Effect<Op, never, any>) {
    if (globalThis.__ALCHEMY_HOST_IDENTITY__ === MANAGED_IDENTITY) {
      const credentials = yield* credentialsOf(fromManagedIdentity());
      return yield* (operation as Effect.Effect<Op>).pipe(
        Effect.provide(
          Layer.mergeAll(Layer.succeed(Credentials, credentials), FetchHttpClient.layer),
        ),
      );
    }
    const runtime = yield* CurrentRuntimeContext;
    // A host running as a Google service account or an AWS role exchanges
    // its platform's token for Azure tokens; it never has a secret.
    if (
      globalThis.__ALCHEMY_HOST_IDENTITY__ === "GCP.IAM.ServiceAccount" ||
      globalThis.__ALCHEMY_HOST_IDENTITY__ === "AWS.IAM.Role"
    ) {
      const federatedClientId =
        globalThis.__ALCHEMY_RUNTIME__ && runtime !== undefined
          ? yield* runtime.get<string>(FEDERATED_CLIENT_ID_ENV)
          : undefined;
      if (runtime === undefined || federatedClientId === undefined) {
        return yield* operation as Effect.Effect<Op>;
      }
      const credentials = yield* credentialsOf(
        fromClientAssertion({
          tenantId: (yield* runtime.get<string>(IDENTITY_ENV.tenantId)) ?? "",
          clientId: federatedClientId,
          assertion:
            globalThis.__ALCHEMY_HOST_IDENTITY__ === "GCP.IAM.ServiceAccount"
              ? googleIdToken
              : awsWebIdentityToken,
        }),
      );
      return yield* (operation as Effect.Effect<Op>).pipe(
        Effect.provide(
          Layer.mergeAll(Layer.succeed(Credentials, credentials), FetchHttpClient.layer),
        ),
      );
    }
    // A host whose platform issues OIDC tokens (a Cloudflare Worker)
    // exchanges one; `Bind` set the federated client on that path only.
    const oidcClientId =
      globalThis.__ALCHEMY_RUNTIME__ && runtime?.oidcToken !== undefined
        ? yield* runtime.get<string>(FEDERATED_CLIENT_ID_ENV)
        : undefined;
    if (runtime?.oidcToken !== undefined && oidcClientId !== undefined) {
      const credentials = yield* credentialsOf(
        fromClientAssertion({
          tenantId: (yield* runtime.get<string>(IDENTITY_ENV.tenantId)) ?? "",
          clientId: oidcClientId,
          assertion: runtime.oidcToken(ENTRA_TOKEN_EXCHANGE_AUDIENCE),
        }),
      );
      return yield* (operation as Effect.Effect<Op>).pipe(
        Effect.provide(
          Layer.mergeAll(Layer.succeed(Credentials, credentials), FetchHttpClient.layer),
        ),
      );
    }
    const clientId =
      globalThis.__ALCHEMY_RUNTIME__ && runtime !== undefined
        ? yield* runtime.get<string>(IDENTITY_ENV.clientId)
        : undefined;
    if (runtime === undefined || clientId === undefined) {
      return yield* operation as Effect.Effect<Op>;
    }
    const tenantId = yield* runtime.get<string>(IDENTITY_ENV.tenantId);
    const secret = yield* runtime.get<string | Redacted.Redacted<string>>(
      IDENTITY_ENV.clientSecret,
    );
    const credentials = yield* credentialsOf(
      fromClientSecret({
        tenantId: tenantId ?? "",
        clientId,
        clientSecret: Redacted.isRedacted(secret) ? secret : Redacted.make(secret ?? ""),
        // Data-plane operations take no subscription.
        subscriptionId: "",
      }),
    );
    return yield* (operation as Effect.Effect<Op>).pipe(
      Effect.provide(
        Layer.mergeAll(Layer.succeed(Credentials, credentials), FetchHttpClient.layer),
      ),
    );
  });

/**
 * Turn a logical ID into an env-var-safe suffix, e.g. `my-files` →
 * `MY_FILES`.
 */
export const envSuffix = (logicalId: string) =>
  logicalId.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();
