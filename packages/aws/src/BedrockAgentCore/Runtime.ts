import { createHash } from "node:crypto";
import { Docker } from "@alchemy.run/docker/Docker";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as ecr from "@distilled.cloud/aws/ecr";
import * as iam from "@distilled.cloud/aws/iam";
import type { Region } from "@distilled.cloud/aws/Region";
import { Unowned } from "alchemy/AdoptPolicy";
import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Bundle from "alchemy/Bundle/Bundle";
import { findCwdForBundle, getStableContextDir, resolveMainPath } from "alchemy/Bundle/TempRoot";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import { Platform, type Main, type PlatformProps } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import { type LookupMethod, Resource, type ResourceBinding } from "alchemy/Resource";
import { createHostRuntimeContext, type HostRuntimeContext } from "alchemy/Runtime/Process";
import { type ServerHost } from "alchemy/Runtime/ServerHost";
import { envStrings } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { createInternalTags, createTagsList, hasAlchemyTags, hasTags } from "alchemy/Tags";
import { sameValue } from "alchemy/Util/equal";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type * as rolldown from "rolldown";
import { roleHostBundle } from "../AWSBindings.ts";
import type { Credentials } from "../Credentials.ts";
import { buildAndPushEcrImage } from "../ECR/Image.ts";
import { AWSEnvironment } from "../Environment.ts";
import type { PolicyStatement } from "../IAM/Policy.ts";
import { redactValues } from "../internal/RedactedTags.ts";
import type { Providers } from "../Providers.ts";
import {
  AgentCoreProvisioningFailed,
  holds,
  createAgentCoreName,
  readAgentCoreTags,
  retryWhileConflict,
  retryWhileValidation,
  syncAgentCoreTags,
} from "./internal.ts";

/**
 * The deployable artifact of an agent runtime — a container image in ECR or
 * a managed-runtime code bundle in S3. Passed through to the AgentCore API
 * unchanged — see the AWS SDK `AgentRuntimeArtifact` shape.
 */
export type RuntimeArtifact = control.AgentRuntimeArtifact;

export interface RuntimeProps extends PlatformProps {
  /**
   * Name of the agent runtime. Must match `[a-zA-Z][a-zA-Z0-9_]{0,47}`
   * (underscores, no hyphens). If omitted, a deterministic physical name is
   * generated from the app, stage, and logical ID. Changing the name triggers
   * a replacement.
   */
  agentRuntimeName?: string;
  /**
   * A description of the agent runtime.
   */
  description?: Redacted.Redacted<string>;
  /**
   * The deployable artifact: `{ containerConfiguration: { containerUri } }`
   * for an ECR image, or `{ codeConfiguration: ... }` for a managed-runtime
   * code bundle. Leave it out when the runtime hosts a program (`main`).
   */
  agentRuntimeArtifact?: RuntimeArtifact;
  /**
   * The ARN of an IAM role the runtime assumes. Must trust
   * `bedrock-agentcore.amazonaws.com`. Leave it out when the runtime hosts
   * a program (`main`): Alchemy creates the role, and grants it what the
   * program's bindings need.
   */
  roleArn?: string;
  /**
   * The module of the program the runtime hosts, usually
   * `import.meta.filename`. It is bundled and built into an ARM64 image at
   * deploy. Each session of the runtime runs the program in a microVM of
   * its own: an invocation reaches its `fetch` as `POST /invocations`.
   */
  main?: string;
  /**
   * Named export to load from `main`.
   * @default "default"
   */
  handler?: string;
  /**
   * Environment variables of the hosted program, beside the ones its
   * bindings add.
   */
  env?: Record<string, any>;
  /**
   * Bundler options for the hosted program.
   */
  build?: Bundle.BundleConfig;
  /**
   * The image the hosted program is built on.
   */
  docker?: {
    /**
     * The base image. It must have `bun`, unless `setup` installs it.
     * @default "oven/bun:1"
     */
    base?: string;
    /**
     * Commands run as root while the image is built, before the program is
     * copied in: `["npm install -g bun @anthropic-ai/claude-code && npm cache clean --force"]`. They
     * run in the ARM64 image, so the machine that deploys needs Docker's
     * emulation (Docker Desktop has it; a Linux runner needs QEMU's
     * `binfmt`).
     */
    setup?: string[];
  };
  /**
   * Network access for the runtime.
   * @default { networkMode: "PUBLIC" }
   */
  networkConfiguration?: control.NetworkConfiguration;
  /**
   * The protocol the hosted agent serves (`HTTP`, `MCP`, or `A2A`).
   */
  protocolConfiguration?: control.ProtocolConfiguration;
  /**
   * Inbound authorization for `InvokeAgentRuntime` (JWT bearer tokens).
   * Omit for SigV4 (IAM).
   */
  authorizerConfiguration?: control.AuthorizerConfiguration;
  /**
   * Request headers forwarded to the agent container.
   */
  requestHeaderConfiguration?: control.RequestHeaderConfiguration;
  /**
   * Idle-session and max-lifetime configuration.
   */
  lifecycleConfiguration?: control.LifecycleConfiguration;
  /**
   * Environment variables injected into the agent container.
   */
  environmentVariables?: Record<string, string>;
  /**
   * Runtime platform version, e.g. `"V2"` for snapshot-restored microVMs.
   * When omitted, AgentCore's default (`"V1"`) applies on create and an
   * existing runtime keeps its current platform version.
   */
  platformVersion?: string;
  /**
   * File systems mounted in each session, passed through to the AgentCore
   * API unchanged: `{ sessionStorage: { mountPath } }` keeps a session's
   * files across its containers, `{ s3BucketMount }` mounts a bucket (with
   * `{runtimeSessionId}` in its prefix, a folder per session), and
   * `{ s3FilesAccessPoint }` or an EFS access point shares files between
   * sessions. Mounts need platform version `"V2"`, which a runtime with
   * mounts (its own or its bindings') uses unless `platformVersion` says
   * otherwise.
   */
  filesystemConfigurations?: control.FilesystemConfiguration[];
  /**
   * The CPU architecture sessions run on. It is fixed when the runtime is
   * created: changing it replaces the runtime.
   * @default ARM64
   */
  cpuConfigurations?: control.CpuConfiguration[];
  /**
   * A committed baseline of CPU and memory for each session, which a
   * session may burst above. Needs platform version `"V2"`.
   */
  resourceConfigurations?: control.ResourceConfiguration[];
  /**
   * Lifecycle hooks of the runtime, such as the build warmup hook.
   */
  hooksConfiguration?: control.RuntimeHooksConfiguration;
  /**
   * Ports of a session that callers may reach beside the invocation port.
   */
  allowedPorts?: control.AllowedPort[];
  /**
   * The ARN of an `AWS.IAM.WorkloadIdentityTemplate` that names this runtime.
   * With one, every AWS call it makes with its role carries its own
   * identity, which a policy can match (`aws:OriginIdentity/Subject`) and
   * CloudTrail records. Deploying it needs
   * `iam:PassWorkloadIdentityTemplate` on the template. Once set it can be
   * changed, and is left as it is when the prop is removed. In preview.
   */
  workloadIdentityTemplateArn?: string;
  /**
   * Tags to apply to the runtime. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface Runtime extends Resource<
  "AWS.BedrockAgentCore.Runtime",
  RuntimeProps,
  {
    /**
     * The unique identifier of the agent runtime.
     */
    agentRuntimeId: string;
    /**
     * The ARN of the agent runtime.
     */
    agentRuntimeArn: string;
    /**
     * The current version of the agent runtime (bumped on every update).
     */
    agentRuntimeVersion: string;
    /**
     * Name of the agent runtime.
     */
    agentRuntimeName: string;
    /**
     * Current status of the agent runtime (e.g. `READY`).
     */
    status: string;
    /**
     * The ARN of the workload identity template that names this runtime, when
     * it has one.
     */
    workloadIdentityTemplateArn: string | undefined;
    /**
     * The role Alchemy created for a hosted program. Unset for a runtime
     * given its own `roleArn`.
     */
    roleName: string | undefined;
    /**
     * The ECR repository Alchemy created for a hosted program's image.
     */
    repositoryName: string | undefined;
    /**
     * The image a hosted program was last built into.
     */
    imageUri: string | undefined;
  },
  {
    env?: Record<string, any>;
    policyStatements?: PolicyStatement[];
    /**
     * File systems a binding mounts in each session (`AWS.EFS.Mount`,
     * `AWS.S3.MountBucket`), after the runtime's own
     * `filesystemConfigurations`. A path given twice keeps the first.
     */
    filesystemConfigurations?: control.FilesystemConfiguration[];
  },
  Providers,
  RuntimeLookup
> {}

/**
 * The runtime's own mounts, then those its bindings add, one per mount path
 * (the first wins). Unset when there are none, so an existing runtime keeps
 * what it has.
 */
const mountsOf = (
  declared: control.FilesystemConfiguration[] | undefined,
  bindings: ReadonlyArray<ResourceBinding<Runtime["Binding"]>>,
): control.FilesystemConfiguration[] | undefined => {
  const bound = bindings
    .filter(
      (binding: ResourceBinding<Runtime["Binding"]> & { action?: string }) =>
        binding.action !== "delete",
    )
    .flatMap((binding) => binding.data?.filesystemConfigurations ?? []);
  if (bound.length === 0) return declared;
  const byPath = new Map<string, control.FilesystemConfiguration>();
  for (const mount of [...(declared ?? []), ...bound]) {
    const path = mountPathOf(mount);
    if (!byPath.has(path)) byPath.set(path, mount);
  }
  return [...byPath.values()];
};

const mountPathOf = (mount: control.FilesystemConfiguration): string =>
  mount.sessionStorage?.mountPath ??
  mount.efsAccessPoint?.mountPath ??
  mount.s3FilesAccessPoint?.mountPath ??
  mount.s3BucketMount?.mountPath ??
  mount.capacityProviderVolume?.mountPath ??
  JSON.stringify(mount);

export type RuntimeServices = Credentials | Region | ServerHost | AWSEnvironment;

export type RuntimeShape = Main<RuntimeServices>;

export interface RuntimeRuntimeContext extends HostRuntimeContext {
  readonly Type: "AWS.BedrockAgentCore.Runtime";
}

/**
 * Props for {@link Runtime.lookup}: find a runtime this stack doesn't
 * manage, in the ambient account and region.
 */
export interface RuntimeLookup {
  /** The id of the existing runtime. */
  agentRuntimeId: string;
}

/**
 * An Amazon Bedrock AgentCore Runtime — serverless hosting for containerized
 * AI agents.
 *
 * A runtime deploys an agent (an ECR container image or managed-runtime code
 * bundle) behind the `InvokeAgentRuntime` data-plane API with session
 * isolation, scaling, and identity built in. Each configuration change
 * publishes a new immutable runtime version.
 *
 * ### Creating Runtimes
 * **Example:** Container-Backed Agent Runtime
 * ```typescript
 * import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
 *
 * const runtime = yield* AgentCore.Runtime("MyAgent", {
 *   agentRuntimeArtifact: {
 *     containerConfiguration: {
 *       containerUri: `${account}.dkr.ecr.us-west-2.amazonaws.com/my-agent:latest`,
 *     },
 *   },
 *   roleArn: role.roleArn,
 * });
 * ```
 *
 * ### Hosting a program
 * Give the runtime a `main` and it hosts that program: each session runs it
 * in a microVM of its own, as a role Alchemy creates and grants what the
 * program's bindings need. An invocation reaches the program's `fetch` as
 * `POST /invocations`.
 *
 * The microVM is a sandbox: code an agent runs there can use whatever the
 * program can. A binding that would put a secret there fails the deploy
 * unless it runs in a gateway (`AWS.Lambda.SandboxGateway`).
 *
 * **Example:** An Effect-native program on a runtime
 * ```typescript
 * export default class Agent extends AWS.BedrockAgentCore.Runtime<Agent>()(
 *   "Agent",
 *   { main: import.meta.filename },
 *   Effect.gen(function* () {
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const { prompt } = (yield* request.json) as { prompt: string };
 *         return yield* HttpServerResponse.json({ echo: prompt });
 *       }).pipe(Effect.orDie),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ### Invoking from a Function
 * **Example:** Invoke the Agent
 * ```typescript
 * // init
 * const invoke = yield* AgentCore.InvokeAgentRuntime(runtime);
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     // runtime
 *     const response = yield* invoke({
 *       runtimeSessionId: "session-0000000000000000000000000000000001",
 *       payload: JSON.stringify({ prompt: "hello" }),
 *     });
 *     return HttpServerResponse.json({ contentType: response.contentType });
 *   }),
 * };
 * ```
 *
 * ### Looking up an existing runtime
 * `Runtime.lookup` references a runtime Alchemy doesn't manage (created in the
 * console or by another stack), found by `agentRuntimeId`. It is read during
 * plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing runtime
 * ```typescript
 * const existing = AWS.BedrockAgentCore.Runtime.lookup({ agentRuntimeId: "..." });
 * ```
 *
 * @resource
 */
export const Runtime: Platform<Runtime, RuntimeServices, RuntimeShape, RuntimeRuntimeContext> &
  LookupMethod<Runtime> = Platform("AWS.BedrockAgentCore.Runtime", {
  createRuntimeContext: createHostRuntimeContext("AWS.BedrockAgentCore.Runtime") as (
    id: string,
  ) => RuntimeRuntimeContext,
  // A session's microVM runs whatever an agent is told to run.
  sandbox: {},
});

/** What Alchemy owns beside the runtime when it hosts a program. */
interface ProgramAttributes {
  readonly roleName: string | undefined;
  readonly repositoryName: string | undefined;
  readonly imageUri: string | undefined;
}

const NO_PROGRAM: ProgramAttributes = {
  roleName: undefined,
  repositoryName: undefined,
  imageUri: undefined,
};

/** The port the service sends invocations and health checks to. */
const RUNTIME_PORT = 8080;

/** Statuses indicating an in-flight transition to wait out. */
const RUNTIME_TRANSIENT = new Set(["CREATING", "UPDATING"]);

export const RuntimeProvider = () =>
  Provider.effect(
    Runtime,
    Effect.gen(function* () {
      const stack = yield* Stack;
      const docker = yield* Docker;
      const { dotAlchemy } = yield* AlchemyContext;
      const virtualEntryPlugin = yield* Bundle.virtualEntryPlugin;

      const alchemyEnv = {
        ALCHEMY_STACK_NAME: stack.name,
        ALCHEMY_STAGE: stack.stage,
        ALCHEMY_PHASE: "runtime",
      };

      const createName = Effect.fn(function* (
        id: string,
        props: Pick<RuntimeProps, "agentRuntimeName">,
      ) {
        return props.agentRuntimeName ?? (yield* createAgentCoreName(id));
      });

      /** The role a hosted program runs as: made on a miss, adopted when it carries our tags. */
      const ensureRole = Effect.fn(function* (id: string, roleName: string) {
        const { accountId, region } = yield* AWSEnvironment.current;
        const tags = yield* createInternalTags(id);
        const role = yield* iam
          .createRole({
            RoleName: roleName,
            AssumeRolePolicyDocument: JSON.stringify({
              Version: "2012-10-17",
              Statement: [
                {
                  Effect: "Allow",
                  Principal: { Service: "bedrock-agentcore.amazonaws.com" },
                  Action: "sts:AssumeRole",
                  // AgentCore may assume the role for this account's runtimes only.
                  Condition: { StringEquals: { "aws:SourceAccount": accountId } },
                },
              ],
            }),
            Tags: createTagsList(tags),
          })
          .pipe(
            Effect.catchTag("EntityAlreadyExistsException", () =>
              iam.getRole({ RoleName: roleName }).pipe(
                Effect.filterOrFail(
                  (existing) => hasTags(tags, existing.Role?.Tags),
                  () =>
                    new AgentCoreProvisioningFailed({
                      message: `Role '${roleName}' already exists and is not managed by alchemy`,
                    }),
                ),
              ),
            ),
          );
        // What every runtime needs: its image and its logs.
        yield* iam.putRolePolicy({
          RoleName: roleName,
          PolicyName: "runtime",
          PolicyDocument: JSON.stringify({
            Version: "2012-10-17",
            Statement: [
              {
                Effect: "Allow",
                Action: ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"],
                Resource: [`arn:aws:ecr:${region}:${accountId}:repository/*`],
              },
              { Effect: "Allow", Action: ["ecr:GetAuthorizationToken"], Resource: ["*"] },
              {
                Effect: "Allow",
                Action: [
                  "logs:CreateLogGroup",
                  "logs:CreateLogStream",
                  "logs:PutLogEvents",
                  "logs:DescribeLogStreams",
                  "logs:DescribeLogGroups",
                ],
                Resource: ["*"],
              },
            ],
          }),
        });
        return role.Role!.Arn!;
      });

      /** The ECR repository a hosted program's image is pushed to. */
      const ensureRepository = Effect.fn(function* (
        repositoryName: string,
        tags: Record<string, string>,
      ) {
        const created = yield* ecr
          .createRepository({
            repositoryName,
            imageTagMutability: "MUTABLE",
            tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
          })
          .pipe(
            Effect.catchTag("RepositoryAlreadyExistsException", () =>
              Effect.map(
                ecr.describeRepositories({ repositoryNames: [repositoryName] }),
                (found) => ({
                  repository: found.repositories?.[0],
                }),
              ),
            ),
          );
        const repositoryUri = created.repository?.repositoryUri;
        if (repositoryUri === undefined) {
          return yield* new AgentCoreProvisioningFailed({
            message: `Failed to resolve ECR repository '${repositoryName}'`,
          });
        }
        return repositoryUri;
      });

      /** Grant the role what the program's bindings need, and collect their environment. */
      const attachBindings = Effect.fn(function* (
        roleName: string,
        bindings: ReadonlyArray<ResourceBinding<Runtime["Binding"]>>,
      ) {
        const active = bindings.filter(
          (binding: ResourceBinding<Runtime["Binding"]> & { action?: string }) =>
            binding.action !== "delete",
        );
        const env = active
          .map((binding) => binding?.data?.env)
          .reduce((acc, value) => ({ ...acc, ...value }), {});
        const statements = active.flatMap(
          (binding) =>
            binding?.data?.policyStatements?.map((statement) => ({
              ...statement,
              Sid: statement.Sid?.replace(/[^A-Za-z0-9]+/gi, ""),
            })) ?? [],
        );
        if (statements.length > 0) {
          yield* iam.putRolePolicy({
            RoleName: roleName,
            PolicyName: "bindings",
            PolicyDocument: JSON.stringify({ Version: "2012-10-17", Statement: statements }),
          });
        } else {
          yield* iam
            .deleteRolePolicy({ RoleName: roleName, PolicyName: "bindings" })
            .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.void));
        }
        return env;
      });

      /** Bundle the program into the files its image holds. */
      const bundleProgram = Effect.fn(function* (props: RuntimeProps) {
        const handler = props.handler ?? "default";
        const realMain = yield* resolveMainPath(props.main!);
        const cwd = yield* findCwdForBundle(realMain);
        const buildBundle = (entry: string, plugins?: rolldown.RolldownPluginOption) =>
          Bundle.build(
            roleHostBundle({
              ...props.build?.input,
              input: entry,
              cwd,
              platform: "node",
              // The container runs on `bun`: the runtime provides `bun` and
              // `bun:*`, and `@effect/platform-bun` picks its Bun exports.
              external: [
                "bun",
                "bun:*",
                ...((props.build?.input?.external as string[] | undefined) ?? []),
              ],
              resolve: {
                conditionNames: [...Bundle.BUN_CONDITION_NAMES],
                ...props.build?.input?.resolve,
              },
              plugins: [props.build?.input?.plugins, plugins],
            }),
            {
              ...props.build?.output,
              format: "esm",
              sourcemap: props.build?.output?.sourcemap ?? false,
              minify: props.build?.output?.minify ?? false,
              entryFileNames: "index.mjs",
            },
            props.build,
          );
        const output = props.isExternal
          ? yield* buildBundle(realMain)
          : yield* buildBundle(
              realMain,
              virtualEntryPlugin(
                (importPath) => `
import { bootstrap } from "@alchemy.run/aws/Bootstrap/AgentCore";
import { ${handler} as entrypoint } from ${JSON.stringify(importPath)};

await bootstrap(entrypoint);
`,
              ),
            );
        // Every emitted file: dynamic imports split into chunks the entry needs.
        const files = output.files.map((file) => ({
          path: file.path,
          content:
            typeof file.content === "string"
              ? new TextEncoder().encode(file.content)
              : file.content,
        }));
        return { files, hash: output.hash };
      });

      /** Build the program's image and push it. AgentCore runs ARM64 images only. */
      const buildAndPushImage = Effect.fn(function* (
        id: string,
        props: RuntimeProps,
        repositoryUri: string,
        program: { files: { path: string; content: Uint8Array<ArrayBufferLike> }[]; hash: string },
      ) {
        const realMain = yield* resolveMainPath(props.main!);
        const context = yield* getStableContextDir(realMain, dotAlchemy, `${id}-image`);
        const setup = props.docker?.setup ?? [];
        // What the image is built from beside the program names it too, so
        // a changed `setup` is a new image.
        const built =
          setup.length === 0
            ? program.hash
            : yield* Effect.sync(() =>
                createHash("sha256")
                  .update(JSON.stringify([program.hash, props.docker?.base, setup]))
                  .digest("hex")
                  .slice(0, 32),
              );
        const imageUri = `${repositoryUri}:${built}`;
        yield* docker.materialize({
          context,
          dockerfile: [
            `FROM ${props.docker?.base ?? "oven/bun:1"}`,
            ...setup.map((command) => `RUN ${command}`),
            `WORKDIR /app`,
            `COPY index.mjs /app/index.mjs`,
            // Any other chunks the bundle emitted; a small bundle has none.
            `COPY *.js /app/`,
            `ENV PORT=${RUNTIME_PORT}`,
            `EXPOSE ${RUNTIME_PORT}`,
            `ENTRYPOINT ["bun", "/app/index.mjs"]`,
          ].join("\n"),
          files: program.files.map((file, index) => ({
            path: index === 0 ? "index.mjs" : file.path,
            content: file.content,
          })),
        });
        return yield* buildAndPushEcrImage(docker, {
          imageUri,
          context,
          platform: "linux/arm64",
        });
      });

      /** What Alchemy owns beside a runtime, as the last deploy recorded it. */
      const programOf = (output: ProgramAttributes | undefined): ProgramAttributes => ({
        roleName: output?.roleName,
        repositoryName: output?.repositoryName,
        imageUri: output?.imageUri,
      });

      const getRuntimeOrUndefined = Effect.fn(function* (agentRuntimeId: string) {
        return yield* control
          .getAgentRuntime({ agentRuntimeId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listAgentRuntimes.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.agentRuntimes ?? [])
          .find((s) => s.agentRuntimeName === name);
        return summary === undefined
          ? undefined
          : yield* getRuntimeOrUndefined(summary.agentRuntimeId);
      });

      const waitForSettled = Effect.fn(function* (agentRuntimeId: string) {
        return yield* getRuntimeOrUndefined(agentRuntimeId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("5 seconds"),
            until: (r) => r === undefined || !RUNTIME_TRANSIENT.has(r.status),
            times: 60,
          }),
        );
      });

      /** Whether something that was declared is not what the runtime has. */
      const differs = (desired: unknown, observed: unknown) => !holds(observed, desired);

      const toAttributes = (
        runtime: control.GetAgentRuntimeResponse,
        program: ProgramAttributes = NO_PROGRAM,
      ) => ({
        agentRuntimeId: runtime.agentRuntimeId,
        agentRuntimeArn: runtime.agentRuntimeArn,
        agentRuntimeVersion: runtime.agentRuntimeVersion,
        agentRuntimeName: runtime.agentRuntimeName,
        status: runtime.status,
        workloadIdentityTemplateArn: runtime.workloadIdentityTemplateArn,
        ...program,
      });

      return Runtime.Provider.of({
        stables: ["agentRuntimeId", "agentRuntimeArn", "agentRuntimeName"],

        list: () =>
          Effect.gen(function* () {
            const pages = yield* control.listAgentRuntimes.pages({}).pipe(Stream.runCollect);
            const summaries = Array.from(pages).flatMap((page) => page.agentRuntimes ?? []);
            const hydrated = yield* Effect.forEach(
              summaries,
              (s) => getRuntimeOrUndefined(s.agentRuntimeId),
              { concurrency: 5 },
            );
            return hydrated.filter((r) => r !== undefined).map((r) => toAttributes(r));
          }),

        lookup: Effect.fn(function* ({ agentRuntimeId }) {
          const runtime = yield* getRuntimeOrUndefined(agentRuntimeId);
          if (runtime === undefined || runtime.status === "DELETING") {
            return undefined;
          }
          const attrs = toAttributes(runtime);
          return attrs;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const runtime = output?.agentRuntimeId
            ? yield* getRuntimeOrUndefined(output.agentRuntimeId)
            : yield* findByName(yield* createName(id, olds ?? ({} as RuntimeProps)));
          if (runtime === undefined || runtime.status === "DELETING") {
            return undefined;
          }
          const attrs = toAttributes(runtime, programOf(output));
          const tags = yield* readAgentCoreTags(runtime.agentRuntimeArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        diff: Effect.fn(function* ({ id, news, olds }) {
          if (!isResolved(news)) return undefined;
          const oldName = yield* createName(id, olds ?? ({} as RuntimeProps));
          const newName = yield* createName(id, news ?? ({} as RuntimeProps));
          if (oldName !== newName) {
            return { action: "replace" } as const;
          }
          // The architecture is fixed when the runtime is created.
          if (
            JSON.stringify(olds?.cpuConfigurations ?? null) !==
            JSON.stringify(news?.cpuConfigurations ?? null)
          ) {
            return { action: "replace" } as const;
          }
          // artifact, role, network, protocol, env vars, and tags converge
          // via update (each update publishes a new runtime version).
        }),

        reconcile: Effect.fn(function* ({ id, news, bindings, output, session }) {
          const declared = news ?? ({} as RuntimeProps);
          const name = output?.agentRuntimeName ?? (yield* createName(id, declared));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...declared.tags, ...internalTags };

          // 0. PROGRAM — a hosted program is bundled into an image, and
          // runs as a role that holds what its bindings need.
          let props = declared;
          let program = programOf(output);
          if (declared.main !== undefined) {
            const roleName =
              output?.roleName ?? (yield* createPhysicalName({ id: `${id}-role`, maxLength: 64 }));
            const repositoryName =
              output?.repositoryName ??
              (yield* createPhysicalName({ id: `${id}-repo`, maxLength: 256, lowercase: true }));
            const roleArn = yield* ensureRole(id, roleName);
            const bindingEnv = yield* attachBindings(roleName, bindings);
            const repositoryUri = yield* ensureRepository(repositoryName, desiredTags);
            const bundled = yield* bundleProgram(declared);
            const imageUri = yield* buildAndPushImage(id, declared, repositoryUri, bundled);
            props = {
              ...declared,
              roleArn,
              agentRuntimeArtifact: { containerConfiguration: { containerUri: imageUri } },
              environmentVariables: envStrings({
                ...bindingEnv,
                ...alchemyEnv,
                ...declared.env,
                ...declared.environmentVariables,
              }),
            };
            program = { roleName, repositoryName, imageUri };
          } else if (
            bindings.some(
              (binding: ResourceBinding<Runtime["Binding"]> & { action?: string }) =>
                binding.action !== "delete" &&
                ((binding.data?.policyStatements?.length ?? 0) > 0 ||
                  Object.keys(binding.data?.env ?? {}).length > 0),
            )
          ) {
            return yield* new AgentCoreProvisioningFailed({
              message: `agent runtime '${name}' was given bindings but runs an image of its own. Bindings grant the role Alchemy creates for a hosted program: give the runtime a \`main\`, or grant your own \`roleArn\`.`,
            });
          }
          // Mounts the program's bindings add (a workspace's file system)
          // follow the runtime's own, and mounts need the second platform.
          const mounts = mountsOf(declared.filesystemConfigurations, bindings);
          props = {
            ...props,
            filesystemConfigurations: mounts,
            platformVersion:
              props.platformVersion ??
              (mounts !== undefined && mounts.length > 0 ? "V2" : undefined),
          };
          if (props.agentRuntimeArtifact === undefined || props.roleArn === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `agent runtime '${name}' needs \`agentRuntimeArtifact\` and \`roleArn\`, or a program (\`main\`)`,
            });
          }
          const artifact = props.agentRuntimeArtifact;
          const environmentVariables =
            props.environmentVariables && redactValues(props.environmentVariables);
          const roleArn = props.roleArn;
          const networkConfiguration = props.networkConfiguration ?? {
            networkMode: "PUBLIC",
          };

          // 1. OBSERVE
          let runtime = output?.agentRuntimeId
            ? yield* getRuntimeOrUndefined(output.agentRuntimeId)
            : undefined;
          if (runtime === undefined) {
            runtime = yield* findByName(name);
          }

          // 2. ENSURE — a freshly created IAM role is not instantly
          // assumable; ride out the transient ValidationException and the
          // name-exists conflict race.
          if (runtime === undefined) {
            const created = yield* control
              .createAgentRuntime({
                agentRuntimeName: name,
                description: props.description,
                agentRuntimeArtifact: artifact,
                roleArn,
                networkConfiguration,
                protocolConfiguration: props.protocolConfiguration,
                authorizerConfiguration: props.authorizerConfiguration,
                requestHeaderConfiguration: props.requestHeaderConfiguration,
                lifecycleConfiguration: props.lifecycleConfiguration,
                environmentVariables,
                platformVersion: props.platformVersion,
                filesystemConfigurations: props.filesystemConfigurations,
                cpuConfigurations: props.cpuConfigurations,
                resourceConfigurations: props.resourceConfigurations,
                hooksConfiguration: props.hooksConfiguration,
                allowedPorts: props.allowedPorts,
                workloadIdentityTemplateArn: props.workloadIdentityTemplateArn,
                tags: desiredTags,
              })
              .pipe(
                retryWhileValidation,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            runtime =
              created === undefined
                ? yield* findByName(name)
                : yield* getRuntimeOrUndefined(created.agentRuntimeId);
          }
          if (runtime === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `agent runtime '${name}' was neither created nor found`,
            });
          }

          runtime = (yield* waitForSettled(runtime.agentRuntimeId)) ?? runtime;
          if (runtime.status === "CREATE_FAILED" || runtime.status === "UPDATE_FAILED") {
            return yield* new AgentCoreProvisioningFailed({
              message: `agent runtime '${name}' failed: ${runtime.failureReason ?? "unknown"}`,
            });
          }

          // 3. SYNC — converge mutable settings from OBSERVED state. Each
          // update publishes a new immutable runtime version.
          const drifted =
            (props.description !== undefined &&
              !sameValue(runtime.description, props.description)) ||
            runtime.roleArn !== roleArn ||
            JSON.stringify(runtime.agentRuntimeArtifact ?? null) !== JSON.stringify(artifact) ||
            JSON.stringify(runtime.networkConfiguration) !== JSON.stringify(networkConfiguration) ||
            !deepEqual(runtime.environmentVariables ?? {}, environmentVariables ?? {}) ||
            (props.protocolConfiguration !== undefined &&
              JSON.stringify(runtime.protocolConfiguration ?? null) !==
                JSON.stringify(props.protocolConfiguration)) ||
            (props.lifecycleConfiguration !== undefined &&
              JSON.stringify(runtime.lifecycleConfiguration ?? null) !==
                JSON.stringify(props.lifecycleConfiguration)) ||
            (props.platformVersion !== undefined &&
              runtime.platformVersion !== props.platformVersion) ||
            (props.workloadIdentityTemplateArn !== undefined &&
              runtime.workloadIdentityTemplateArn !== props.workloadIdentityTemplateArn) ||
            differs(props.filesystemConfigurations, runtime.filesystemConfigurations) ||
            differs(props.resourceConfigurations, runtime.resourceConfigurations) ||
            differs(props.hooksConfiguration, runtime.hooksConfiguration) ||
            differs(props.allowedPorts, runtime.allowedPorts);
          if (drifted) {
            yield* control
              .updateAgentRuntime({
                agentRuntimeId: runtime.agentRuntimeId,
                description: props.description,
                agentRuntimeArtifact: artifact,
                roleArn,
                networkConfiguration,
                protocolConfiguration: props.protocolConfiguration,
                authorizerConfiguration: props.authorizerConfiguration,
                requestHeaderConfiguration: props.requestHeaderConfiguration,
                lifecycleConfiguration: props.lifecycleConfiguration,
                environmentVariables,
                // Unset keeps the observed version, so unrelated updates never move the platform.
                platformVersion: props.platformVersion ?? runtime.platformVersion,
                filesystemConfigurations:
                  props.filesystemConfigurations ?? runtime.filesystemConfigurations,
                resourceConfigurations:
                  props.resourceConfigurations ?? runtime.resourceConfigurations,
                hooksConfiguration: props.hooksConfiguration ?? runtime.hooksConfiguration,
                allowedPorts: props.allowedPorts ?? runtime.allowedPorts,
                workloadIdentityTemplateArn:
                  props.workloadIdentityTemplateArn ?? runtime.workloadIdentityTemplateArn,
              })
              .pipe(retryWhileConflict);
            runtime = (yield* waitForSettled(runtime.agentRuntimeId)) ?? runtime;
          }

          // 3b. SYNC TAGS against observed cloud tags.
          yield* syncAgentCoreTags(runtime.agentRuntimeArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(runtime.agentRuntimeId);
          return toAttributes(runtime, program);
        }),

        // A runtime with live endpoints rejects deletion with a
        // ConflictException until they are gone.
        delete: Effect.fn(function* ({ output }) {
          // Look first: deleting a runtime that is gone is refused as
          // AccessDeniedException, not as a missing resource.
          const found = yield* getRuntimeOrUndefined(output.agentRuntimeId);
          if (found !== undefined && found.status !== "DELETING") {
            yield* control.deleteAgentRuntime({ agentRuntimeId: output.agentRuntimeId }).pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          }
          yield* control.getAgentRuntime({ agentRuntimeId: output.agentRuntimeId }).pipe(
            Effect.map((r) => r.status as string),
            Effect.catchTag("ResourceNotFoundException", () => Effect.succeed("GONE" as string)),
            Effect.repeat({
              schedule: Schedule.fixed("5 seconds"),
              until: (status) => status === "GONE",
              times: 36,
            }),
          );
          // What Alchemy made for a hosted program goes with it.
          if (output.repositoryName !== undefined) {
            yield* ecr
              .deleteRepository({ repositoryName: output.repositoryName, force: true })
              .pipe(Effect.catchTag("RepositoryNotFoundException", () => Effect.void));
          }
          if (output.roleName !== undefined) {
            const roleName = output.roleName;
            yield* Effect.forEach(["runtime", "bindings"], (PolicyName) =>
              iam
                .deleteRolePolicy({ RoleName: roleName, PolicyName })
                .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.void)),
            );
            yield* iam
              .deleteRole({ RoleName: roleName })
              .pipe(Effect.catchTag("NoSuchEntityException", () => Effect.void));
          }
        }),
      });
    }),
  );
