import * as Provider from "alchemy/Provider";
import * as Layer from "effect/Layer";
import { Queue, QueueProvider } from "./Queue.ts";
import { Schedule, ScheduleProvider } from "./Schedule.ts";

/** DBOS resources managed in the application's Postgres database. */
export class Providers extends Provider.ProviderCollection<Providers>()("DBOS") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/** Register DBOS queues and schedules alongside the providers that host the application. */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([Queue, Schedule])).pipe(
    Layer.provide(Layer.mergeAll(QueueProvider(), ScheduleProvider())),
  );
