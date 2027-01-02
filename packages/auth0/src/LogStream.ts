import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { sameValue } from "./internal/Compare.ts";
import { toRedacted } from "./internal/Tenant.ts";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** A category of tenant logs a stream can be limited to. */
export type LogStreamFilterCategory = auth0.LogStreamFilterGroupNameEnum;

/** A secret value: kept `Redacted` in state and never printed. */
type Secret = Redacted.Redacted<string>;

/** Deliver logs to an HTTP endpoint (a webhook). */
export interface LogStreamHttpSink {
  type: "http";
  /** URL Auth0 POSTs log batches to. */
  endpoint: string;
  /**
   * Value Auth0 sends in the `Authorization` header, e.g. `Bearer <token>`.
   * Removing it clears the header.
   */
  authorization?: Secret;
  /**
   * How a batch is encoded: a JSON array, JSON lines, or a single JSON object.
   * @default "JSONLINES"
   */
  contentFormat?: "JSONARRAY" | "JSONLINES" | "JSONOBJECT";
  /** Value of the `Content-Type` header. */
  contentType?: string;
  /** Extra headers sent with every batch. Their values are kept secret. */
  customHeaders?: { header: string; value: Secret }[];
}

/** Deliver logs to an AWS EventBridge partner event source in an AWS account. */
export interface LogStreamEventBridgeSink {
  type: "eventbridge";
  /** AWS account that receives the partner event source. Changing it replaces the stream. */
  awsAccountId: string;
  /** AWS region of the partner event source. Changing it replaces the stream. */
  awsRegion: auth0.LogStreamEventBridgeSinkRegionEnum;
}

/** Deliver logs to an Azure Event Grid partner topic. */
export interface LogStreamEventGridSink {
  type: "eventgrid";
  /** Azure subscription ID. Changing it replaces the stream. */
  azureSubscriptionId: string;
  /** Azure region. Changing it replaces the stream. */
  azureRegion: auth0.LogStreamEventGridRegionEnum;
  /** Azure resource group. Changing it replaces the stream. */
  azureResourceGroup: string;
}

/** Deliver logs to Datadog. */
export interface LogStreamDatadogSink {
  type: "datadog";
  /** Datadog API key. */
  apiKey: Secret;
  /** Datadog site. */
  region: "us" | "eu" | "us3" | "us5";
}

/** Deliver logs to a Splunk HTTP Event Collector. */
export interface LogStreamSplunkSink {
  type: "splunk";
  /** Splunk host name. */
  domain: string;
  /** HTTP Event Collector port, e.g. `"8088"`. */
  port: string;
  /** HTTP Event Collector token. */
  token: Secret;
  /** Whether Auth0 verifies Splunk's TLS certificate. */
  secure: boolean;
}

/** Deliver logs to a Sumo Logic HTTP source. */
export interface LogStreamSumoSink {
  type: "sumo";
  /** Address of the Sumo Logic HTTP source. */
  sourceAddress: string;
}

/** Deliver logs to Segment. */
export interface LogStreamSegmentSink {
  type: "segment";
  /** Segment write key. */
  writeKey: Secret;
}

/** Deliver logs to Mixpanel. */
export interface LogStreamMixpanelSink {
  type: "mixpanel";
  /** Mixpanel data residency region. */
  region: "us" | "eu";
  /** Mixpanel project ID. */
  projectId: string;
  /** Mixpanel service account username. */
  serviceAccountUsername: string;
  /** Mixpanel service account password. */
  serviceAccountPassword: Secret;
}

/** Where a log stream delivers logs. `type` picks the sink; changing it replaces the stream. */
export type LogStreamSink =
  | LogStreamHttpSink
  | LogStreamEventBridgeSink
  | LogStreamEventGridSink
  | LogStreamDatadogSink
  | LogStreamSplunkSink
  | LogStreamSumoSink
  | LogStreamSegmentSink
  | LogStreamMixpanelSink;

/** The sink types a log stream supports. */
export type LogStreamType = LogStreamSink["type"];

/** How personal data in the logs is masked or hashed before delivery. */
export interface LogStreamPiiConfig {
  /** The fields to protect. */
  logFields: auth0.LogStreamPiiLogFieldsEnum[];
  /**
   * Whether the fields are masked or hashed.
   * @default "hash"
   */
  method?: "mask" | "hash";
  /**
   * Hash algorithm, when `method` is `hash`.
   * @default "xxhash"
   */
  algorithm?: "xxhash";
}

export interface LogStreamProps {
  /**
   * Name of the log stream, shown in the dashboard. Updates in place. Alchemy
   * recognizes the streams it created by their generated name, so a stream
   * with a custom name is never listed by `alchemy nuke`.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * Where logs are delivered. Settings update in place, except the sink
   * `type` and the EventBridge and Event Grid targets, which replace the
   * stream. Secrets (authorization header, API keys, tokens) are sent to
   * Auth0 and kept only as a hash in state.
   */
  sink: LogStreamSink;
  /**
   * Log categories to deliver. When it is left out, every category is
   * delivered.
   */
  filters?: LogStreamFilterCategory[];
  /**
   * Whether this is a priority stream, delivered ahead of the others with
   * security logs only. Auth0 never changes it after create: changing it
   * replaces the stream.
   * @default false
   */
  isPriority?: boolean;
  /** Masking or hashing of personal data in the delivered logs. */
  piiConfig?: LogStreamPiiConfig;
  /**
   * Whether the stream delivers logs. A stream Auth0 suspended after
   * repeated delivery failures is set back to `active` on the next deploy.
   * @default "active"
   */
  status?: "active" | "paused";
  /**
   * Date-time (ISO 8601) to start streaming logs from, read only when the
   * stream is created: changing it replaces the stream.
   */
  startFrom?: string;
}

/** A sink as the attributes show it: its settings without secrets. */
export type LogStreamSinkAttributes =
  | Omit<LogStreamHttpSink, "authorization" | "customHeaders">
  | (LogStreamEventBridgeSink & {
      /** Name of the partner event source Auth0 created in the AWS account. */
      awsPartnerEventSource: string | undefined;
    })
  | (LogStreamEventGridSink & {
      /** Name of the partner topic Auth0 created in Azure. */
      azurePartnerTopic: string | undefined;
    })
  | Omit<LogStreamDatadogSink, "apiKey">
  | Omit<LogStreamSplunkSink, "token">
  | LogStreamSumoSink
  | Omit<LogStreamSegmentSink, "writeKey">
  | Omit<LogStreamMixpanelSink, "serviceAccountPassword">;

export interface LogStreamAttributes {
  /** ID of the log stream (`lst_…`). */
  logStreamId: string;
  /** Name of the log stream. */
  name: string;
  /** Sink type. */
  type: string;
  /** `active`, `paused`, or `suspended` (stopped by Auth0 after delivery failures). */
  status: string;
  /** Whether this is a priority stream. */
  isPriority: boolean;
  /** Log categories delivered (empty: every category). */
  filters: string[];
  /** Sink settings, without secrets. */
  sink: LogStreamSinkAttributes;
  /**
   * Hash of the sink secrets last sent. Auth0 doesn't return every secret,
   * so a change is detected against this hash; the secrets are never kept
   * in state.
   */
  secretsHash: string | undefined;
}

/** Props for {@link LogStream.lookup}: find a log stream this stack doesn't manage. */
export interface LogStreamLookup {
  /** The log stream's ID (`lst_…`). */
  logStreamId: string;
}

export type LogStream = Resource<
  "Auth0.LogStream",
  LogStreamProps,
  LogStreamAttributes,
  never,
  Providers,
  LogStreamLookup
>;

/**
 * An Auth0 log stream: exports the tenant's logs (logins, failures,
 * Management API calls) as they happen to an HTTP endpoint, AWS
 * EventBridge, Azure Event Grid, Datadog, Splunk, Sumo Logic, Segment or
 * Mixpanel.
 *
 * Settings update in place, except the sink `type`, the EventBridge and
 * Event Grid targets, `isPriority` and `startFrom`, which replace the
 * stream. Secrets in the sink are write-only `Redacted` values: Alchemy
 * sends them and keeps only a hash in state. Auth0 log streams carry no
 * metadata, so Alchemy recognizes the streams it created by their
 * generated name (`${app}-${id}-${stage}-<suffix>`).
 *
 * Log streaming is a paid feature, and a plan allows a few streams per
 * tenant: past the limit, create fails with `LogStreamLimitExceeded`.
 *
 * @see https://auth0.com/docs/customize/log-streams
 *
 * ### Streaming to an HTTP endpoint
 * **Example:** Logs to a webhook with an authorization header
 * ```typescript
 * const stream = yield* Auth0.LogStream("Audit", {
 *   sink: {
 *     type: "http",
 *     endpoint: "https://logs.example.com/auth0",
 *     authorization: Redacted.make(`Bearer ${token}`),
 *     contentFormat: "JSONARRAY",
 *   },
 * });
 * ```
 *
 * **Example:** Only login failures, with emails hashed
 * ```typescript
 * const stream = yield* Auth0.LogStream("Failures", {
 *   sink: { type: "http", endpoint: "https://logs.example.com/auth0" },
 *   filters: ["auth.login.fail", "auth.signup.fail"],
 *   piiConfig: { logFields: ["email"], method: "hash" },
 * });
 * ```
 *
 * ### Streaming to a log platform
 * **Example:** Datadog
 * ```typescript
 * const stream = yield* Auth0.LogStream("Datadog", {
 *   sink: { type: "datadog", region: "eu", apiKey: Redacted.make(datadogApiKey) },
 * });
 * ```
 *
 * **Example:** AWS EventBridge partner event source
 * ```typescript
 * const stream = yield* Auth0.LogStream("Bus", {
 *   sink: { type: "eventbridge", awsAccountId: "123456789012", awsRegion: "us-east-1" },
 * });
 * // stream.sink.awsPartnerEventSource names the source to associate with an event bus
 * ```
 *
 * ### Pausing a stream
 * **Example:** Stop delivery without deleting the stream
 * ```typescript
 * const stream = yield* Auth0.LogStream("Audit", {
 *   sink: { type: "http", endpoint: "https://logs.example.com/auth0" },
 *   status: "paused",
 * });
 * ```
 *
 * @resource
 * @product Monitoring
 */
export const LogStream = Resource<LogStream>("Auth0.LogStream");

type ObservedLogStream = auth0.GetLogStreamResponseContent | auth0.LogStreamResponseSchema;
type Wire = Record<string, unknown>;

/** How each sink maps to the Management API: plain fields, secret fields, and whether PATCH takes it. */
const SINKS: Record<
  LogStreamType,
  {
    readonly fields: Readonly<Record<string, string>>;
    readonly secrets: Readonly<Record<string, string>>;
    readonly patchable: boolean;
    readonly computed?: Readonly<Record<string, string>>;
  }
> = {
  http: {
    fields: {
      endpoint: "httpEndpoint",
      contentFormat: "httpContentFormat",
      contentType: "httpContentType",
    },
    secrets: { authorization: "httpAuthorization", customHeaders: "httpCustomHeaders" },
    patchable: true,
  },
  eventbridge: {
    fields: { awsAccountId: "awsAccountId", awsRegion: "awsRegion" },
    secrets: {},
    patchable: false,
    computed: { awsPartnerEventSource: "awsPartnerEventSource" },
  },
  eventgrid: {
    fields: {
      azureSubscriptionId: "azureSubscriptionId",
      azureRegion: "azureRegion",
      azureResourceGroup: "azureResourceGroup",
    },
    secrets: {},
    patchable: false,
    computed: { azurePartnerTopic: "azurePartnerTopic" },
  },
  datadog: {
    fields: { region: "datadogRegion" },
    secrets: { apiKey: "datadogApiKey" },
    patchable: true,
  },
  splunk: {
    fields: { domain: "splunkDomain", port: "splunkPort", secure: "splunkSecure" },
    secrets: { token: "splunkToken" },
    patchable: true,
  },
  sumo: { fields: { sourceAddress: "sumoSourceAddress" }, secrets: {}, patchable: true },
  segment: { fields: {}, secrets: { writeKey: "segmentWriteKey" }, patchable: true },
  mixpanel: {
    fields: {
      region: "mixpanelRegion",
      projectId: "mixpanelProjectId",
      serviceAccountUsername: "mixpanelServiceAccountUsername",
    },
    secrets: { serviceAccountPassword: "mixpanelServiceAccountPassword" },
    patchable: true,
  },
};

const plain = (value: unknown): unknown => {
  if (Redacted.isRedacted(value)) return Redacted.value(value as Secret);
  if (Array.isArray(value)) return value.map(plain);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  }
  return value;
};

/** A secret distilled returned (its own `Redacted`, or a string), as a plain string. */
const observedSecret = (value: unknown): string | undefined => {
  const redacted = toRedacted(value as string | Secret | undefined);
  return redacted === undefined ? undefined : Redacted.value(redacted);
};

const sinkOf = (props: LogStreamProps) => props.sink as unknown as Record<string, unknown>;

/** The sink's plain (non-secret) settings, in Management API shape. */
const publicWire = (props: LogStreamProps): Wire => {
  const sink = sinkOf(props);
  const spec = SINKS[props.sink.type];
  return Object.fromEntries(
    Object.entries(spec.fields)
      .filter(([field]) => sink[field] !== undefined)
      .map(([field, wire]) => [wire, sink[field]]),
  );
};

/** The sink's secrets, in Management API shape, with plain values. */
const secretWire = (props: LogStreamProps, olds: LogStreamProps | undefined): Wire => {
  const sink = sinkOf(props);
  const oldSink =
    olds !== undefined && olds.sink?.type === props.sink.type ? sinkOf(olds) : undefined;
  const wire: Wire = {};
  for (const [field, name] of Object.entries(SINKS[props.sink.type].secrets)) {
    const value = sink[field];
    if (value !== undefined) {
      wire[name] =
        field === "customHeaders"
          ? (value as LogStreamHttpSink["customHeaders"])!.map((h) => ({
              header: h.header,
              value: plain(h.value),
            }))
          : plain(value);
    } else if (oldSink?.[field] !== undefined) {
      // Set by an earlier deploy and removed from the props: clear it.
      wire[name] = field === "customHeaders" ? [] : "";
    }
  }
  return wire;
};

/** A hash of the sink secrets the props set. */
const hashSecrets = (props: LogStreamProps) =>
  sha256(
    JSON.stringify([
      "alchemy:auth0-log-stream-secrets",
      props.sink.type,
      Object.keys(SINKS[props.sink.type].secrets).map(
        (field) => plain(sinkOf(props)[field]) ?? null,
      ),
    ]),
  );

const toPii = (pii: LogStreamPiiConfig): auth0.LogStreamPiiConfig => ({
  log_fields: [...pii.logFields],
  ...(pii.method !== undefined ? { method: pii.method } : {}),
  ...(pii.algorithm !== undefined ? { algorithm: pii.algorithm } : {}),
});

const filterNames = (stream: ObservedLogStream): string[] =>
  ((stream as { filters?: ReadonlyArray<auth0.LogStreamFilter> }).filters ?? [])
    .map((filter) => String(filter.name ?? ""))
    .sort();

const toSinkAttrs = (stream: ObservedLogStream): LogStreamSinkAttributes => {
  const type = (stream.type ?? "http") as LogStreamType;
  const spec = SINKS[type] ?? { fields: {}, secrets: {}, patchable: false };
  const sink = ((stream as { sink?: Wire }).sink ?? {}) as Wire;
  return {
    type,
    ...Object.fromEntries(
      Object.entries({ ...spec.fields, ...spec.computed }).map(([field, wire]) => [
        field,
        sink[wire],
      ]),
    ),
  } as LogStreamSinkAttributes;
};

const toAttrs = (
  stream: ObservedLogStream,
  secretsHash: string | undefined,
): LogStreamAttributes => ({
  logStreamId: stream.id!,
  name: stream.name ?? "",
  type: String(stream.type ?? ""),
  status: String(stream.status ?? ""),
  isPriority: (stream as { isPriority?: boolean }).isPriority === true,
  filters: filterNames(stream),
  sink: toSinkAttrs(stream),
  secretsHash,
});

/** Get a log stream by its ID; `undefined` when missing. */
const getLogStream = (logStreamId: string) =>
  auth0
    .getLogStream({ id: logStreamId })
    .pipe(Effect.catchTag("LogStreamNotFound", () => Effect.undefined));

const listLogStreams = auth0
  .getLogStreams({})
  .pipe(Effect.map((streams) => [...((streams ?? []) as ReadonlyArray<ObservedLogStream>)]));

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: LogStreamProps | undefined) {
  const physicalName = yield* createPhysicalName({ id });
  // Props of an interrupted create can hold holes where unresolved
  // references were stripped: only a string is an explicit value.
  return {
    physicalName,
    name: typeof props?.name === "string" ? props.name : physicalName,
  };
});

/**
 * By the ID in state, else by the name this resource claims (names are not
 * unique in Auth0: the first stream with the name).
 */
const observe = Effect.fn(function* (logStreamId: string | undefined, name: string) {
  if (logStreamId !== undefined) {
    const byId = yield* getLogStream(logStreamId);
    if (byId !== undefined) return { stream: byId as ObservedLogStream, byId: true };
  }
  const byName = (yield* listLogStreams).find((stream) => stream.name === name);
  return byName === undefined ? undefined : { stream: byName, byId: false };
});

/** The settings that make a change replace the stream (PATCH ignores or rejects them). */
const replacementKey = (props: LogStreamProps) => {
  const spec = SINKS[props.sink.type];
  return JSON.stringify([
    props.sink.type,
    props.isPriority === true,
    props.startFrom ?? null,
    spec.patchable ? null : publicWire(props),
  ]);
};

export const LogStreamProvider = () =>
  Provider.succeed(LogStream, {
    stables: ["logStreamId", "type", "isPriority"],

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return undefined;
      if (olds !== undefined && replacementKey(news) !== replacementKey(olds)) {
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
      const stream = yield* getLogStream(props.logStreamId);
      return stream === undefined ? undefined : toAttrs(stream, undefined);
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const { physicalName, name } = yield* identityOf(id, olds);
      const found = yield* observe(output?.logStreamId, output?.name ?? name);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found.stream, output?.secretsHash);
      // No metadata to mark ownership: the ID in state, the previous
      // generation's ID, or the generated name proves the stream is ours.
      const owned =
        found.byId ||
        (previous !== undefined && previous.logStreamId === found.stream.id) ||
        found.stream.name === physicalName;
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      return (yield* listLogStreams)
        .filter((stream) => stream.id !== undefined && hasPhysicalNameShape(stream.name))
        .map((stream) => toAttrs(stream, undefined));
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const { name } = yield* identityOf(id, news);
      const secretsHash = yield* hashSecrets(news);
      const sinkPublic = publicWire(news);
      const sinkSecrets = secretWire(news, olds);
      const filters =
        news.filters !== undefined
          ? news.filters.map((category) => ({ type: "category" as const, name: category }))
          : olds?.filters !== undefined
            ? []
            : undefined;
      const status = news.status ?? "active";

      // Observe: by the ID in state, else by the name.
      let stream: ObservedLogStream | undefined = (yield* observe(output?.logStreamId, name))
        ?.stream;

      // Ensure: create with every setting at once. Names are not unique, so
      // a create never conflicts; past the plan's limit it fails with
      // `LogStreamLimitExceeded`.
      let fresh = false;
      if (stream === undefined) {
        stream = (yield* auth0.createLogStream({
          body: {
            name,
            type: news.sink.type,
            sink: { ...sinkPublic, ...sinkSecrets },
            ...(news.isPriority !== undefined ? { isPriority: news.isPriority } : {}),
            ...(filters !== undefined && filters.length > 0 ? { filters } : {}),
            ...(news.piiConfig !== undefined ? { pii_config: toPii(news.piiConfig) } : {}),
            ...(news.startFrom !== undefined ? { startFrom: news.startFrom } : {}),
          } as unknown as auth0.CreateLogStreamRequestContent,
        })) as ObservedLogStream;
        fresh = true;
      }

      // Sync: PATCH what differs from what Auth0 holds.
      const observedSink = ((stream as { sink?: Wire }).sink ?? {}) as Wire;
      const patch: Omit<auth0.UpdateLogStreamRequest, "id"> = {};
      if (stream.name !== name) patch.name = name;
      if (stream.status !== status) patch.status = status;
      if (
        filters !== undefined &&
        !sameValue(
          filterNames(stream),
          filters.map((filter) => filter.name),
        )
      ) {
        patch.filters = filters;
      }
      if (SINKS[news.sink.type].patchable) {
        // Auth0 returns the HTTP authorization header, so it is compared
        // with what it holds; other secrets only against the hash.
        const desiredAuthorization = sinkSecrets.httpAuthorization as string | undefined;
        const authorizationChanged =
          desiredAuthorization !== undefined &&
          (observedSecret(observedSink.httpAuthorization) ?? "") !== desiredAuthorization;
        const secretsChanged =
          !fresh && (secretsHash !== output?.secretsHash || authorizationChanged);
        if (!sameValue(observedSink, sinkPublic) || secretsChanged) {
          patch.sink = { ...sinkPublic, ...sinkSecrets } as auth0.LogStreamSinkPatch;
        }
      }
      const observedPii = (stream as { pii_config?: auth0.LogStreamPiiConfig }).pii_config;
      const desiredPii = news.piiConfig !== undefined ? toPii(news.piiConfig) : undefined;
      const piiRemoved = desiredPii === undefined && olds?.piiConfig !== undefined;
      if (desiredPii !== undefined && !sameValue(observedPii, desiredPii)) {
        patch.pii_config = desiredPii;
      }
      if (Object.keys(patch).length > 0 || (piiRemoved && observedPii !== undefined)) {
        // A PATCH without `pii_config` removes it (observed 2026-12-11):
        // send the one that should stay, if any.
        const pii = desiredPii ?? (piiRemoved ? undefined : observedPii);
        stream = (yield* auth0.updateLogStream({
          id: stream.id!,
          ...patch,
          ...(pii !== undefined ? { pii_config: pii } : {}),
          // An empty PATCH body is refused: name the stream again.
          ...(Object.keys(patch).length === 0 ? { name } : {}),
        })) as ObservedLogStream;
      }
      return toAttrs(stream, secretsHash);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for a log stream that is already gone.
      yield* auth0.deleteLogStream({ id: output.logStreamId });
    }),
  });
