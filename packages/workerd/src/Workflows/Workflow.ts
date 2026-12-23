import { ALCHEMY_PHASE } from "alchemy/Phase";
import type { PlatformServices } from "alchemy/Platform";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { effectClass, taggedFunction } from "alchemy/Util/effect";
import {
  wrapWorkflowInstance,
  type WorkflowBatchDeleteResult,
  type WorkflowEvent,
  type WorkflowHandle as SharedWorkflowHandle,
  type WorkflowInstanceCreateOptions,
  type WorkflowStep,
} from "alchemy/Workers/Workerd/Workflow";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { Scope } from "effect/Scope";
import { Worker, WorkerEnvironment, type WorkerServices } from "../Worker.ts";

export {
  sleep,
  sleepUntil,
  task,
  waitForEvent,
  WorkflowEvent,
  WorkflowStep,
  WorkflowStepContext,
  type WorkflowBackoff,
  type WorkflowBatchDeleteResult,
  type WorkflowInstance,
  type WorkflowInstanceCreateOptions,
  type WorkflowInstanceEvent,
  type WorkflowInstanceRestartOptions,
  type WorkflowInstanceRetention,
  type WorkflowInstanceStatus,
  type WorkflowRollbackContext,
  type WorkflowRollbackOptions,
  type WorkflowStepConfig,
  type WorkflowStepContextData,
  type WorkflowStepEvent,
  type WorkflowTaskConfig,
  type WorkflowTaskOptions,
  type WorkflowWaitForEventOptions,
} from "alchemy/Workers/Workerd/Workflow";

type TypeId = "Workerd.Workflow";
const TypeId = "Workerd.Workflow" as const;

/** What a workflow body runs with: its event, its steps, and the Worker's bindings. */
export type WorkflowRunServices = WorkflowEvent | WorkflowStep | WorkerServices | Scope;

/** `RuntimeContext` is the host Worker's, provided per run by `WorkflowBridge.run`. */
export type WorkflowServices = WorkflowRunServices | PlatformServices | RuntimeContext;

/**
 * A workflow body: a function from the instance's payload to an Effect that
 * runs its steps and produces its result.
 */
export type WorkflowImpl<Input = unknown, Result = unknown, E = never> = (
  input: Input,
) => Effect.Effect<Result, E, WorkflowServices>;

export interface WorkflowProps {
  /**
   * The Workflow's name on its Worker: what its instances are stored
   * under. A Workflow given another name starts with no instances.
   * @default the Workflow's id
   */
  workflowName?: string;
  /** Limits applied to each instance. */
  limits?: {
    /** The most steps one instance may run. */
    steps?: number;
  };
  /** How long a finished instance's state is kept. */
  retention?: {
    /** After the instance completes, such as `"1 day"`. */
    success?: string | number;
    /** After the instance fails. */
    error?: string | number;
  };
}

/** What `yield* MyWorkflow` returns: starts instances and reads them. */
export interface WorkflowHandle<Input = unknown, Result = unknown> extends SharedWorkflowHandle<
  Input,
  Result,
  TypeId
> {}

export class WorkflowScope extends Context.Service<WorkflowScope, WorkflowHandle>()(
  "Workerd.Workflow",
) {}

export interface WorkflowClass extends Effect.Effect<WorkflowHandle, never, WorkflowHandle> {
  <_Self>(): {
    <Input, Result, E = never, InitReq = never>(
      name: string,
      impl: Effect.Effect<WorkflowImpl<Input, Result, E>, never, InitReq>,
    ): Effect.Effect<
      WorkflowHandle<Input, Result>,
      never,
      Worker | Exclude<InitReq, WorkflowServices>
    > & {
      new (_: never): WorkflowHandle<Input, Result>;
    };
    <Input, Result, E = never, InitReq = never>(
      name: string,
      props: WorkflowProps,
      impl: Effect.Effect<WorkflowImpl<Input, Result, E>, never, InitReq>,
    ): Effect.Effect<
      WorkflowHandle<Input, Result>,
      never,
      Worker | Exclude<InitReq, WorkflowServices>
    > & {
      new (_: never): WorkflowHandle<Input, Result>;
    };
  };
  <Input, Result, E = never, InitReq = never>(
    name: string,
    impl: Effect.Effect<WorkflowImpl<Input, Result, E>, never, InitReq>,
  ): Effect.Effect<
    WorkflowHandle<Input, Result>,
    never,
    Worker | Exclude<InitReq, WorkflowServices>
  >;
  <Input, Result, E = never, InitReq = never>(
    name: string,
    props: WorkflowProps,
    impl: Effect.Effect<WorkflowImpl<Input, Result, E>, never, InitReq>,
  ): Effect.Effect<
    WorkflowHandle<Input, Result>,
    never,
    Worker | Exclude<InitReq, WorkflowServices>
  >;
}

/**
 * A Workflow on a workerd pool: durable, multi-step work that survives the
 * instance running it stopping. It runs on workerd's own Workflows engine,
 * which keeps each instance in a Durable Object, so an instance replicates
 * to the cluster's bucket and moves between nodes as objects do.
 *
 * It has the shape of `Cloudflare.Workflow`. The outer Effect resolves
 * dependencies when the Worker starts. The inner function is the workflow's
 * body: it runs steps with `task`, `sleep`, `sleepUntil` and `waitForEvent`,
 * and each finished step's result is kept, so a body that runs again after a
 * failure skips the steps it already finished.
 *
 * A body waits for one event at a time: workerd's engine never delivers an
 * event to an instance that has two `waitForEvent` steps pending.
 *
 * To write a workflow once with `effect/workflow` and run it on any cloud,
 * use `Workerd.Workflows.layerDurableObjectEngine` instead. It runs each
 * execution in a Durable Object, since an Effect workflow waits for a signal
 * and an interrupt together, which workerd's own engine can't.
 *
 * ### Defining a Workflow
 * **Example:** A workflow with two steps and a durable sleep
 * ```typescript
 * export default class Order extends Workerd.Workflow<Order>()(
 *   "Order",
 *   Effect.gen(function* () {
 *     return Effect.fn(function* (input: { orderId: string }) {
 *       const charged = yield* Workerd.Workflows.task(
 *         "charge",
 *         Effect.succeed(`charged ${input.orderId}`),
 *       );
 *       yield* Workerd.Workflows.sleep("settle", "10 seconds");
 *       return { charged };
 *     });
 *   }),
 * ) {}
 * ```
 *
 * ### Starting and reading instances
 * **Example:** A Worker that hosts the Workflow and starts an instance
 * ```typescript
 * export default class Api extends Workerd.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const orders = yield* Order;
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const instance = yield* orders.create({ params: { orderId: "o-1" } });
 *         const { status } = yield* instance.status();
 *         return yield* HttpServerResponse.json({ id: instance.id, status });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Default)),
 * ) {}
 * ```
 *
 * ### Waiting for an event
 * **Example:** A step that waits for an approval sent from outside
 * ```typescript
 * const approval = yield* Workerd.Workflows.waitForEvent<{ by: string }>("approval", {
 *   type: "approved",
 *   timeout: "1 hour",
 * });
 *
 * // elsewhere: yield* (yield* orders.get(id)).sendEvent({ type: "approved", payload: { by: "sam" } });
 * ```
 *
 * ### Limits and retention
 * **Example:** A step limit, and how long finished instances are kept
 * ```typescript
 * export default class Order extends Workerd.Workflow<Order>()(
 *   "Order",
 *   { limits: { steps: 2000 }, retention: { success: "1 day", error: "7 days" } },
 *   Effect.gen(function* () {
 *     return Effect.fn(function* (input: { orderId: string }) {
 *       return { orderId: input.orderId };
 *     });
 *   }),
 * ) {}
 * ```
 *
 * @resource
 */
export const Workflow: WorkflowClass = taggedFunction(WorkflowScope, ((
  ...args:
    | []
    | [name: string, impl: Effect.Effect<WorkflowImpl<any, any, unknown>>]
    | [name: string, props: WorkflowProps, impl: Effect.Effect<WorkflowImpl<any, any, unknown>>]
) => {
  if (args.length === 0) {
    return Workflow;
  }
  const [name, second, third] = args;
  const impl = (Effect.isEffect(second) ? second : third) as Effect.Effect<
    WorkflowImpl<any, any, unknown>
  >;
  const props = Effect.isEffect(second) ? undefined : (second as WorkflowProps);
  const workflowName = props?.workflowName ?? name;
  return effectClass(
    Effect.gen(function* () {
      const worker = yield* Worker;

      // The binding the Worker starts instances through, and the class its
      // bundle exports for workerd's Workflows engine to run.
      yield* worker.bind`${name}`({
        bindings: [{ type: "workflow", name, workflowName, className: name }],
        workflows: [
          {
            name: workflowName,
            className: name,
            steps: props?.limits?.steps,
            retention: props?.retention,
          },
        ],
      });

      const services = yield* Effect.context<Effect.Services<typeof impl>>();

      const binding = yield* Effect.all([WorkerEnvironment, ALCHEMY_PHASE]).pipe(
        Effect.flatMap(([env, phase]) => {
          if (env === undefined || phase === "plan") {
            return Effect.succeed(undefined as any);
          }
          const workflow = env[name];
          return workflow
            ? Effect.succeed(workflow)
            : Effect.die(new Error(`Workflow '${name}' not found in env`));
        }),
      );

      const self: WorkflowHandle<any, any> = {
        Type: TypeId,
        name,
        workflowName,
        create: (options?: WorkflowInstanceCreateOptions<any>) =>
          Effect.tryPromise(() => binding.create(options)).pipe(
            Effect.map(wrapWorkflowInstance),
            Effect.orDie,
          ),
        createBatch: (batch: WorkflowInstanceCreateOptions<any>[]) =>
          Effect.tryPromise(() => binding.createBatch(batch) as Promise<any[]>).pipe(
            Effect.map((instances: any[]) => instances.map(wrapWorkflowInstance)),
            Effect.orDie,
          ),
        deleteBatch: (instanceIds) =>
          Effect.tryPromise(
            () => binding.deleteBatch(instanceIds) as Promise<WorkflowBatchDeleteResult>,
          ).pipe(Effect.orDie),
        get: (instanceId: string) =>
          Effect.tryPromise(() => binding.get(instanceId)).pipe(
            Effect.map(wrapWorkflowInstance),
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
      });

      return self;
    }),
  );
}) as any);
