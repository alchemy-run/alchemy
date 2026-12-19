import type * as cf from "@cloudflare/workers-types";
import * as Namespace from "alchemy/Namespace";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { listenCron } from "alchemy/Workers/Workerd/EventSources";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { Worker } from "./Worker.ts";

/**
 * Run `process` on a schedule, in the Worker being constructed. The
 * expression is a cron in UTC, in Cloudflare's dialect: five fields, and
 * weekdays numbered 1 to 7 from Sunday.
 *
 * The pool's nodes share one scheduler, so an occurrence runs once however
 * many nodes there are. A handler that fails runs again after 2 seconds,
 * with the delay doubling for up to six retries. The runs of one Worker
 * never overlap: an occurrence is skipped while a handler still runs.
 *
 * ### Running on a schedule
 * **Example:** Every five minutes
 * ```typescript
 * export default class Sweeper extends Workerd.Worker<Sweeper>()(
 *   "Sweeper",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     yield* Workerd.cron("*\/5 * * * *", () => Effect.log("sweeping"));
 *   }).pipe(Effect.provide(Workerd.CronEventSourceLive)),
 * ) {}
 * ```
 *
 * @binding
 * @product Workers
 * @category Workers & Compute
 */
export const cron = <Req = never, E = never>(
  expression: string,
  process: (controller: cf.ScheduledController) => Effect.Effect<void, E, Req>,
): Effect.Effect<void, never, CronEventSource | Exclude<Req, RuntimeContext | Scope.Scope>> =>
  CronEventSource.use((source) => source(expression, process));

export type CronEventSourceService = <Req = never, E = never>(
  expression: string,
  process: (controller: cf.ScheduledController) => Effect.Effect<void, E, Req>,
) => Effect.Effect<void, never, Exclude<Req, RuntimeContext | Scope.Scope>>;

/** Service tag for the cron event source. Provided by {@link CronEventSourceLive}. */
export class CronEventSource extends Context.Service<CronEventSource, CronEventSourceService>()(
  "Workerd.CronEventSource",
) {}

/**
 * Runtime Layer for {@link cron}. While deploying it adds the expression
 * to the Worker's schedule; in the running Worker it runs the handler for
 * each occurrence.
 *
 * @layer
 * @provides Workerd.CronEventSource
 * @product Workers
 */
export const CronEventSourceLive = Layer.effect(
  CronEventSource,
  Effect.gen(function* () {
    const host = yield* Worker;
    return Effect.fn(function* <Req, E>(
      expression: string,
      process: (controller: cf.ScheduledController) => Effect.Effect<void, E, Req>,
    ) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* Namespace.push(
          host.LogicalId,
          host.bind(`Cron(${expression})`, { crons: [expression] }),
        );
      }
      yield* listenCron(expression, process);
    }) as CronEventSourceService;
  }),
);
