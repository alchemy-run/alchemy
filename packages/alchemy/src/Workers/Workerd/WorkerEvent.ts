import type * as cf from "@cloudflare/workers-types";

/**
 * One workerd handler invocation (`fetch`, `queue`, `scheduled`, …) as
 * delivered to a Worker's listeners. Shared by every engine that runs
 * Workers-compatible bundles; the `kind` string is kept for compatibility.
 */
export type WorkerEvent = Exclude<
  {
    [type in keyof cf.ExportedHandler]: {
      kind: "Cloudflare.Workers.WorkerEvent";
      type: type;
      input: Parameters<Exclude<cf.ExportedHandler[type], undefined>>[0];
      env: Parameters<Exclude<cf.ExportedHandler[type], undefined>>[1];
      context: Parameters<Exclude<cf.ExportedHandler[type], undefined>>[2];
    };
  }[keyof cf.ExportedHandler],
  undefined
>;

export const isWorkerEvent = (value: any): value is WorkerEvent =>
  value?.kind === "Cloudflare.Workers.WorkerEvent";

export const ExportedHandlerMethods = [
  "fetch",
  "connect",
  "tail",
  "trace",
  "tailStream",
  "scheduled",
  "test",
  "email",
  "queue",
] as const satisfies (keyof cf.ExportedHandler)[];

export type ExportedHandlerMethod = (typeof ExportedHandlerMethods)[number];

/**
 * The handler methods that receive events rather than requests or
 * connections. On a Worker's returned shape they handle their events, and
 * they are not RPC methods.
 */
export const EventHandlerMethods = ExportedHandlerMethods.filter(
  (method): method is Exclude<ExportedHandlerMethod, "fetch" | "connect"> =>
    method !== "fetch" && method !== "connect",
);

export type EventHandlerMethod = (typeof EventHandlerMethods)[number];

const exportedHandlerMethodSet: ReadonlySet<string> = new Set(ExportedHandlerMethods);

/** Whether `name` is a workerd handler method (`fetch`, `scheduled`, …). */
export const isExportedHandlerMethod = (name: string): name is ExportedHandlerMethod =>
  exportedHandlerMethodSet.has(name);

const eventHandlerMethodSet: ReadonlySet<string> = new Set(EventHandlerMethods);

/** Whether `name` is an event handler method (`scheduled`, `email`, …). */
export const isEventHandlerMethod = (name: string): name is EventHandlerMethod =>
  eventHandlerMethodSet.has(name);
