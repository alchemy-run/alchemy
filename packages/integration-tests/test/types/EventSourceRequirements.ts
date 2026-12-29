/**
 * Type-level check (compiled with the test project, never run): every event
 * source passes its handler's requirements on, minus what the host supplies
 * per event, so an unprovided service fails to compile where it is used.
 * AWS sources are covered in `LambdaFunctionContext.ts`.
 */
import * as Azure from "@alchemy.run/azure";
import * as Boat from "@alchemy.run/boat";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DigitalOcean from "@alchemy.run/digitalocean";
import * as Discord from "@alchemy.run/discord";
import * as E2B from "@alchemy.run/e2b";
import * as GCP from "@alchemy.run/gcp";
import * as GitHub from "@alchemy.run/github";
import * as Polar from "@alchemy.run/polar";
import * as Stripe from "@alchemy.run/stripe";
import * as Workerd from "@alchemy.run/workerd";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

class MyService extends Context.Service<MyService, {}>()("EventSourceRequirements.MyService") {}

type Requirements<T> = T extends Effect.Effect<unknown, unknown, infer R> ? R : never;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

const handler = () =>
  Effect.gen(function* () {
    yield* RuntimeContext;
    yield* Scope.Scope;
    yield* MyService;
  });

declare const queue: Cloudflare.Queues.Queue;
declare const k2: Cloudflare.K2.Stream<{ id: string }>;
declare const policy: Cloudflare.Alerting.NotificationPolicy;
declare const workerdQueue: Workerd.Queues.Queue;
declare const topic: GCP.PubSub.Topic;
declare const bucket: GCP.Storage.Bucket;
declare const container: Azure.CosmosDB.SqlContainer;
declare const eventHub: Azure.EventHub.EventHub;
declare const sbQueue: Azure.ServiceBus.Queue;
declare const subscription: Azure.ServiceBus.Subscription;
declare const blobs: Azure.Storage.BlobContainer;
declare const storageQueue: Azure.Storage.Queue;

const sources = {
  cfQueue: Cloudflare.Queues.consumeQueueMessages(queue, handler),
  cfQueueProps: Cloudflare.Queues.consumeQueueMessages(queue, { batchSize: 1 }, handler),
  cfK2: Cloudflare.K2.consumeStreamRecords(k2, handler),
  cfK2Props: Cloudflare.K2.consumeStreamRecords(k2, {}, handler),
  cfAlerting: Cloudflare.Alerting.consumeNotifications(policy, handler),
  cfAlertingProps: Cloudflare.Alerting.consumeNotifications(policy, {}, handler),
  cfCron: Cloudflare.cron("* * * * *", handler),
  cfEmail: Cloudflare.email().subscribe(handler),
  workerdQueue: Workerd.Queues.consumeQueueMessages(workerdQueue, handler),
  github: GitHub.consumeRepositoryEvents(handler),
  githubProps: GitHub.consumeRepositoryEvents({ owner: "o", repository: "r" }, handler),
  gcpTopic: GCP.PubSub.consumeTopicMessages(topic, handler),
  gcpTopicProps: GCP.PubSub.consumeTopicMessages(topic, {}, handler),
  gcpBucket: GCP.Storage.consumeBucketEvents(bucket, handler),
  gcpBucketProps: GCP.Storage.consumeBucketEvents(bucket, {}, handler),
  gcpSchedule: GCP.CloudScheduler.consumeSchedule("Id", { schedule: "* * * * *" }, handler),
  gcpEventarc: GCP.Eventarc.consumeEvents("Id", { eventFilters: [] }, handler),
  azureCosmos: Azure.CosmosDB.consumeChangeFeed(container, { leases: container }, handler),
  azureEventHub: Azure.EventHub.consumeEvents(eventHub, handler),
  azureEventHubProps: Azure.EventHub.consumeEvents(eventHub, {}, handler),
  azureEventGrid: Azure.EventGrid.consumeEvents("Id", { scope: "scope" }, handler),
  azureSbQueue: Azure.ServiceBus.consumeQueueMessages(sbQueue, handler),
  azureSbQueueProps: Azure.ServiceBus.consumeQueueMessages(sbQueue, {}, handler),
  azureSbSubscription: Azure.ServiceBus.consumeSubscriptionMessages(subscription, handler),
  azureBlobs: Azure.Storage.consumeBlobCreated(blobs, handler),
  azureStorageQueue: Azure.Storage.consumeQueueMessages(storageQueue, handler),
  azureStorageQueueProps: Azure.Storage.consumeQueueMessages(storageQueue, {}, handler),
  azureFunctionsSchedule: Azure.Functions.schedule("Id", "0 * * * * *", handler),
  azureAppSchedule: Azure.ContainerApps.appSchedule("Id", "* * * * *", handler),
  azureJobSchedule: Azure.ContainerApps.schedule("* * * * *", handler()),
  discordEvents: Discord.consumeWebhookEvents({ types: ["APPLICATION_AUTHORIZED"] }, handler),
  discordInteractions: Discord.consumeInteractions(() =>
    Effect.as(handler(), {} as Discord.InteractionResponse),
  ),
  stripe: Stripe.consumeEvents({ events: [] }, handler),
  stripeId: Stripe.consumeEvents("Id", { events: [] }, handler),
  polar: Polar.consumeEvents({ events: [] }, handler),
  polarId: Polar.consumeEvents("Id", { events: [] }, handler),
  e2b: E2B.consumeSandboxEvents({}, handler),
  boat: Boat.consumeSandboxEvents({}, handler),
  digitalOcean: DigitalOcean.cron("* * * * *", handler),
};

type SourceRequirements = {
  [K in keyof typeof sources]: Extract<
    Requirements<(typeof sources)[K]>,
    MyService | RuntimeContext | Scope.Scope
  >;
};
type _SourceRequirements = Expect<
  Equal<SourceRequirements, { [K in keyof typeof sources]: MyService }>
>;

// Naming only the body type leaves no room to infer `Req`, so the handler may
// use what the host supplies and nothing else…
Cloudflare.Queues.consumeQueueMessages<{ id: string }>(queue, () => Effect.asVoid(RuntimeContext));
// @ts-expect-error — `MyService` would go unreported
Cloudflare.Queues.consumeQueueMessages<{ id: string }>(queue, handler);
// …so type the messages on the handler when it needs a service.
const typed = Cloudflare.Queues.consumeQueueMessages(
  queue,
  (messages: Stream.Stream<Cloudflare.Queues.Message<{ id: string }>>) => {
    void messages;
    return Effect.asVoid(MyService);
  },
);
type _Typed = Expect<Equal<Requirements<typeof typed>, Cloudflare.Queues.EventSource | MyService>>;
