import * as workflows from "@distilled.cloud/cloudflare/workflows";
import { OwnedBySomeoneElse, Unowned } from "alchemy/AdoptPolicy";
import { havePropsChanged, isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as ProviderLayer from "alchemy/Local/ProviderLayer";
import type * as Output from "alchemy/Output";
import { ALCHEMY_PHASE } from "alchemy/Phase";
import type { PlatformServices } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import { isResourceOfType, Resource } from "alchemy/Resource";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { effectClass, taggedFunction } from "alchemy/Util/effect";
import {
  wrapWorkflowInstance as wrapInstance,
  type WorkflowEvent,
  type WorkflowHandle as SharedWorkflowHandle,
  type WorkflowInstanceCreateOptions,
  type WorkflowBatchDeleteResult,
  type WorkflowStep,
} from "alchemy/Workers/Workerd/Workflow";
import type { ConfigError } from "effect/Config";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { Scope } from "effect/Scope";
import * as Stream from "effect/Stream";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import { localAccountId } from "../LocalAccount.ts";
import { generateLocalId } from "../LocalRuntime.ts";
import type { Providers } from "../Providers.ts";
import { Worker, WorkerEnvironment, type WorkerServices } from "../Workers/Worker.ts";
import { generateWorkflowName, workflowPhysicalName } from "./WorkflowName.ts";

export class WorkflowInvalidProps extends Data.TaggedError("WorkflowInvalidProps")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export {
  isWorkflowExport,
  sleep,
  sleepUntil,
  task,
  waitForEvent,
  WorkflowEvent,
  WorkflowStep,
  WorkflowStepContext,
  type WorkflowBackoff,
  type WorkflowBatchDeleteResult,
  type WorkflowCronSchedule,
  type WorkflowInstance,
  type WorkflowInstanceCreateOptions,
  type WorkflowInstanceEvent,
  type WorkflowInstanceRestartOptions,
  type WorkflowInstanceRetention,
  type WorkflowInstanceStatus,
  type WorkflowInstanceSubscribeOptions,
  type WorkflowRollbackContext,
  type WorkflowRollbackOptions,
  type WorkflowStepConfig,
  type WorkflowStepContextData,
  type WorkflowStepEvent,
  type WorkflowSubscriptionEvent,
  type WorkflowTaskConfig,
  type WorkflowTaskOptions,
  type WorkflowWaitForEventOptions,
} from "alchemy/Workers/Workerd/Workflow";

type TypeId = "Cloudflare.Workflow";
const TypeId = "Cloudflare.Workflow" as const;

/**
 * The services available inside a workflow run body.
 *
 * `WorkerEnvironment` is provided to the body at runtime by the workflow
 * export wrapper (see `make(env)` below), so users can access env bindings
 * from inside workflow steps via `yield* WorkerEnvironment` — the type must
 * reflect that or `yield* WorkerEnvironment` fails to type-check inside a
 * body even though it succeeds at runtime.
 *
 * A fresh `Scope` is provided per run-invocation by `WorkflowBridge.run` and
 * threaded into every `task` via the surrounding body context, so `@binding`
 * helpers that acquire per-run resources against the ambient scope (e.g.
 * `Drizzle.Postgres`) resolve them inside workflow steps just as they do in
 * a Worker `fetch`/`queue` handler.
 */
export type WorkflowRunServices = WorkflowEvent | WorkflowStep | WorkerServices | Scope;

export type WorkflowServices = WorkflowRunServices | PlatformServices | RuntimeContext;

/**
 * Metadata stored in the worker export map to distinguish workflow exports
 * from durable object exports at bundle-generation time.
 */
export interface WorkflowExport {
  readonly kind: "workflow";
  readonly make: (env: unknown) => Effect.Effect<WorkflowImpl<any, any, unknown>>;
}

/**
 * Handle returned to the caller at deploy/bind time. Allows starting
 * workflow instances and checking their status from the Api layer.
 */
export interface WorkflowHandle<Input = unknown, Result = unknown> extends SharedWorkflowHandle<
  Input,
  Result,
  TypeId
> {}

/**
 * A workflow implementation is a function from a typed `Input` payload to
 * an Effect that produces the workflow's `Result`. The Effect requires
 * `WorkflowRunServices` (event + step + env) to execute.
 */
export type WorkflowImpl<Input = unknown, Result = unknown, E = never> = (
  input: Input,
) => Effect.Effect<Result, E, WorkflowServices>;

/**
 * Limits applied to the workflow on create or update.
 */
export interface WorkflowLimits {
  /**
   * Maximum number of steps a single workflow instance may execute.
   */
  steps?: number;
}

/**
 * How many instances of one Workflow run at the same time.
 */
export interface WorkflowConcurrency {
  /**
   * Maximum number of this Workflow's instances that run at once. Cloudflare
   * queues the instances above it and starts each as a running one finishes.
   * Instances waiting in a sleep, a retry delay or `waitForEvent` don't count.
   * At least 1, and no more than the account's concurrency limit.
   */
  limit: number;
}

/**
 * Jurisdiction where a Workflow's instances run and store data:
 * `"eu"` (the European Union), `"us"` (the United States), or `"fedramp"`
 * (FedRAMP-Moderate data centers).
 */
export type WorkflowJurisdiction = workflows.WorkflowJurisdiction;

/**
 * Props for the reference (async) form of {@link Workflow}. Used when binding
 * a Workflow class to a plain async Worker (one without an Effect runtime) via
 * the Worker's `env`. Mirrors `DurableObjectProps`.
 */
export type WorkflowRefProps = HostedWorkflowRefProps | RemoteWorkflowRefProps;

/**
 * A Workflow hosted by the Worker that declares the binding.
 */
export interface HostedWorkflowRefProps {
  /**
   * Account-global Workflow name. Adopting an existing Workflow requires
   * `--adopt`; unused names do not. If omitted, Alchemy preserves the deployed
   * name, or generates one unique to this Workflow when it creates it.
   * Changing this name replaces the Workflow. Fixed names must be unique to
   * each independently managed stack and stage.
   */
  workflowName?: string;
  /**
   * Name of the exported `WorkflowEntrypoint` class.
   *
   * @default name
   */
  className?: string;
  scriptName?: undefined;
  /**
   * Limits applied to the workflow.
   */
  limits?: WorkflowLimits;
  /**
   * Cap on how many of the Workflow's instances run at once. Without it, one
   * Workflow can use the account's whole concurrency limit. Removing it lifts
   * the cap. Local development ignores it.
   *
   * @default no cap: the account's concurrency limit
   */
  concurrency?: WorkflowConcurrency;
  /**
   * Cron expressions that create a new Workflow instance on each match.
   * Wrangler-compatible: `schedules: ["0 * * * *"]`.
   *
   * Native Workflow schedules replace a Worker Cron Trigger whose
   * `scheduled` handler called `workflow.create()`. Pass an empty
   * array to remove all schedules.
   *
   * Account-wide limit: 100 cron expressions.
   */
  schedules?: string[];
  /**
   * Restrict where the Workflow's instances run and store data, e.g. for
   * GDPR or FedRAMP. Workers anywhere can still create and manage instances.
   *
   * Cloudflare sets the jurisdiction when it creates the Workflow and can't
   * change it, so changing or removing it replaces the Workflow and deletes
   * its instances. Local development ignores it.
   */
  jurisdiction?: WorkflowJurisdiction;
}

/**
 * A Workflow hosted by another Worker script.
 */
export interface RemoteWorkflowRefProps {
  /**
   * The Workflow's account-global name, as its host deployed it: the host's
   * `env.<NAME>.workflowName`, for one this stack deploys.
   */
  workflowName: Input<string>;
  /**
   * Name of the exported `WorkflowEntrypoint` class.
   *
   * @default name
   */
  className?: string;
  /**
   * Worker script that hosts the Workflow class.
   */
  scriptName: Input<string>;
}

/**
 * Props for the Effect-native form of {@link Workflow}
 * (`Workflow(name, props, impl)`). Used when the workflow's implementation is
 * defined inline by the hosting Worker.
 */
export interface WorkflowProps {
  /**
   * Account-global Workflow name. Adopting an existing Workflow requires
   * `--adopt`; unused names do not. If omitted, Alchemy preserves the deployed
   * name, or generates one unique to this Workflow when it creates it.
   * Changing this name replaces the Workflow. Fixed names must be unique to
   * each independently managed stack and stage.
   */
  workflowName?: string;
  /**
   * Limits applied to the workflow.
   */
  limits?: WorkflowLimits;
  /**
   * Cap on how many of the Workflow's instances run at once. Without it, one
   * Workflow can use the account's whole concurrency limit. Removing it lifts
   * the cap. Local development ignores it.
   *
   * @default no cap: the account's concurrency limit
   */
  concurrency?: WorkflowConcurrency;
  /**
   * Cron expressions that create a new Workflow instance on each match.
   * Wrangler-compatible: `schedules: ["0 * * * *"]`.
   *
   * Native Workflow schedules replace a Worker Cron Trigger whose
   * `scheduled` handler called `workflow.create()`. Pass an empty
   * array to remove all schedules.
   *
   * Account-wide limit: 100 cron expressions.
   */
  schedules?: string[];
  /**
   * Restrict where the Workflow's instances run and store data, e.g. for
   * GDPR or FedRAMP. Workers anywhere can still create and manage instances.
   *
   * Cloudflare sets the jurisdiction when it creates the Workflow and can't
   * change it, so changing or removing it replaces the Workflow and deletes
   * its instances. Local development ignores it.
   */
  jurisdiction?: WorkflowJurisdiction;
}

/**
 * A lightweight reference to a Workflow, produced by the props-only form of
 * {@link Workflow} (`Workflow(name, { className })`). Carries just enough
 * metadata to emit the `workflow` binding for an async Worker and to drive
 * the `putWorkflow` lifecycle. Mirrors `DurableObjectLike`.
 */
export interface WorkflowLike<Params = unknown> {
  kind: TypeId;
  name: string;
  /** Account-global Workflow name, when explicitly configured. */
  workflowName?: Input<string>;
  /** @internal phantom */
  className?: string;
  /** @internal phantom */
  scriptName?: Input<string>;
  /** @internal phantom */
  limits?: WorkflowLimits;
  /** @internal phantom */
  concurrency?: WorkflowConcurrency;
  /** @internal phantom */
  schedules?: string[];
  /** @internal phantom */
  jurisdiction?: WorkflowJurisdiction;
  /** @internal phantom */
  Params?: Params;
}

/**
 * A Workflow bound on an external/async Worker's `env`, exposed on
 * `worker.env.<name>` at declaration time, not on persisted Worker references
 * or Effect-native Workers. Carries the binding's identity as `Output`s
 * of the current deploy pass, so a sibling resource in the same stack — a
 * Queue subscription to the Workflow's lifecycle events, for instance — can
 * consume the Workflow's physical name on its very first deployment without
 * reading persisted state or re-deriving the name.
 *
 * For a locally-hosted Workflow, `workflowName` and `scriptName` resolve from
 * the {@link WorkflowResource} the binding registers, so a consumer deploys
 * after `putWorkflow` has run. A cross-script reference (`scriptName` set)
 * registers no resource; its outputs are the name and script it was given.
 */
export interface WorkflowBinding<Params = unknown> {
  kind: TypeId;
  /** Logical name of the Workflow, as passed to `Workflow(name, …)`. */
  name: string;
  /** Name of the exported `WorkflowEntrypoint` class. */
  className: string;
  /** Account-global physical Workflow name, resolved in the current deploy. */
  workflowName: Output.Output<string>;
  /** Script name of the Worker hosting the Workflow class. */
  scriptName: Output.Output<string>;
  /** @internal phantom */
  Params?: Params;
}

/**
 * Type guard for the reference (async) form of a Workflow.
 */
export const isWorkflowLike = (value: unknown): value is WorkflowLike =>
  typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === TypeId;

/**
 * Type guard for workflow binding metadata in the Worker binding contract.
 */
export const isWorkflowBinding = (binding: {
  type: string;
}): binding is {
  type: "workflow";
  name: string;
  workflowName: string;
  className: string;
  scriptName?: string;
} => binding.type === "workflow";

export interface WorkflowClass extends Effect.Effect<WorkflowHandle, never, WorkflowHandle> {
  /** Reference a deployed Workflow by logical ID, optionally in another stack or stage. */
  ref: typeof WorkflowResource.ref;
  /**
   * Find a Workflow this stack doesn't manage by its account-global
   * `workflowName`. Its class and host script are read from Cloudflare, so
   * binding it in a Worker's `env` needs nothing else. `Params` types the
   * instance payload, as on the props-only form.
   */
  lookup<Params = unknown>(props: WorkflowResourceLookup): WorkflowLookup<Params>;
  <_Self>(): {
    <Input = unknown, Result = unknown, InitReq = never, E = never>(
      name: string,
      impl: Effect.Effect<WorkflowImpl<Input, Result, E>, ConfigError, InitReq>,
    ): Effect.Effect<
      WorkflowHandle<Input, Result>,
      never,
      Worker | Exclude<InitReq, WorkflowServices>
    > & {
      new (_: never): WorkflowImpl<Input, Result, E>;
    };
    <Input = unknown, Result = unknown, InitReq = never, E = never>(
      name: string,
      props: WorkflowProps,
      impl: Effect.Effect<WorkflowImpl<Input, Result, E>, ConfigError, InitReq>,
    ): Effect.Effect<
      WorkflowHandle<Input, Result>,
      never,
      Worker | Exclude<InitReq, WorkflowServices>
    > & {
      new (_: never): WorkflowImpl<Input, Result, E>;
    };
  };
  <Params = unknown>(name: string, props?: WorkflowRefProps): WorkflowLike<Params>;
  <Input = unknown, Result = unknown, InitReq = never, E = never>(
    name: string,
    impl: Effect.Effect<WorkflowImpl<Input, Result, E>, ConfigError, InitReq>,
  ): Effect.Effect<
    WorkflowHandle<Input, Result>,
    never,
    Worker | Exclude<InitReq, WorkflowServices>
  >;
  <Input = unknown, Result = unknown, InitReq = never, E = never>(
    name: string,
    props: WorkflowProps,
    impl: Effect.Effect<WorkflowImpl<Input, Result, E>, ConfigError, InitReq>,
  ): Effect.Effect<
    WorkflowHandle<Input, Result>,
    never,
    Worker | Exclude<InitReq, WorkflowServices>
  >;
}

export class WorkflowScope extends Context.Service<WorkflowScope, WorkflowHandle>()(
  "Cloudflare.Workflow",
) {}

/**
 * A Cloudflare Workflow that orchestrates durable, multi-step tasks with
 * automatic retries and at-least-once delivery.
 *
 * A Workflow follows the same two-phase pattern as Workers and Durable
 * Objects. The outer `Effect.gen` resolves shared dependencies. The inner
 * `Effect.fn` is the workflow body — a function from a typed `input`
 * payload to an Effect that runs steps using `task`, `sleep`, and
 * `sleepUntil`. `task` takes the step name and Effect, plus an optional
 * config object for retries, timeout, and a rollback handler.
 *
 * ```typescript
 * Effect.gen(function* () {
 *   // Phase 1: resolve dependencies
 *   const notifier = yield* NotificationService;
 *
 *   return Effect.fn(function* (input: { orderId: string }) {
 *     // Phase 2: workflow body (durable steps)
 *     const result = yield* Cloudflare.Workflows.task("process", doWork(input.orderId));
 *     yield* Cloudflare.Workflows.sleep("cooldown", "10 seconds");
 *     return result;
 *   });
 * })
 * ```
 *
 *
 * ### Defining a Workflow
 * **Example:** Minimal workflow
 * ```typescript
 * export default class MyWorkflow extends Cloudflare.Workflow<MyWorkflow>()(
 *   "MyWorkflow",
 *   Effect.gen(function* () {
 *     return Effect.fn(function* (input: { name: string }) {
 *       return { received: input.name };
 *     });
 *   }),
 * ) {}
 * ```
 *
 * **Example:** Preserving an existing Workflow name
 *
 * An existing Workflow has no ownership marker, so the first deployment must
 * opt in with `--adopt`. Keep fixed names unique per independently managed
 * stack and stage; unlike the default, they are not stage-scoped by Alchemy.
 *
 * ```typescript
 * export default class MyWorkflow extends Cloudflare.Workflow<MyWorkflow>()(
 *   "MyWorkflow",
 *   { workflowName: "my-existing-workflow" },
 *   Effect.gen(function* () {
 *     return Effect.fn(function* (input: { name: string }) {
 *       return { received: input.name };
 *     });
 *   }),
 * ) {}
 * ```
 *
 * **Example:** Setting a step limit
 * ```typescript
 * export default class MyWorkflow extends Cloudflare.Workflow<MyWorkflow>()(
 *   "MyWorkflow",
 *   { limits: { steps: 25000 } },
 *   Effect.gen(function* () {
 *     return Effect.fn(function* (input: { name: string }) {
 *       return { received: input.name };
 *     });
 *   }),
 * ) {}
 * ```
 *
 * **Example:** Capping concurrent instances
 * ```typescript
 * // At most 2 instances run at once; Cloudflare queues the rest.
 * export default class ProvisionTenant extends Cloudflare.Workflow<ProvisionTenant>()(
 *   "ProvisionTenant",
 *   { concurrency: { limit: 2 } },
 *   Effect.gen(function* () {
 *     return Effect.fn(function* (input: { tenantId: string }) {
 *       return { provisioned: input.tenantId };
 *     });
 *   }),
 * ) {}
 * ```
 *
 * ### Scheduling instances
 * Each matching cron expression creates a new instance automatically —
 * no Worker Cron Trigger or `scheduled` handler required.
 * **Example:** Native cron schedules
 * ```typescript
 * export default class HourlyWorkflow extends Cloudflare.Workflow<HourlyWorkflow>()(
 *   "HourlyWorkflow",
 *   { schedules: ["0 * * * *"] },
 *   Effect.gen(function* () {
 *     return Effect.fn(function* () {
 *       const event = yield* Cloudflare.Workflows.WorkflowEvent;
 *       if (event.schedule) {
 *         return { cron: event.schedule.cron };
 *       }
 *       return {};
 *     });
 *   }),
 * ) {}
 * ```
 *
 * ### Restricting data location
 * `jurisdiction` keeps every instance's execution and stored state inside
 * the EU, the US, or FedRAMP-Moderate data centers. Cloudflare fixes it at
 * creation, so changing it replaces the Workflow and deletes its instances.
 * **Example:** EU-only Workflow
 * ```typescript
 * export default class GdprWorkflow extends Cloudflare.Workflow<GdprWorkflow>()(
 *   "GdprWorkflow",
 *   { jurisdiction: "eu" },
 *   Effect.gen(function* () {
 *     return Effect.fn(function* (input: { userId: string }) {
 *       return { processed: input.userId };
 *     });
 *   }),
 * ) {}
 * ```
 *
 * **Example:** EU-only Workflow on an async Worker
 * ```typescript
 * export const Worker = Cloudflare.Worker("Worker", {
 *   main: "./src/worker.ts",
 *   env: {
 *     GDPR_WORKFLOW: Cloudflare.Workflow("GdprWorkflow", {
 *       className: "GdprWorkflow",
 *       jurisdiction: "eu",
 *     }),
 *   },
 * });
 * ```
 *
 * ### Step Primitives
 * **Example:** Running a named task
 * ```typescript
 * const result = yield* Cloudflare.Workflows.task(
 *   "process-order",
 *   Effect.succeed({ orderId: "abc", total: 42 }),
 * );
 * ```
 *
 * **Example:** Configuring retries and reading step context
 * ```typescript
 * const result = yield* Cloudflare.Workflows.task(
 *   "call-api",
 *   Effect.gen(function* () {
 *     const context = yield* Cloudflare.Workflows.WorkflowStepContext;
 *     return { attempt: context.attempt };
 *   }),
 *   { retries: { limit: 3, delay: "5 seconds", backoff: "linear" } },
 * );
 * ```
 *
 * **Example:** Registering rollback
 * ```typescript
 * yield* Cloudflare.Workflows.task("reserve-inventory", reserveInventory, {
 *   rollback: ({ output }) =>
 *     output ? releaseInventory(output.reservationId) : Effect.void,
 *   rollbackConfig: { retries: { limit: 3, delay: "10 seconds" } },
 * });
 * ```
 *
 * **Example:** Sleeping between steps
 * ```typescript
 * yield* Cloudflare.Workflows.sleep("cooldown", "30 seconds");
 * ```
 *
 * **Example:** Waiting for an external event
 * ```typescript
 * const event = yield* Cloudflare.Workflows.waitForEvent<{ approved: boolean }>(
 *   "approval",
 *   { type: "approval", timeout: "1 day" },
 * );
 * // Same shape as the native step.waitForEvent result:
 * event.payload.approved;
 * ```
 *
 * **Example:** Accessing env bindings inside a task
 * Bind a resource (e.g. `Namespace`, `Bucket`) in the workflow's
 * outer init phase to get a typed Effect-native client, then use it
 * directly inside `task`. `task` threads the binding's service
 * requirement (`WorkerEnvironment`) through automatically so the inner
 * Effect needs no extra plumbing.
 *
 * ```typescript
 * Effect.gen(function* () {
 *   const kv = yield* Cloudflare.KV.ReadWriteNamespace(KV);
 *
 *   return Effect.fn(function* (input: { roomId: string; message: string }) {
 *     const { roomId, message } = input;
 *
 *     const stored = yield* Cloudflare.Workflows.task(
 *       "kv-roundtrip",
 *       Effect.gen(function* () {
 *         const key = `workflow:${roomId}`;
 *         yield* kv.put(key, message);
 *         return yield* kv.get(key);
 *       }).pipe(Effect.orDie),
 *     );
 *
 *     return stored;
 *   });
 * });
 * ```
 *
 * ### Starting and Monitoring Instances
 * `create` mirrors Cloudflare's native Workflow API: pass workflow input in
 * `params`, pass `id` only when you need a deterministic instance ID, and omit
 * `id` to let Cloudflare generate one.
 *
 * **Example:** Creating an instance from a Worker
 * ```typescript
 * const workflow = yield* MyWorkflow;
 * const instance = yield* workflow.create({ params: { orderId: "abc" } });
 * ```
 *
 * **Example:** Creating an instance with id and retention
 * ```typescript
 * const instance = yield* workflow.create({
 *   id: "order-abc",
 *   params: { orderId: "abc" },
 *   retention: { successRetention: "1 day", errorRetention: "7 days" },
 * });
 * ```
 *
 * **Example:** Creating a batch
 * ```typescript
 * const instances = yield* workflow.createBatch([
 *   { id: "order-a", params: { orderId: "a" } },
 *   { id: "order-b", params: { orderId: "b" } },
 * ]);
 * ```
 *
 * **Example:** Checking instance status
 * ```typescript
 * const workflow = yield* MyWorkflow;
 * const handle = yield* workflow.get(instanceId);
 * const status = yield* handle.status();
 * ```
 *
 * **Example:** Sending events and restarting instances
 * ```typescript
 * const instance = yield* workflow.get(instanceId);
 * yield* instance.sendEvent({ type: "approval", payload: { approved: true } });
 * yield* instance.restart({ from: { name: "approval", type: "waitForEvent" } });
 * ```
 *
 * ### Triggering from a Worker
 * Wire the workflow into HTTP routes so callers can fire instances
 * and poll for completion.
 *
 * **Example:** Workflow start + status routes
 * ```typescript
 * // src/worker.ts
 * const notifier = yield* MyWorkflow;
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     const request = yield* HttpServerRequest;
 *
 *     if (request.url.startsWith("/workflow/start/")) {
 *       const id = request.url.split("/").pop()!;
 *       const instance = yield* notifier.create({ params: { orderId: id } });
 *       return HttpServerResponse.json({ instanceId: instance.id });
 *     }
 *
 *     if (request.url.startsWith("/workflow/status/")) {
 *       const id = request.url.split("/").pop()!;
 *       const instance = yield* notifier.get(id);
 *       return HttpServerResponse.json(yield* instance.status());
 *     }
 *
 *     return HttpServerResponse.text("Not Found", { status: 404 });
 *   }),
 * };
 * ```
 *
 * ### Binding in an Async Worker
 * When using an Async Worker (plain `async fetch` handler, no Effect
 * runtime), declare Workflows in the `env` prop of the Worker resource.
 * Pass a `Workflow` reference with a `className` matching the exported
 * `WorkflowEntrypoint` subclass in your worker source file. If `className`
 * is omitted, it defaults to the binding name. Use `Cloudflare.InferEnv`
 * to get a fully typed `env` object that includes the workflow binding.
 *
 * **Example:** Declaring a Workflow binding in the stack
 * ```typescript
 * // alchemy.run.ts
 * export type WorkerEnv = Cloudflare.InferEnv<typeof Worker>;
 *
 * export const Worker = Cloudflare.Worker("Worker", {
 *   main: "./src/worker.ts",
 *   env: {
 *     MY_WORKFLOW: Cloudflare.Workflow<{ value: string }>("MyWorkflow", {
 *       className: "MyWorkflow",
 *       workflowName: "my-existing-workflow",
 *     }),
 *   },
 * });
 * ```
 *
 * **Example:** Native cron schedules on an async Workflow binding
 * ```typescript
 * export const Worker = Cloudflare.Worker("Worker", {
 *   main: "./src/worker.ts",
 *   env: {
 *     HOURLY: Cloudflare.Workflow("HourlyWorkflow", {
 *       className: "HourlyWorkflow",
 *       schedules: ["0 * * * *"],
 *     }),
 *   },
 * });
 * ```
 *
 * **Example:** Using the Workflow from a plain async handler
 * ```typescript
 * // src/worker.ts
 * import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
 * import type { WorkerEnv } from "../alchemy.run.ts";
 *
 * export class MyWorkflow extends WorkflowEntrypoint<WorkerEnv, { value: string }> {
 *   async run(event: Readonly<WorkflowEvent<{ value: string }>>, step: WorkflowStep) {
 *     return await step.do("greet", async () => `Hello, ${event.payload.value}!`);
 *   }
 * }
 *
 * export default {
 *   async fetch(request: Request, env: WorkerEnv) {
 *     const instance = await env.MY_WORKFLOW.create({ params: { value: "world" } });
 *     return Response.json({ instanceId: instance.id });
 *   },
 * };
 * ```
 *
 * ### Consuming the Workflow's Physical Name
 * An external/async Worker declaration exposes each Workflow binding on `worker.env` with
 * the Workflow's account-global `workflowName` as an `Output` of the
 * current deploy. Pass the binding directly as a Queue subscription's
 * `source`; it deploys after the Workflow is registered, including on the
 * first deployment. Explicit source descriptors remain supported for
 * Workflows referenced by physical name.
 *
 * **Example:** Subscribing a Queue to the Workflow's events
 * ```typescript
 * const worker = yield* Cloudflare.Worker("Worker", {
 *   main: "./src/worker.ts",
 *   env: {
 *     FILE_URL_INGESTION: Cloudflare.Workflow("FileUrlIngestion", {
 *       className: "FileUrlIngestionWorkflow",
 *     }),
 *   },
 * });
 *
 * yield* Cloudflare.Queues.Subscription("WorkflowEvents", {
 *   source: worker.env.FILE_URL_INGESTION,
 *   events: ["instance.completed", "instance.errored"],
 *   queueId: queue.queueId,
 * });
 * ```
 *
 * ### Referencing a Deployed Workflow
 * `Workflow.ref` reads the same persisted resource as `WorkflowResource.ref`.
 * Use its logical ID (including any namespace), not its physical name or
 * Worker env key. Omitting `stack` and `stage` uses the current stack/stage.
 * Deploy the host first; a reference does not register or own the Workflow
 * and returns resource attributes, not a runtime `WorkflowHandle`.
 *
 * **Example:** Subscribe to a Workflow in another stack
 * ```typescript
 * yield* Cloudflare.Queues.Subscription("WorkflowEvents", {
 *   source: yield* Cloudflare.Workflow.ref("Ingestion", {
 *     stack: "workflow-host",
 *     stage: "production",
 *   }),
 *   events: ["instance.completed", "instance.errored"],
 *   queueId: queue.queueId,
 * });
 * ```
 *
 * ### Cross-Script Binding in an Async Worker
 * Async Workers can also bind to a Workflow hosted by another Worker
 * script. The host Worker declares and exports the `WorkflowEntrypoint`
 * class. The consumer Worker declares a `Workflow` with `scriptName` set
 * to the host Worker's script name and `workflowName` to the Workflow's
 * name, which the host's `env` carries. Cross-script references are bindings
 * only — Alchemy does not drive `putWorkflow` for the foreign class, so
 * deploy the host first.
 *
 * **Example:** Consumer Worker binds to the host script
 * ```typescript
 * const consumer = yield* Cloudflare.Worker("Consumer", {
 *   main: "./src/consumer.ts",
 *   env: {
 *     MY_WORKFLOW: Cloudflare.Workflow("MyWorkflow", {
 *       className: "MyWorkflow",
 *       scriptName: host.workerName,
 *       workflowName: host.env.MY_WORKFLOW.workflowName,
 *     }),
 *   },
 * });
 * ```
 *
 * ### Looking up an existing Workflow
 * `Workflow.lookup` binds a Workflow this stack doesn't manage (hosted by
 * another stack's Worker, or created outside Alchemy), found by its
 * account-global `workflowName`. Its class and host script are read from
 * Cloudflare, and `Params` types the instance payload as on the form above.
 * It is read during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Consumer Worker binds a looked-up Workflow
 * ```typescript
 * const consumer = yield* Cloudflare.Worker("Consumer", {
 *   main: "./src/consumer.ts",
 *   env: {
 *     MY_WORKFLOW: Cloudflare.Workflow.lookup<{ value: string }>({
 *       workflowName: "my-existing-workflow",
 *     }),
 *   },
 * });
 * type Env = Cloudflare.InferEnv<typeof consumer>; // MY_WORKFLOW: Workflow<{ value: string }>
 * ```
 *
 * ### Testing Workflows
 * Workflows run asynchronously, so tests start an instance and poll until it
 * reaches a terminal status. Keep polling bounded with `Effect.repeat`.
 *
 * **Example:** Polling for workflow completion
 * ```typescript
 * test(
 *   "workflow completes",
 *   Effect.gen(function* () {
 *     const { url } = yield* stack;
 *
 *     const start = yield* HttpClient.post(`${url}/workflow/start/x`);
 *     const { instanceId } = (yield* start.json) as { instanceId: string };
 *
 *     const status = yield* HttpClient.get(
 *       `${url}/workflow/status/${instanceId}`,
 *     ).pipe(
 *       Effect.flatMap((res) => res.json),
 *       Effect.map((json) => json as { status: string }),
 *       Effect.repeat({
 *         schedule: Schedule.spaced("2 seconds"),
 *         until: (status) =>
 *           status.status === "complete" || status.status === "errored",
 *         times: 30,
 *       }),
 *     );
 *
 *     expect(status.status).toBe("complete");
 *   }),
 *   { timeout: 120_000 },
 * );
 * ```
 *
 * ### Observing and Deleting Instances
 * **Example:** Read an event and remove stored state
 * ```typescript
 * const instance = yield* workflow.get("report-123");
 * const events = yield* instance.subscribe({ filter: ["workflow_queued"] }).pipe(
 *   Stream.take(1),
 *   Stream.runCollect,
 * );
 * yield* instance.delete();
 * const result = yield* workflow.deleteBatch(["report-456", "report-789"]);
 * // result.deleted contains successful IDs; result.errors contains per-instance failures.
 * ```
 *
 * @resource
 * @product Workflows
 * @category Workers & Compute
 */
export const Workflow: WorkflowClass = taggedFunction(WorkflowScope, ((
  ...args:
    | []
    | [name: string, impl: Effect.Effect<WorkflowImpl<any, any, unknown>>]
    | [name: string, props: WorkflowProps, impl: Effect.Effect<WorkflowImpl<any, any, unknown>>]
    | [name: string, props?: WorkflowRefProps]
) => {
  if (args.length === 0) {
    return Workflow;
  }
  const [name, second, third] = args;
  const impl = Effect.isEffect(second) ? second : Effect.isEffect(third) ? third : undefined;
  if (impl === undefined) {
    // Props-only (async) reference form: returns a plain `WorkflowLike` that an
    // async Worker binds via `env`. `WorkerAsyncBindings` emits the `workflow`
    // binding and drives `putWorkflow` for locally-hosted workflows.
    const refProps = second as WorkflowRefProps | undefined;
    return {
      kind: TypeId,
      name,
      workflowName: refProps?.workflowName,
      className: refProps?.className ?? name,
      scriptName: refProps?.scriptName,
      ...(refProps?.scriptName === undefined
        ? {
            limits: refProps?.limits,
            concurrency: refProps?.concurrency,
            schedules: refProps?.schedules,
            jurisdiction: refProps?.jurisdiction,
          }
        : {}),
    } satisfies WorkflowLike;
  }
  const props = Effect.isEffect(second) ? undefined : (second as WorkflowProps);
  return effectClass(
    Effect.gen(function* () {
      const worker = yield* Worker;

      const workflow = yield* WorkflowResource(name, {
        workflowName: props?.workflowName,
        className: name,
        scriptName: props?.workflowName === undefined ? worker.workerName : undefined,
        limits: props?.limits,
        concurrency: props?.concurrency,
        schedules: props?.schedules,
        jurisdiction: props?.jurisdiction,
      });
      // Keep named identities resolvable for the engine's cold-adoption probe.
      if (props?.workflowName !== undefined) {
        yield* workflow.bind`${worker}`({ scriptName: worker.workerName });
      }

      // Add the workflow binding to the Worker metadata
      yield* worker.bind`${name}`({
        bindings: [
          {
            type: "workflow",
            name,
            workflowName: props?.workflowName ?? workflow.workflowName,
            className: name,
          },
        ],
      });

      const services = yield* Effect.context<Effect.Services<typeof impl>>();

      const binding = yield* Effect.all([WorkerEnvironment, ALCHEMY_PHASE]).pipe(
        Effect.flatMap(([env, phase]) => {
          if (env === undefined || phase === "plan") {
            return Effect.succeed(undefined as any);
          }
          const wf = env[name];
          if (!wf) {
            return Effect.die(new Error(`Workflow '${name}' not found in env`));
          }
          return Effect.succeed(wf);
        }),
      );

      const self: WorkflowHandle<any, any> = {
        Type: TypeId,
        name,
        workflowName: props?.workflowName ?? workflow.workflowName,
        create: (options?: WorkflowInstanceCreateOptions<any>) =>
          Effect.tryPromise(() => binding.create(options)).pipe(
            Effect.map(wrapInstance),
            Effect.orDie,
          ),
        createBatch: (batch: WorkflowInstanceCreateOptions<any>[]) =>
          Effect.tryPromise(() => binding.createBatch(batch) as Promise<any[]>).pipe(
            Effect.map((instances: any[]) => instances.map(wrapInstance)),
            Effect.orDie,
          ),
        deleteBatch: (instanceIds) =>
          Effect.tryPromise(
            () => binding.deleteBatch(instanceIds) as Promise<WorkflowBatchDeleteResult>,
          ).pipe(Effect.orDie),
        get: (instanceId: string) =>
          Effect.tryPromise(() => binding.get(instanceId)).pipe(
            Effect.map(wrapInstance),
            Effect.orDie,
          ),
      };

      const fn = yield* impl.pipe(Effect.provideService(WorkflowScope, self as any));

      yield* worker.export(name, {
        kind: "workflow",
        make: (env: unknown) =>
          Effect.succeed(((input: unknown) =>
            fn(input).pipe(
              Effect.provideService(WorkerEnvironment, env as Record<string, any>),
            )) as WorkflowImpl<any, any, unknown>).pipe(Effect.provideContext(services)),
      } satisfies WorkflowExport);

      return self;
    }),
  );
}) as any);

Workflow.ref = (id, options) => WorkflowResource.ref(id, options);
Workflow.lookup = (props) => WorkflowResource.lookup(props);

// ---------------------------------------------------------------------------
// WorkflowResource -- manages the Cloudflare Workflows API lifecycle
// ---------------------------------------------------------------------------

export interface WorkflowResourceProps {
  /**
   * Account-global Workflow name. If omitted, Alchemy generates one unique to
   * each Workflow it creates (see `workflowPhysicalName`).
   *
   * @internal
   */
  workflowName?: string;
  className: string;
  /** Hosting Worker script, supplied here or through a host binding. */
  scriptName?: string;
  limits?: WorkflowLimits;
  /**
   * Cap on how many instances run at once. Omitting it removes the cap.
   */
  concurrency?: WorkflowConcurrency;
  /**
   * Cron expressions that create a new Workflow instance on each match.
   * Pass an empty array to remove all schedules.
   */
  schedules?: string[];
  /**
   * Jurisdiction where instances run and store data. Fixed at creation;
   * changing it replaces the Workflow.
   */
  jurisdiction?: WorkflowJurisdiction;
}

export interface WorkflowResourceAttrs {
  workflowId: string;
  workflowName: string;
  className: string;
  scriptName: string;
  accountId: string;
  /**
   * Cron expressions currently attached to this Workflow.
   */
  schedules: string[];
  /**
   * Jurisdiction where instances run and store data, or `undefined` when
   * unrestricted.
   */
  jurisdiction: WorkflowJurisdiction | undefined;
}

const WorkflowResourceTypeId = "Cloudflare.Workflow";

export interface WorkflowResource extends Resource<
  typeof WorkflowResourceTypeId,
  WorkflowResourceProps,
  WorkflowResourceAttrs,
  { scriptName: string },
  Providers,
  WorkflowResourceLookup
> {}

export const WorkflowResource = Resource<WorkflowResource>(WorkflowResourceTypeId);

/**
 * Props for {@link Workflow.lookup}: find a Workflow this stack doesn't
 * manage, by its account-global name.
 */
export interface WorkflowResourceLookup {
  /**
   * The account-global name of the existing Workflow.
   */
  workflowName: string;
}

/**
 * A Workflow found by {@link Workflow.lookup}. Bound in a Worker's `env`,
 * `InferEnv` types it as the runtime `Workflow<Params>`.
 */
export type WorkflowLookup<Params = unknown> = WorkflowResource & {
  /** @internal phantom */
  readonly WorkflowParams?: Params;
};

/**
 * A Workflow resource or {@link Workflow.lookup} result, classified by its
 * resource type.
 */
export const isWorkflowResource = (value: unknown): value is WorkflowResource =>
  isResourceOfType(value, WorkflowResourceTypeId);

const getWorkflowOrUndefined = (accountId: string, workflowName: string) =>
  workflows
    .getWorkflow({ accountId, workflowName })
    .pipe(Effect.catchTag("WorkflowNotFound", () => Effect.undefined));

export const ProviderLive = () =>
  Provider.succeed(WorkflowResource, {
    // `workflowId` is stable across live updates: `putWorkflow` is a
    // PUT-as-upsert keyed by the account-global `workflowName`, so re-putting
    // the same name (className/scriptName changes) preserves the workflow's
    // id. The dev→deploy id change that used to force `workflowId` out of
    // this list is now an engine-orchestrated mode-switch REPLACEMENT (the
    // persisted `providerMode` stamp differs), so the live provider never
    // sees a `dev:` id.
    stables: ["workflowId", "accountId", "workflowName"],
    lookup: Effect.fn(function* ({ workflowName }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const wf = yield* getWorkflowOrUndefined(accountId, workflowName);
      if (!wf) return undefined;
      return {
        workflowId: wf.id,
        workflowName: wf.name,
        className: wf.className ?? "",
        scriptName: wf.scriptName ?? "",
        accountId,
        schedules: fromObservedSchedules(wf.schedules),
        jurisdiction: wf.jurisdiction ?? undefined,
      };
    }),
    // Workflows are account-scoped. Enumerate every workflow in the account
    // via the paginated list API and hydrate each into the same Attributes
    // shape `reconcile` returns (id/name/className/scriptName are all on the
    // list item, so no per-item get is needed).
    list: () =>
      Effect.gen(function* () {
        const { accountId } = yield* yield* CloudflareEnvironment;
        return yield* workflows.listWorkflows.pages({ accountId }).pipe(
          Stream.runCollect,
          Effect.map((chunk) =>
            Array.from(chunk).flatMap((page) =>
              (page.result ?? []).map((wf) => ({
                workflowId: wf.id,
                workflowName: wf.name,
                // `className`/`scriptName` can be null/absent in the list
                // payload on some accounts — fall back so listing succeeds.
                className: wf.className ?? "",
                scriptName: wf.scriptName ?? "",
                accountId,
                schedules: fromObservedSchedules(wf.schedules),
                jurisdiction: wf.jurisdiction ?? undefined,
              })),
            ),
          ),
        );
      }),
    diff: Effect.fn(function* ({ id, olds, news, output, oldBindings, newBindings }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      if (output?.accountId !== undefined && output.accountId !== accountId) {
        return { action: "replace" } as const;
      }

      // The host script may be unresolved even when the physical name is known.
      const explicitName =
        "workflowName" in news && isResolved(news.workflowName) ? news.workflowName : undefined;
      const oldName =
        output?.workflowName ??
        olds.workflowName ??
        (olds.scriptName === undefined
          ? undefined
          : yield* generateWorkflowName(olds.scriptName, olds.className));
      // Omitting the name preserves the deployed identity, including legacy names.
      if (explicitName !== undefined && explicitName !== oldName) {
        const existing = yield* getWorkflowOrUndefined(accountId, explicitName);
        if (existing !== undefined) {
          return yield* new OwnedBySomeoneElse({
            message: `Cannot replace Workflow '${oldName}' with occupied name '${explicitName}'. Choose an unused name.`,
            resourceType: WorkflowResourceTypeId,
            logicalId: id,
            physicalName: explicitName,
          });
        }
        return { action: "replace" } as const;
      }
      // Cloudflare fixes the jurisdiction at creation. A fixed name stays with
      // the replacement, so the old Workflow goes first; a generated one doesn't.
      if (
        "jurisdiction" in news &&
        isResolved(news.jurisdiction) &&
        news.jurisdiction !== (output?.jurisdiction ?? olds.jurisdiction)
      ) {
        return explicitName === undefined
          ? ({ action: "replace" } as const)
          : ({ action: "replace", deleteFirst: true } as const);
      }
      if (!isResolved(newBindings) || havePropsChanged(oldBindings, newBindings)) {
        return { action: "update" } as const;
      }
    }),
    read: Effect.fn(function* ({ id, instanceId, output, olds, previous }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const acct = output?.accountId ?? accountId;
      const known = output?.workflowName ?? olds?.workflowName;
      // Without one, the name this generation creates, then the default from before
      // names carried the instance (see `workflowPhysicalName`).
      const candidates =
        known !== undefined
          ? [known]
          : [
              yield* workflowPhysicalName(id, instanceId),
              ...(olds?.scriptName === undefined
                ? []
                : [yield* generateWorkflowName(olds.scriptName, olds.className)]),
            ];
      let workflow: Effect.Success<ReturnType<typeof getWorkflowOrUndefined>>;
      for (const name of candidates) {
        workflow = yield* getWorkflowOrUndefined(acct, name);
        if (workflow !== undefined) break;
      }
      if (workflow === undefined) return undefined;
      const attrs = {
        workflowId: workflow.id,
        workflowName: workflow.name,
        className: workflow.className,
        scriptName: workflow.scriptName,
        accountId: acct,
        schedules: fromObservedSchedules(workflow.schedules),
        jurisdiction: workflow.jurisdiction ?? undefined,
      };
      // Explicit names carry no ownership marker; cold reads require adoption,
      // except of the generation a replacement is replacing.
      return output === undefined &&
        olds?.workflowName !== undefined &&
        previous?.workflowId !== workflow.id
        ? Unowned(attrs)
        : attrs;
    }),
    reconcile: Effect.fn(function* ({ id, instanceId, news, output, bindings }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const scriptName = yield* resolveWorkflowScriptName(news, bindings);
      const acct = output?.accountId ?? accountId;
      const workflowName =
        news.workflowName ?? output?.workflowName ?? (yield* workflowPhysicalName(id, instanceId));

      if (
        news.workflowName !== undefined &&
        output?.workflowName !== undefined &&
        news.workflowName !== output.workflowName
      ) {
        return yield* new WorkflowInvalidProps({
          message: `Workflow physical name changed from '${output.workflowName}' to '${news.workflowName}' during an in-place update; a replacement is required.`,
        });
      }

      const existing = yield* getWorkflowOrUndefined(acct, workflowName);
      // Re-check occupied names at apply time; replacement is not adoption.
      if (news.workflowName !== undefined && output === undefined && existing !== undefined) {
        return yield* new OwnedBySomeoneElse({
          message:
            `Cannot create Workflow '${workflowName}': an existing ` +
            "Workflow has that account-global name. Choose an unused name, " +
            "or adopt it into a resource with no prior state by re-planning " +
            "with --adopt.",
          resourceType: WorkflowResourceTypeId,
          logicalId: id,
          physicalName: workflowName,
        });
      }
      // PUT keeps an existing Workflow's jurisdiction, so a mismatch can't converge.
      if (existing !== undefined && (existing.jurisdiction ?? undefined) !== news.jurisdiction) {
        return yield* new WorkflowInvalidProps({
          message:
            `Workflow '${workflowName}' has jurisdiction '${existing.jurisdiction ?? "none"}', ` +
            `but '${news.jurisdiction ?? "none"}' was requested. Cloudflare fixes a ` +
            "Workflow's jurisdiction at creation; use a new name or delete the Workflow first.",
        });
      }
      // PUT clears omitted schedules; preserve observed state unless explicitly set.
      const schedules = news.schedules ?? fromObservedSchedules(existing?.schedules);

      yield* Effect.logInfo(`Cloudflare Workflow reconcile: ${workflowName}`);
      // Cloudflare's `putWorkflow` is a true PUT-as-upsert: identical
      // payloads converge to the same state and a missing workflow is
      // created on the spot.
      const result = yield* workflows.updateWorkflow({
        accountId: acct,
        workflowName,
        className: news.className,
        scriptName,
        limits: news.limits,
        concurrency: news.concurrency,
        schedules: toPutSchedules(schedules),
        jurisdiction: news.jurisdiction,
      });
      return {
        workflowId: result.id,
        workflowName: result.name,
        className: result.className,
        scriptName: result.scriptName,
        accountId: acct,
        schedules,
        jurisdiction: result.jurisdiction ?? news.jurisdiction,
      };
    }),
    delete: Effect.fn(function* ({ output }) {
      yield* Effect.logInfo(`Cloudflare Workflow delete: ${output.workflowName}`);
      yield* workflows
        .deleteWorkflow({
          accountId: output.accountId,
          workflowName: output.workflowName,
        })
        .pipe(Effect.catchTag("WorkflowNotFound", () => Effect.void));
    }),
  });

/**
 * Local (dev) provider — the workflow is purely virtual: a `dev:` id keyed
 * into the local workerd workflow engine. The host worker's `workflow`
 * binding is lowered onto the local runtime's Workflow Engine DO by
 * `LocalWorkerProvider` (`Workflows.local(...)`), so no runtime layer is
 * needed here; instance state persists under the worker's local storage.
 */
export const ProviderLocal = () =>
  Provider.succeed(WorkflowResource, {
    stables: ["accountId"],
    diff: Effect.fn(function* ({ news, output, oldBindings, newBindings }) {
      const accountId = yield* localAccountId;
      if (!output?.workflowId) return { action: "update" } as const;
      if (output.accountId !== accountId) {
        return { action: "replace" } as const;
      }
      // The host script may be unresolved even when the physical name is known.
      const explicitName =
        "workflowName" in news && isResolved(news.workflowName) ? news.workflowName : undefined;
      if (explicitName !== undefined && explicitName !== output.workflowName) {
        return { action: "replace" } as const;
      }
      if (!isResolved(newBindings) || havePropsChanged(oldBindings, newBindings)) {
        return { action: "update" } as const;
      }
      // Fall through to the engine's default prop diff (className /
      // scriptName changes update in place).
    }),
    read: Effect.fn(function* ({ output }) {
      // Purely virtual — the persisted state row is the source of truth.
      return output ?? undefined;
    }),
    reconcile: Effect.fn(function* ({ id, instanceId, news, output, bindings }) {
      const accountId = yield* localAccountId;
      const scriptName = yield* resolveWorkflowScriptName(news, bindings);
      if (
        news.workflowName !== undefined &&
        output?.workflowName !== undefined &&
        news.workflowName !== output.workflowName
      ) {
        return yield* new WorkflowInvalidProps({
          message: `Workflow physical name changed from '${output.workflowName}' to '${news.workflowName}' during an in-place update; a replacement is required.`,
        });
      }
      return {
        workflowId: output?.workflowId ?? generateLocalId(),
        workflowName:
          news.workflowName ??
          output?.workflowName ??
          (yield* workflowPhysicalName(id, instanceId)),
        className: news.className,
        scriptName,
        accountId: output?.accountId ?? accountId,
        schedules: news.schedules ?? output?.schedules ?? [],
        jurisdiction: news.jurisdiction,
      };
    }),
    delete: Effect.fn(function* () {
      // The simulator's on-disk instance state lives under the local worker's
      // storage; dropping the state row is enough — orphaned data is
      // reclaimed with `.alchemy`.
    }),
  });

export const WorkflowProvider = () =>
  ProviderLayer.dual(WorkflowResource, {
    local: () => ProviderLocal(),
    live: () => ProviderLive(),
  });

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const resolveWorkflowScriptName = (
  props: WorkflowResourceProps,
  bindings: ReadonlyArray<{ data: { scriptName: string } }>,
) => {
  const scripts = [
    ...new Set(
      [props.scriptName, ...bindings.map((binding) => binding.data.scriptName)].filter(
        (name) => name !== undefined,
      ),
    ),
  ];
  return scripts.length === 1
    ? Effect.succeed(scripts[0]!)
    : Effect.fail(
        new WorkflowInvalidProps({
          message: "Workflow requires exactly one hosting Worker script",
        }),
      );
};

const toPutSchedules = (schedules: string[]): workflows.UpdateWorkflowRequestSchedules =>
  schedules.map((cron) => ({ cron }));

const fromObservedSchedules = (schedules?: ReadonlyArray<{ cron: string }> | null): string[] =>
  (schedules ?? []).map((s) => s.cron);
