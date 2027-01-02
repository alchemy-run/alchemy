import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** A tenant change event a stream can subscribe to, e.g. `user.created`. */
export type EventStreamEventType = auth0.EventStreamEventTypeEnum;

/** A secret value: kept `Redacted` in state and never printed. */
type Secret = Redacted.Redacted<string>;

/** How Auth0 authenticates to a webhook destination. */
export type EventStreamWebhookAuthorization =
  | {
      /** Send `Authorization: Bearer <token>`. */
      method: "bearer";
      /** The bearer token. */
      token: Secret;
    }
  | {
      /** Send `Authorization: Basic <username:password>`. */
      method: "basic";
      /** Username (no `:`). */
      username: string;
      /** Password. */
      password: Secret;
    }
  | {
      /** Send the secret in a header of your choice. */
      method: "custom_header";
      /** Name of the header, e.g. `x-auth0-secret`. */
      headerKey: string;
      /** Value of the header. */
      headerValue: Secret;
    };

/** POST each event (a CloudEvent) to an HTTPS endpoint. */
export interface EventStreamWebhookDestination {
  type: "webhook";
  /** HTTPS URL Auth0 POSTs events to. */
  endpoint: string;
  /** How Auth0 authenticates to the endpoint. The secret is write-only. */
  authorization: EventStreamWebhookAuthorization;
}

/** Send events to an AWS EventBridge partner event source. */
export interface EventStreamEventBridgeDestination {
  type: "eventbridge";
  /** AWS account that receives the partner event source. Changing it replaces the stream. */
  awsAccountId: string;
  /** AWS region of the partner event source. Changing it replaces the stream. */
  awsRegion: auth0.EventStreamEventBridgeAWSRegionEnum;
}

/** Run an Auth0 Action (on the `event-stream` trigger) for each event. */
export interface EventStreamActionDestination {
  type: "action";
  /** ID of the Action, e.g. an {@link Action}'s `actionId`. */
  actionId: string;
}

/**
 * Where an event stream delivers events. A webhook and an Action destination
 * update in place; changing to or from EventBridge, or the EventBridge
 * target, replaces the stream.
 */
export type EventStreamDestination =
  | EventStreamWebhookDestination
  | EventStreamEventBridgeDestination
  | EventStreamActionDestination;

export interface EventStreamProps {
  /**
   * Name of the event stream (1 to 128 characters). Updates in place.
   * Alchemy recognizes the streams it created by their generated name, so a
   * stream with a custom name is never listed by `alchemy nuke`.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /** The event types the stream delivers, e.g. `["user.created", "user.deleted"]`. */
  subscriptions: EventStreamEventType[];
  /** Where events are delivered. */
  destination: EventStreamDestination;
  /**
   * Whether the stream delivers events.
   * @default "enabled"
   */
  status?: "enabled" | "disabled";
}

/** A destination as the attributes show it: its settings without secrets. */
export type EventStreamDestinationAttributes =
  | {
      type: "webhook";
      /** HTTPS URL Auth0 POSTs events to. */
      endpoint: string;
      /** Authorization method: `bearer`, `basic`, or `custom_header`. */
      authorizationMethod: string;
      /** Username, for `basic`. */
      username: string | undefined;
      /** Header name, for `custom_header`. */
      headerKey: string | undefined;
    }
  | {
      type: "eventbridge";
      /** AWS account that receives the partner event source. */
      awsAccountId: string;
      /** AWS region of the partner event source. */
      awsRegion: string;
      /** Name of the partner event source Auth0 created in the AWS account. */
      awsPartnerEventSource: string | undefined;
    }
  | {
      type: "action";
      /** ID of the Action. */
      actionId: string;
    };

export interface EventStreamAttributes {
  /** ID of the event stream (`est_…`). */
  eventStreamId: string;
  /** Name of the event stream. */
  name: string;
  /** `enabled` or `disabled`. */
  status: string;
  /** The event types the stream delivers, sorted. */
  subscriptions: string[];
  /** Where events are delivered, without secrets. */
  destination: EventStreamDestinationAttributes;
  /**
   * Hash of the webhook secret last sent. Auth0 never returns it, so a
   * change is detected against this hash; the secret is never kept in state.
   */
  secretsHash: string | undefined;
}

/** Props for {@link EventStream.lookup}: find an event stream this stack doesn't manage. */
export interface EventStreamLookup {
  /** The event stream's ID (`est_…`). */
  eventStreamId: string;
}

export type EventStream = Resource<
  "Auth0.EventStream",
  EventStreamProps,
  EventStreamAttributes,
  never,
  Providers,
  EventStreamLookup
>;

/**
 * An Auth0 event stream: pushes tenant change events (`user.created`,
 * `organization.member.added`, …) as CloudEvents to a webhook, an AWS
 * EventBridge partner event source, or an Auth0 Action.
 *
 * Settings update in place. Changing the destination to or from
 * EventBridge, or the EventBridge target, replaces the stream (Auth0 can't
 * change an EventBridge destination). The webhook secret is a write-only
 * `Redacted` value: Alchemy sends it and keeps only a hash in state. Event
 * streams carry no metadata, so Alchemy recognizes the streams it created
 * by their generated name (`${app}-${id}-${stage}-<suffix>`).
 *
 * Event streams are a paid feature. Runtimes inspect deliveries and
 * redeliver failed events with the {@link GetEventDelivery},
 * {@link ListEventDeliveries}, {@link RedeliverEvent},
 * {@link RedeliverEvents} and {@link SendTestEvent} bindings.
 *
 * @see https://auth0.com/docs/customize/events
 *
 * ### Streaming to a webhook
 * **Example:** User lifecycle events to an endpoint, with a bearer token
 * ```typescript
 * const stream = yield* Auth0.EventStream("Users", {
 *   subscriptions: ["user.created", "user.updated", "user.deleted"],
 *   destination: {
 *     type: "webhook",
 *     endpoint: "https://api.example.com/auth0/events",
 *     authorization: { method: "bearer", token: Redacted.make(webhookToken) },
 *   },
 * });
 * ```
 *
 * **Example:** A custom header instead of `Authorization`
 * ```typescript
 * const stream = yield* Auth0.EventStream("Orgs", {
 *   subscriptions: ["organization.created", "organization.member.added"],
 *   destination: {
 *     type: "webhook",
 *     endpoint: "https://api.example.com/auth0/events",
 *     authorization: {
 *       method: "custom_header",
 *       headerKey: "x-auth0-secret",
 *       headerValue: Redacted.make(webhookSecret),
 *     },
 *   },
 * });
 * ```
 *
 * ### Streaming to AWS EventBridge
 * **Example:** A partner event source in your AWS account
 * ```typescript
 * const stream = yield* Auth0.EventStream("Bus", {
 *   subscriptions: ["user.created"],
 *   destination: { type: "eventbridge", awsAccountId: "123456789012", awsRegion: "us-east-1" },
 * });
 * // stream.destination.awsPartnerEventSource names the source to associate with an event bus
 * ```
 *
 * ### Pausing a stream
 * **Example:** Stop delivery without deleting the stream
 * ```typescript
 * const stream = yield* Auth0.EventStream("Users", {
 *   subscriptions: ["user.created"],
 *   destination: {
 *     type: "webhook",
 *     endpoint: "https://api.example.com/auth0/events",
 *     authorization: { method: "bearer", token: Redacted.make(webhookToken) },
 *   },
 *   status: "disabled",
 * });
 * ```
 *
 * @resource
 * @product Events
 */
export const EventStream = Resource<EventStream>("Auth0.EventStream");

type ObservedEventStream =
  | auth0.GetEventStreamResponseContent
  | auth0.CreateEventStreamResponseContent
  | auth0.UpdateEventStreamResponseContent
  | auth0.EventStreamResponseContent;

type WireAuthorization =
  | auth0.EventStreamWebhookBearerAuth
  | auth0.EventStreamWebhookBasicAuth
  | auth0.EventStreamWebhookCustomHeaderAuth;

const secretOf = (destination: EventStreamDestination): string | undefined => {
  if (destination.type !== "webhook") return undefined;
  const auth = destination.authorization;
  const secret =
    auth.method === "bearer"
      ? auth.token
      : auth.method === "basic"
        ? auth.password
        : auth.headerValue;
  return Redacted.isRedacted(secret) ? Redacted.value(secret) : (secret as string | undefined);
};

/** The destination's settings Auth0 shows back (no secret), in Management API shape. */
const publicDestination = (destination: EventStreamDestination) => {
  switch (destination.type) {
    case "webhook": {
      const auth = destination.authorization;
      return {
        type: "webhook",
        configuration: {
          webhook_endpoint: destination.endpoint,
          webhook_authorization:
            auth.method === "basic"
              ? ({ method: "basic", username: auth.username } as const)
              : auth.method === "custom_header"
                ? ({ method: "custom_header", header_key: auth.headerKey } as const)
                : ({ method: "bearer" } as const),
        },
      } as const;
    }
    case "eventbridge":
      return {
        type: "eventbridge",
        configuration: {
          aws_account_id: destination.awsAccountId,
          aws_region: destination.awsRegion,
        },
      } as const;
    case "action":
      return { type: "action", configuration: { action_id: destination.actionId } } as const;
  }
};

/** The destination with its secret, as create and update take it. */
const wireDestination = (destination: EventStreamDestination) => {
  const wire = publicDestination(destination);
  if (wire.type !== "webhook") return wire;
  const auth = wire.configuration.webhook_authorization;
  const plain = secretOf(destination);
  const secret = plain === undefined ? undefined : Redacted.make(plain);
  const withSecret: WireAuthorization =
    auth.method === "basic"
      ? { ...auth, password: secret }
      : auth.method === "custom_header"
        ? { ...auth, header_value: secret }
        : { ...auth, token: secret };
  return {
    type: "webhook" as const,
    configuration: { ...wire.configuration, webhook_authorization: withSecret },
  };
};

/** The destination as Auth0 shows it, in the shape {@link publicDestination} builds. */
const observedDestination = (stream: ObservedEventStream) => {
  const destination = stream.destination as
    | { type?: string; configuration?: Record<string, unknown> }
    | undefined;
  const config = destination?.configuration ?? {};
  switch (destination?.type) {
    case "webhook": {
      const auth = (config.webhook_authorization ?? {}) as Record<string, unknown>;
      return {
        type: "webhook",
        configuration: {
          webhook_endpoint: config.webhook_endpoint,
          webhook_authorization:
            auth.method === "basic"
              ? { method: "basic", username: auth.username }
              : auth.method === "custom_header"
                ? { method: "custom_header", header_key: auth.header_key }
                : { method: auth.method },
        },
      };
    }
    case "eventbridge":
      return {
        type: "eventbridge",
        configuration: { aws_account_id: config.aws_account_id, aws_region: config.aws_region },
      };
    case "action":
      return { type: "action", configuration: { action_id: config.action_id } };
    default:
      return { type: destination?.type, configuration: {} };
  }
};

/** A configuration member as a string, `""` when absent or not a string. */
const str = (value: unknown): string => (typeof value === "string" ? value : "");

const toDestinationAttrs = (stream: ObservedEventStream): EventStreamDestinationAttributes => {
  const destination = stream.destination as
    | { type?: string; configuration?: Record<string, unknown> }
    | undefined;
  const config = destination?.configuration ?? {};
  if (destination?.type === "eventbridge") {
    return {
      type: "eventbridge",
      awsAccountId: str(config.aws_account_id),
      awsRegion: str(config.aws_region),
      awsPartnerEventSource: config.aws_partner_event_source as string | undefined,
    };
  }
  if (destination?.type === "action") {
    return { type: "action", actionId: str(config.action_id) };
  }
  const auth = (config.webhook_authorization ?? {}) as Record<string, unknown>;
  return {
    type: "webhook",
    endpoint: str(config.webhook_endpoint),
    authorizationMethod: str(auth.method),
    username: auth.username as string | undefined,
    headerKey: auth.header_key as string | undefined,
  };
};

const subscriptionsOf = (stream: ObservedEventStream): string[] =>
  (stream.subscriptions ?? []).map((subscription) => String(subscription.event_type ?? "")).sort();

const toAttrs = (
  stream: ObservedEventStream,
  secretsHash: string | undefined,
): EventStreamAttributes => ({
  eventStreamId: stream.id!,
  name: stream.name ?? "",
  status: String(stream.status ?? ""),
  subscriptions: subscriptionsOf(stream),
  destination: toDestinationAttrs(stream),
  secretsHash,
});

/** A hash of the webhook secret the props set. */
const hashSecrets = (destination: EventStreamDestination) =>
  sha256(
    JSON.stringify([
      "alchemy:auth0-event-stream-secrets",
      destination.type,
      destination.type === "webhook" ? destination.authorization.method : null,
      secretOf(destination) ?? null,
    ]),
  );

/** Get an event stream by its ID; `undefined` when missing. */
const getEventStream = (eventStreamId: string) =>
  auth0
    .getEventStream({ id: eventStreamId })
    .pipe(Effect.catchTag("EventStreamNotFound", () => Effect.undefined));

const listEventStreams = auth0.getEventStreams.items({ take: 100 }).pipe(
  Stream.runCollect,
  Effect.map((streams) => Array.from(streams) as ObservedEventStream[]),
);

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: EventStreamProps | undefined) {
  const physicalName = yield* createPhysicalName({ id });
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  return {
    physicalName,
    name: typeof props?.name === "string" ? props.name : physicalName,
  };
});

/** By the ID in state, else by the name this resource claims. */
const observe = Effect.fn(function* (eventStreamId: string | undefined, name: string) {
  if (eventStreamId !== undefined) {
    const byId = yield* getEventStream(eventStreamId);
    if (byId !== undefined) return { stream: byId as ObservedEventStream, byId: true };
  }
  const byName = (yield* listEventStreams).find((stream) => stream.name === name);
  return byName === undefined ? undefined : { stream: byName, byId: false };
});

/**
 * The destination settings that make a change replace the stream: Auth0's
 * PATCH takes webhook and Action destinations only, so EventBridge can be
 * neither changed nor switched to or from.
 */
const replacementKey = (destination: EventStreamDestination): string =>
  destination.type === "eventbridge" ? JSON.stringify(publicDestination(destination)) : "patchable";

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const EventStreamProvider = () =>
  Provider.succeed(EventStream, {
    stables: ["eventStreamId"],
    // An Action destination references the Action: delete the stream first.
    nuke: { dependsOn: ["Auth0.Action"] },

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return undefined;
      if (
        olds !== undefined &&
        replacementKey(news.destination) !== replacementKey(olds.destination)
      ) {
        // Reconcile finds a stream by its name, so under the same name the
        // replacement would take the old one: delete it first.
        const current = output?.name ?? olds.name;
        return {
          action: "replace",
          deleteFirst: news.name !== undefined && news.name === current,
        } as const;
      }
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      const stream = yield* getEventStream(props.eventStreamId);
      return stream === undefined ? undefined : toAttrs(stream, undefined);
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const { physicalName, name } = yield* identityOf(id, olds);
      const found = yield* observe(output?.eventStreamId, output?.name ?? name);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found.stream, output?.secretsHash);
      // No metadata to mark ownership: the ID in state, the previous
      // generation's ID, or the generated name proves the stream is ours.
      const owned =
        found.byId ||
        (previous !== undefined && previous.eventStreamId === found.stream.id) ||
        found.stream.name === physicalName;
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      return (yield* listEventStreams)
        .filter((stream) => stream.id !== undefined && hasPhysicalNameShape(stream.name))
        .map((stream) => toAttrs(stream, undefined));
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { name } = yield* identityOf(id, news);
      const secretsHash = yield* hashSecrets(news.destination);
      const status = news.status ?? "enabled";
      const subscriptions = [...new Set(news.subscriptions)].map((event_type) => ({
        event_type,
      }));

      // Observe: by the ID in state, else by the name.
      let stream: ObservedEventStream | undefined = (yield* observe(output?.eventStreamId, name))
        ?.stream;

      // Ensure: create with every setting at once (names are not unique).
      let fresh = false;
      if (stream === undefined) {
        stream = (yield* auth0.createEventStream({
          body: {
            name,
            subscriptions,
            destination: wireDestination(news.destination),
            status,
          } as auth0.CreateEventStreamRequestBody,
        })) as ObservedEventStream;
        fresh = true;
      }

      // Sync: PATCH what differs from what Auth0 holds.
      const patch: Omit<auth0.UpdateEventStreamRequest, "id"> = {};
      if (stream.name !== name) patch.name = name;
      if (stream.status !== status) patch.status = status;
      if (
        !sameJson(
          subscriptionsOf(stream),
          subscriptions.map((subscription) => subscription.event_type).sort(),
        )
      ) {
        patch.subscriptions = subscriptions;
      }
      const destinationChanged = !sameJson(
        observedDestination(stream),
        publicDestination(news.destination),
      );
      const secretChanged = !fresh && secretsHash !== output?.secretsHash;
      if (destinationChanged || secretChanged) {
        patch.destination = wireDestination(news.destination) as auth0.EventStreamDestinationPatch;
      }
      if (Object.keys(patch).length > 0) {
        stream = (yield* auth0.updateEventStream({
          id: stream.id!,
          ...patch,
        })) as ObservedEventStream;
      }
      return toAttrs(stream, secretsHash);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for an event stream that is already gone.
      yield* auth0.deleteEventStream({ id: output.eventStreamId });
    }),
  });
