import type { ProcessTag } from "@alchemy.run/ai/Process";
import type { Gateway } from "@alchemy.run/cloudflare/AI/Gateway";
import type { Providers } from "@alchemy.run/cloudflare/Providers";
import type { Bucket } from "@alchemy.run/cloudflare/R2/Bucket";
import { AI } from "@alchemy.run/cloudflare/Workers/AI";
import { DurableObject, hostNamespaceOf } from "@alchemy.run/cloudflare/Workers/DurableObject";
import { Worker, type WorkerBindingProps } from "@alchemy.run/cloudflare/Workers/Worker";
import { WorkerEntrypoint } from "@alchemy.run/cloudflare/Workers/WorkerEntrypoint";
import { WorkerLoader } from "@alchemy.run/cloudflare/Workers/WorkerLoader";
import * as Output from "alchemy/Output";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { Contracts } from "nanocode-ts";
import type { App, Split as Runner } from "nanocode-ts/cloudflare";
import type { create } from "nanocode-ts/cloudflare/sandbox";
import { ConfigurationError } from "../ConfigurationError.ts";
import type { Egress } from "../Egress.ts";
import { stateBindingOf, type ProcessSettings } from "../internal/declaredProcess.ts";
import { checkBackend, credentialName } from "../internal/endpoints.ts";
import { siblingWorker } from "../internal/siblingWorker.ts";
import type { CatalogModel } from "../Models.ts";
import { Split, type SplitProps } from "./Split.ts";
import { SplitSessions, type SplitSessionsOptions } from "./SplitSessions.ts";
import type { ToolWorker } from "./ToolWorker.ts";

/**
 * Where the runner sends model requests: a route every Nanocode model takes
 * (the provider's API, Bedrock, an Azure OpenAI deployment), a Cloudflare AI
 * Gateway, or a Worker of your own in front of the provider.
 */
export type AgentEgress =
  | Egress<string | Output.Output<string | undefined>>
  | {
      type: "gateway";
      id: string | Gateway["gatewayId"];
      token?: Redacted.Redacted<string>;
      accountId?: string;
    }
  | { type: "service"; worker: Worker | Effect.Effect<Worker> };

type Selection =
  | { provider: Contracts.ModelProvider; model: string }
  | { provider?: never; model: CatalogModel };
type Shell = Pick<
  create.Options<import("nanocode-ts/cloudflare/sandbox").Env>,
  "limits" | "cwd" | "maxFileBytes" | "pythonCpuMs"
>;
type RunnerOptions = Runner.create.Options<App.Env>;

/** Settings the runner passes unchanged to the SDK's `Split.create`. */
export interface AgentRuntime {
  /**
   * Race a second model request against one that is slow to answer, as the
   * SDK's `AgentConfiguration.hedge`. The runtime tunes when it hedges from
   * `window` recent requests, waits at least `floor_ms`, and hedges at most
   * `cap_percent` of requests.
   * @default no hedging
   */
  hedge?: RunnerOptions["hedge"];
  /**
   * Memory the runner isolate may commit to session runtimes. Past it the
   * runner evicts idle sessions and refuses new turns until one fits.
   * @default 83886080 (80 MiB)
   */
  isolateMemoryBudgetBytes?: RunnerOptions["isolateMemoryBudgetBytes"];
  /**
   * How many completed turns the runner keeps a full record of, to compare a
   * request sent again with its ID against. It recognizes an older prompt by its
   * ID alone, and doesn't run that twice either. This does not limit the stored
   * history or what the model reads.
   * @default the Nanocode runtime's own number
   */
  retainedTurns?: RunnerOptions["retainedTurns"];
  /**
   * Milliseconds a Code Mode cell runs before it yields so the session can
   * record progress and continue in a later slice.
   * @default 45000
   */
  cellYieldMs?: RunnerOptions["cellYieldMs"];
}

export type AgentProps = Selection &
  Omit<SplitProps, "main" | "env" | "authority" | "build"> &
  (
    | { token: Redacted.Redacted<string>; authority?: never }
    | { authority: Worker | Effect.Effect<Worker>; token?: never }
  ) &
  (
    | { gateway: Gateway | Effect.Effect<Gateway, never, Providers>; egress?: never }
    | { gateway?: never; egress?: AgentEgress }
  ) & {
    /** Additional allowed model IDs on the same backend and credential. */
    models?: readonly (string | CatalogModel)[];
    /** Compact the context once this many tokens are in use. */
    autoCompactWindowTokens?: number;
    /** Default reasoning level for bound AI.Process sessions. */
    thinking?: Contracts.Thinking;
    instructions?: string;
    maxTokens?: number;
    /** Provision a private shell and file workspace without network access. */
    workspace?:
      | boolean
      | (Shell & {
          /** Content-addressed files stay in this bucket after a session is deleted. */
          bucket?: Bucket;
          /** Minimum size for storing a file in the bucket. */
          externalThresholdBytes?: number;
          /** Private Worker exporting the native PythonRunner entrypoint. */
          python?: Worker;
        });
    /** Run JavaScript cells in isolated dynamic Workers. */
    workerLoader?: boolean;
    subagents?: boolean | { durable?: boolean; concurrency?: number; budgets?: boolean };
    /**
     * Private MCP Workers keyed by server name. Each serves /mcp. The runner
     * keeps each server's tool listing per account in its Durable Objects, so
     * a server must list the same tools for every session of an account.
     */
    mcp?: Record<string, Worker | Effect.Effect<Worker>>;
    /** Private Worker receiving completion metadata at POST /turn. */
    turnEvents?: Worker;
    /** Forward host tool calls to a private Worker that returns JSON. */
    tools?: { worker: Worker; definitions: Contracts.HostTool[]; recover?: boolean } | ToolWorker;
    /** Accept authenticated DELETE requests for individual sessions. */
    deleteSessions?: boolean;
    /** Runner settings passed unchanged to the Nanocode SDK. */
    runtime?: AgentRuntime;
  };

export type AgentSettings = Pick<
  AgentProps,
  | "instructions"
  | "maxTokens"
  | "subagents"
  | "deleteSessions"
  | "autoCompactWindowTokens"
  | "runtime"
> & {
  provider: Contracts.ModelProvider;
  model: string;
  models: string[];
  process?: ProcessSettings;
  guardModels?: boolean;
  workspace?: Shell;
  region?: string;
  backend?: "direct" | "bedrock" | "azure";
  tools?: Contracts.HostTool[];
  recover?: boolean;
  mcp?: string[];
};

/** Bundles nanocode-ts's full build, with all four backends, where it imports the front build. */
const fullBuild = {
  name: "nanocode-full-build",
  resolveId(
    this: { resolve: (source: string, importer?: string, options?: object) => unknown },
    source: string,
    importer: string | undefined,
    options: object,
  ) {
    if (source === "nanocode-ts/nanocode_wasm_front.wasm")
      return this.resolve("nanocode-ts/nanocode_wasm.wasm", importer, {
        ...options,
        skipSelf: true,
      });
  },
};

/**
 * Deploy a private Nanocode runner and SQLite session objects. Give the
 * runner a domain or enable workersDev to connect an external native client.
 * Every bearer of the token can operate every session on this runner.
 *
 * ### Deploying an agent
 * **Example:** A Claude agent with a workspace
 * ```ts
 * const { runner } = yield* Agent("Assistant", {
 *   token: yield* Config.Redacted("ASSISTANT_TOKEN"),
 *   provider: "claude",
 *   model: "claude-haiku-5-5",
 *   workspace: true,
 * });
 * ```
 *
 * ### Tuning the runner
 * **Example:** Set runner limits and share MCP tool listings per account
 * ```ts
 * const { runner } = yield* Agent("Assistant", {
 *   token: yield* Config.Redacted("ASSISTANT_TOKEN"),
 *   model: Models.claude["claude-haiku-5-5"],
 *   mcp: { catalog: yield* CatalogMcp },
 *   runtime: { isolateMemoryBudgetBytes: 64 * 1024 * 1024, retainedTurns: 50 },
 * });
 * ```
 */
export const Agent = <As = never>(id: string, props: AgentProps) => {
  const { provider, model } =
    typeof props.model === "string"
      ? { provider: props.provider!, model: props.model }
      : props.model;
  const models = [
    ...new Set([
      model,
      ...(props.models ?? []).map((entry) => {
        const name = typeof entry === "string" ? entry : entry.model;
        if (
          !name.trim() ||
          (typeof entry !== "string" && entry.provider !== provider) ||
          Contracts.wireProvider(provider, name) !== Contracts.wireProvider(provider, model)
        )
          throw new ConfigurationError({
            message: "Nanocode models must share a backend and wire provider",
          });
        return name;
      }),
    ]),
  ];
  const declaration = Effect.isEffect(props.tools) ? props.tools.declaration : undefined;
  const guardModels =
    declaration?.effectModels || declaration?.models.some((model) => model.middleware.length > 0);
  const deploy = Effect.gen(function* () {
    const {
      token,
      authority: auth,
      mcp,
      turnEvents,
      provider: _provider,
      model: _model,
      models: _models,
      thinking: _thinking,
      gateway: declaredGateway,
      autoCompactWindowTokens,
      instructions,
      maxTokens,
      workspace,
      workerLoader,
      subagents,
      deleteSessions,
      tools: declaredTools,
      egress: supplied,
      runtime,
      ...worker
    } = props;
    const authority = Effect.isEffect(auth) ? yield* auth : auth;
    const gateway = Effect.isEffect(declaredGateway) ? yield* declaredGateway : declaredGateway;
    const egress: AgentEgress =
      supplied ?? (gateway ? { type: "gateway", id: gateway.gatewayId } : { type: "direct" });
    if (gateway && supplied)
      return yield* Effect.die(
        new ConfigurationError({ message: "Choose either gateway or egress" }),
      );
    const { bucket, externalThresholdBytes, python, ...shell } =
      typeof workspace === "object" ? workspace : {};
    for (const [key, value] of Object.entries({
      autoCompactWindowTokens,
      maxFileBytes: shell.maxFileBytes,
      pythonCpuMs: shell.pythonCpuMs,
      isolateMemoryBudgetBytes: runtime?.isolateMemoryBudgetBytes,
      retainedTurns: runtime?.retainedTurns,
      cellYieldMs: runtime?.cellYieldMs,
      ...shell.limits,
    })) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1))
        return yield* Effect.die(new ConfigurationError({ message: "Invalid " + key }));
    }
    if ((!auth && !Redacted.value(token).trim()) || !model.trim())
      return yield* Effect.die(
        new ConfigurationError({ message: "Nanocode requires a nonempty token and model" }),
      );
    if (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens < 1))
      return yield* Effect.die(new ConfigurationError({ message: "Invalid maxTokens" }));
    if (subagents && (provider === "pi" || provider === "antigravity"))
      return yield* Effect.die(
        new ConfigurationError({ message: "Native subagents require Claude or Codex" }),
      );
    if (
      typeof subagents === "object" &&
      subagents.concurrency !== undefined &&
      (!Number.isSafeInteger(subagents.concurrency) || subagents.concurrency < 1)
    )
      return yield* Effect.die(new ConfigurationError({ message: "Invalid subagent concurrency" }));
    const tools = Effect.isEffect(declaredTools)
      ? {
          worker: yield* declaredTools,
          definitions: declaredTools.definitions,
          recover: declaredTools.recover,
        }
      : declaredTools;
    const stateBinding = Effect.isEffect(declaredTools) ? stateBindingOf(id) : undefined;
    if (tools && stateBinding) {
      const scriptName = (yield* siblingWorker(id + "Objects")).workerName;
      const runner =
        guardModels && !declaration?.effectModels ? yield* siblingWorker(id) : undefined;
      yield* tools.worker.bind`${stateBinding}`({
        bindings: [
          ...(runner
            ? [
                {
                  type: "service" as const,
                  name: "MODEL_EGRESS",
                  service: runner.workerName,
                  entrypoint: "ModelEgress",
                },
              ]
            : []),
          {
            type: "durable_object_namespace",
            name: stateBinding,
            className: "AgentSession",
            scriptName,
            hostNamespace: hostNamespaceOf(scriptName, "AgentSession"),
          },
        ],
      });
    }
    const pdfPages = Effect.isEffect(declaredTools) ? declaredTools.pdfPages : undefined;
    if (tools && pdfPages) {
      const converter = Effect.isEffect(pdfPages) ? yield* pdfPages : pdfPages;
      yield* tools.worker.bind`NANOCODE_PDF`({
        bindings: [{ type: "service", name: "NANOCODE_PDF", service: converter.workerName }],
      });
    }
    const servers = yield* Effect.forEach(Object.entries(mcp ?? {}), ([name, server]) =>
      Effect.map(
        Effect.isEffect(server) ? server : Effect.succeed(server),
        (worker) => [name, worker] as const,
      ),
    );
    const region = egress.type === "bedrock" ? egress.region : undefined;
    if (egress.type === "bedrock" || egress.type === "azure") checkBackend(provider, model, egress);
    if (egress.type === "azure" && models.length > 1)
      return yield* Effect.die(
        new ConfigurationError({ message: "An Azure OpenAI deployment serves one model" }),
      );
    const settings: AgentSettings = {
      provider,
      model,
      models,
      guardModels,
      process: declaration && {
        name: declaration.name,
        actorKeys: declaration.actorKeys,
        externalSandbox: declaration.externalSandbox,
      },
      instructions,
      maxTokens,
      workspace: workspace && (!declaration || declaration.nativeWorkspace) ? shell : undefined,
      autoCompactWindowTokens,
      subagents,
      deleteSessions,
      runtime,
      region,
      backend: egress.type === "bedrock" || egress.type === "azure" ? egress.type : "direct",
      tools: tools?.definitions,
      recover: tools?.recover,
      mcp: servers.map(([name]) => name),
    };
    const workersAI =
      !declaration?.effectModels &&
      models.some((name) => name.startsWith("@cf/") || name === "glm-5.3");
    if (workersAI && (provider !== "codex" || egress.type !== "gateway"))
      return yield* Effect.die(
        new ConfigurationError({ message: "Workers AI requires the codex provider and a gateway" }),
      );
    if (egress.type === "gateway" && typeof egress.id === "string" && !egress.id.trim())
      return yield* Effect.die(new ConfigurationError({ message: "Missing AI Gateway id" }));
    const inference: WorkerBindingProps = declaration?.effectModels
      ? {}
      : egress.type === "service"
        ? { EGRESS: Effect.isEffect(egress.worker) ? yield* egress.worker : egress.worker }
        : egress.type === "gateway"
          ? {
              AI: AI(),
              GATEWAY_ID: egress.id,
              ...(egress.token ? { GATEWAY_TOKEN: egress.token } : {}),
              ...(workersAI
                ? {
                    WORKERS_AI_ACCOUNT_ID:
                      gateway?.accountId ??
                      egress.accountId ??
                      (yield* Config.String("CLOUDFLARE_ACCOUNT_ID")),
                  }
                : {}),
            }
          : {
              API_KEY:
                egress.apiKey ??
                (yield* Config.Redacted(credentialName(provider, model, egress.type))),
              ...(egress.type === "azure"
                ? {
                    AZURE_OPENAI_SUBDOMAIN: egress.account.customSubDomainName as
                      | string
                      | Output.Output<string>,
                    AZURE_OPENAI_DEPLOYMENT: egress.deployment.deploymentName as
                      | string
                      | Output.Output<string>,
                  }
                : {}),
            };
    if (
      externalThresholdBytes !== undefined &&
      (!bucket || !Number.isSafeInteger(externalThresholdBytes) || externalThresholdBytes < 1)
    )
      return yield* Effect.die(
        new ConfigurationError({
          message: "externalThresholdBytes requires a bucket and a positive integer",
        }),
      );
    const storage = {
      ...(bucket ? { BLOBS: bucket } : {}),
      ...(externalThresholdBytes !== undefined
        ? { BLOB_THRESHOLD: String(externalThresholdBytes) }
        : {}),
    };
    const sandbox = workspace
      ? yield* Worker(id + "Sandbox", {
          main: import.meta.resolve("@alchemy.run/nanocode/Cloudflare/AgentSandbox"),
          workersDev: false,
          compatibility: worker.compatibility,
          env: {
            ...storage,
            SHELL: JSON.stringify(shell),
            ...(python ? { PYTHON: WorkerEntrypoint(python, "PythonRunner") } : {}),
            SESSIONS: DurableObject("AgentSession", {
              scriptName: (yield* siblingWorker(id + "Objects")).workerName,
            }),
          },
        })
      : undefined;
    if (sandbox && tools && stateBinding) {
      yield* tools.worker.bind`${stateBinding + "SANDBOX"}`({
        bindings: [
          {
            type: "service",
            name: stateBinding + "SANDBOX",
            service: sandbox.workerName,
            entrypoint: "SandboxRunner",
          },
          { type: "plain_text", name: stateBinding + "CWD", text: shell.cwd ?? "/workspace" },
        ],
      });
    }
    const split = yield* Split(id, {
      ...worker,
      authority,
      main: import.meta.resolve("@alchemy.run/nanocode/Cloudflare/AgentRunner"),
      // Every Cloudflare runner entry in nanocode-ts loads the front build, which runs only
      // Claude and Codex. A Pi or Antigravity runner resolves it to the full build, so the
      // Worker ships one module and stays under Cloudflare's size limit.
      ...(provider === "pi" || provider === "antigravity"
        ? { build: { input: { plugins: [fullBuild] } } }
        : {}),
      env: {
        ...(auth ? { AUTH: authority! } : { TOKEN: token }),
        ...(turnEvents ? { TURN_EVENTS: turnEvents } : {}),
        ...Object.fromEntries(servers.map(([, server], i) => ["MCP_" + i, server])),
        ...storage,
        ...(workerLoader ? { LOADER: WorkerLoader() } : {}),
        SETTINGS: JSON.stringify(settings),
        // The SDK's default for a session whose first turn names no model.
        CLAUDE_MODEL: model,
        ...inference,
        ...(sandbox ? { SANDBOX: WorkerEntrypoint(sandbox, "SandboxRunner") } : {}),
        ...(stateBinding ? { TOOL_STATE: stateBinding } : {}),
        ...(tools ? { TOOLS: tools.worker } : {}),
        // A runner keeps the declaration it loads. Naming the version that serves
        // it replaces the runners when only the instructions or tools change.
        ...(tools && declaration
          ? {
              TOOLS_VERSION: tools.worker.versionId.pipe(Output.map((version) => version ?? "")),
            }
          : {}),
      },
    });
    return { ...split, sandbox };
  });
  return Object.assign(deploy, {
    sessions<Service, Name extends string>(
      process: ProcessTag<Service, Name, As>,
      options: Pick<SplitSessionsOptions<never>, "turn" | "timeout" | "token" | "credential"> & {
        /**
         * The agent's runner Worker. Name it for an agent in another namespace, such as
         * `Worker.ref("Team/Assistant")`.
         * @default the runner in the namespace of the Worker that uses these sessions
         */
        readonly runner?: Effect.Effect<Worker>;
      } = {},
    ) {
      if (props.authority && !options.token && !options.credential)
        throw new ConfigurationError({
          message: "Provide a caller token for the Nanocode authority",
        });
      return SplitSessions<Service, Name, never, As>(process, {
        ...options,
        declaration,
        runner: options.runner ?? siblingWorker(id),
        provider,
        model,
        models,
        deleteSessions: props.deleteSessions,
        turn: { thinking: props.thinking, ...options.turn },
        ...(options.token || options.credential ? {} : { bindToken: props.token }),
      });
    },
  });
};
