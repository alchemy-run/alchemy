import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { HttpEffect } from "./Http.ts";
import type { Output } from "./Output.ts";
import { reveal } from "./Util/Redaction.ts";

export interface BaseRuntimeContext {
  Type: string;
  id: string;
  env: Record<string, any>;
  /**
   * Read a value by its (already-canonical) key. The key is used verbatim;
   * callers must {@link sanitizeKey} first. See {@link sanitizeKey}.
   */
  get<T>(key: string): Effect.Effect<T | undefined>;
  /**
   * Store an output under the given (already-canonical) key, returning the key.
   * The key is used verbatim; callers must {@link sanitizeKey} first.
   */
  set(id: string, output: Output): Effect.Effect<string>;
  exports?: Effect.Effect<Record<string, any>>;
  serve?<Req = never>(
    handler: HttpEffect<Req>,
    options?: { shape?: Record<string, unknown> },
  ): Effect.Effect<void, never, Req>;
  /**
   * Serve even when the impl shape has no `fetch` handler and no RPC
   * methods. Set by runtimes whose served handler carries routes of its
   * own — e.g. a runtime that routes Durable Object calls itself, so a
   * worker that only hosts Durable Objects still serves. An Effect when the
   * answer comes from configuration the runtime reads as it starts.
   */
  alwaysServe?: boolean | Effect.Effect<boolean>;
  shape?: () => Record<string, unknown>;
  /** additional services to provide to the plan  */
  planServices?: Layer.Layer<any>;
  /**
   * Services the host provides its init in every phase, built over the
   * instance (e.g. a Cloudflare Worker's `WebhookHost`), so user code
   * doesn't provide them itself.
   */
  hostServices?: Layer.Layer<any, never, any>;
  /**
   * Telemetry exporter Layer registered during init via
   * `Telemetry.layer(...)` / `Telemetry.layerOtlp(...)` (see Telemetry.ts).
   * The runtime bridges build it into every event's request scope,
   * overriding the env-driven default.
   */
  telemetry?: Layer.Layer<never, any, any>;
  /**
   * Set during init by providing the `Workers.InputGate` Layer
   * (`alchemy/Workers`): the Durable Object bridge gives each instance an
   * input gate.
   */
  inputGate?: boolean;
  /**
   * Mint an OIDC ID token for `audience`, signed by the host's platform
   * (a Fly Machine's `/.fly/api`, a Cloudflare Worker's `oidc_token`
   * binding). Present only on hosts whose platform issues them. Bindings
   * exchange it with a cloud's STS instead of holding a key Alchemy created.
   */
  oidcToken?: (audience: string) => Effect.Effect<Redacted.Redacted<string>, OidcTokenError>;
  /**
   * Deploy-time: have the host issue OIDC tokens for an audience, and
   * return the issuer and subject those tokens carry, so a binding can
   * trust this host alone. Present on hosts whose platform fixes each
   * audience at deploy (a Cloudflare Worker's `oidc_token` binding); at
   * runtime, {@link oidcToken} mints them. `undefined` when the host can't
   * issue tokens in this run (`alchemy dev`), so the binding falls back to
   * a key.
   */
  oidcAudience?: (request: OidcAudienceRequest) => Effect.Effect<OidcIdentity | undefined>;
}

/** An audience a binding asks its host to issue OIDC tokens for. */
export interface OidcAudienceRequest {
  /** Keys the declaration on the host, e.g. `"AWS"`: one per cloud. */
  readonly name: string;
  /** The `aud` of every token, e.g. `"sts.amazonaws.com"`. */
  readonly audience: string | Output<string>;
  /**
   * The JWS algorithm that signs the tokens, for verifiers that accept only
   * one (Microsoft Entra ID takes RS256).
   * @default the platform's default
   */
  readonly alg?: "ES256" | "RS256";
}

/** Who a host's OIDC tokens say signed and sent them. */
export interface OidcIdentity {
  /** The `iss` of the host's tokens: the URL a cloud's trust names. */
  readonly issuer: Output<string>;
  /** The `sub` of the host's tokens: this host and no other. */
  readonly subject: Output<string>;
}

/** The host's platform did not issue an OIDC token. */
export class OidcTokenError extends Data.TaggedError("OidcTokenError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/**
 * Keys a Platform's Init captured through {@link BaseRuntimeContext.set}
 * (`yield* Config.x(...)`, `yield* output`). `Platform.make` attaches the
 * runtime context to the resource and merges these values into its
 * `props.env`.
 */
export const capturedEnvKeys = (resource: unknown): string[] => {
  const ctx = (resource as { RuntimeContext?: Partial<BaseRuntimeContext> })?.RuntimeContext;
  return ctx?.env ? Object.keys(ctx.env) : [];
};

/**
 * Canonicalize a logical key into a key that is safe to use as the name of an
 * environment variable / binding (`[a-zA-Z][a-zA-Z0-9_]*`).
 *
 * `RuntimeContext.set`/`get` are dumb key/value stores: they read and write the
 * key **verbatim**. It is the *caller's* responsibility to hand them a
 * canonical key, since the caller is the one that knows the logical key may
 * contain `.`/`-` (e.g. a dotted config name from `Platform`, or an
 * `Output.toString()` like `"QueueSinkQueue.queueUrl"`). Callers run the key
 * through this before calling `set`/`get` so both sides agree.
 */
export const sanitizeKey = (key: string): string => key.replaceAll(/[^a-zA-Z0-9]/g, "_");

/**
 * The wire format `RuntimeContext.set`/`get` use to carry a `Redacted` value
 * through an environment variable. `JSON.stringify(Redacted)` emits the
 * literal string `"<redacted>"` and loses the value, so secrets are
 * serialized as this marker and the runtime `get` path rebuilds the wrapper.
 */
export interface RedactedMarker {
  readonly _tag: "Redacted";
  readonly value: unknown;
}

/**
 * Detect the (already JSON-parsed) {@link RedactedMarker} shape. After
 * `JSON.parse` the marker is a plain object — `Redacted.isRedacted` is
 * always `false` on it — so detection is structural.
 */
export const isRedactedMarker = (value: unknown): value is RedactedMarker =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  (value as { _tag?: unknown })._tag === "Redacted" &&
  "value" in value &&
  Object.keys(value).length === 2;

/**
 * Returns true when {@link unpackEnvValue}'s `JSON.parse` would reinterpret
 * the raw string as something other than itself — a number (`"123"`), a
 * boolean, `null`, or a JSON document. Such strings must stay
 * `JSON.stringify`-packed; everything else round-trips verbatim through the
 * parse-failure fallback.
 */
const parsesAsJson = (value: string): boolean => {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
};

/**
 * Serialize a binding value for an env var: `Redacted` values are packed as
 * a {@link RedactedMarker}, non-string values as JSON.
 *
 * A plain string is stored **verbatim** whenever `JSON.parse` would reject
 * it — which is almost every real-world string (names, URLs, ids). Packing
 * those too would put `"my-queue"` (quote characters included) on the wire,
 * where anything that consumes the raw binding without going through
 * {@link unpackEnvValue} — the Cloudflare dashboard, a hand-written env
 * read, a queue-name comparison against `MessageBatch.queue` — sees the
 * quoted form and mismatches (#1243). Only ambiguous strings (`"123"`,
 * `"null"`, JSON documents) keep the pack so the read side can't
 * reinterpret them.
 */
export const packEnvValue = (value: unknown): string =>
  Redacted.isRedacted(value)
    ? JSON.stringify({
        _tag: "Redacted",
        value: Redacted.value(value),
      } satisfies RedactedMarker)
    : typeof value === "string" && !parsesAsJson(value)
      ? value
      : JSON.stringify(value);

/**
 * The string a deployed process reads for a value in a user's `env` prop: a
 * string as-is (`""` included), a `Redacted` unwrapped, anything else as
 * JSON. `undefined` and `null` mean unset.
 *
 * Every host writes `env` through this, so `process.env` and `Config` read
 * the same string on all of them. A string the runtime context packed when
 * it bound a value is already an env string, so it passes through unchanged.
 */
export const envString = (value: unknown): string | undefined => {
  const plain = reveal(value);
  if (plain === undefined || plain === null) return undefined;
  return typeof plain === "string" ? plain : JSON.stringify(plain);
};

/** {@link envString} over a whole `env` record, dropping unset entries. */
export const envStrings = (env: Record<string, unknown> | undefined): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env ?? {}).flatMap(([key, value]) => {
      const text = envString(value);
      return text === undefined ? [] : [[key, text]];
    }),
  );

/**
 * {@link envStrings}, split into the plain values and the secrets, for a
 * host whose platform keeps secrets apart (a secret store, a secure env
 * var). A secret is a value still wrapped in `Redacted`: the runtime
 * context keeps a bound secret's wrapper on the outside, so no host needs to
 * look inside a string to find one.
 */
export const splitEnvStrings = (env: Record<string, unknown> | undefined) => {
  const plain: Record<string, string> = {};
  const secrets: Record<string, Redacted.Redacted<string>> = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    const text = envString(value);
    if (text === undefined) continue;
    if (Redacted.isRedacted(value)) secrets[key] = Redacted.make(text);
    else plain[key] = text;
  }
  return { plain, secrets };
};

/**
 * Like {@link packEnvValue}, but a `Redacted` input keeps its `Redacted`
 * wrapper on the *outside* of the packed string, so deploy-time code can
 * route secrets through a dedicated channel (Cloudflare `secret_text`,
 * Secrets Store) instead of leaking them as plain env vars. The inner
 * payload still carries the marker for the runtime `get` accessor.
 */
export const packEnvValueKeepRedacted = (value: unknown): string | Redacted.Redacted<string> =>
  Redacted.isRedacted(value) ? value.pipe(packEnvValue, Redacted.make) : packEnvValue(value);

// Only JSON's four whitespace characters may precede a valid JSON value.
const possibleJson = /^[\x20\t\r\n]*["{[0-9tfn-]/;

/**
 * Parse an env-var string produced by {@link packEnvValue} back into its
 * value: rebuild `Redacted` from the marker, return other JSON values
 * as-is, and fall back to the raw string for non-JSON input (a verbatim
 * string from `packEnvValue`, or an env var the user set directly).
 * `undefined` passes through.
 *
 * Only call this on a key Alchemy wrote with {@link packEnvValue}, read from
 * the raw environment (`process.env[key]` / the platform env object): a string
 * someone else set may parse as JSON and come back changed (`"false"` →
 * `false`), and `Config` reads have already unwrapped the marker. `Config`
 * reads use {@link unwrapRedactedMarker} instead.
 */
export const unpackEnvValue = <T>(raw: string | undefined): T | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw === "string" && !possibleJson.test(raw)) {
    return raw as unknown as T;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRedactedMarker(parsed)) {
      return Redacted.make(parsed.value) as unknown as T;
    }
    return parsed as T;
  } catch {
    return raw as unknown as T; // assume it's just a string
  }
};

/**
 * The process environment as a `ConfigProvider`, read when it is first loaded.
 * Build one per read so a variable a bootstrap set a moment ago (a secret
 * loader filling the environment) is seen.
 */
export const processEnvProvider = (): ConfigProvider.ConfigProvider =>
  ConfigProvider.fromEnv({ preserveEmptyStrings: true });

/**
 * Read a value Alchemy bound with {@link packEnvValue} from the process
 * environment, typed as it was bound: a `Redacted` comes back `Redacted`, a
 * number or record as itself. `undefined` when the variable is unset.
 *
 * It reads the raw environment through {@link processEnvProvider}, not the
 * ambient provider: the runtime's provider has already unwrapped the
 * `Redacted` marker by the time `Config` sees a value. A platform whose
 * environment can only be read by name passes its own raw `provider`.
 */
export const readEnvValue = <T>(
  key: string,
  provider: ConfigProvider.ConfigProvider = processEnvProvider(),
): Effect.Effect<T | undefined> =>
  provider.load([key]).pipe(
    Effect.map((node) => unpackEnvValue<T>(node?.value)),
    Effect.orElseSucceed(() => undefined),
  );

/**
 * If `raw` is a `{"_tag":"Redacted","value":...}` marker, return its value as
 * a string; otherwise return `raw` unchanged, even when it parses as JSON.
 *
 * `Config` reads use this (through `runtimeConfigProvider`): the marker is the
 * only encoding Alchemy puts on a value a `Config` reads. Any other string was
 * set by someone else (a Worker `env` entry, a dashboard, the host), so only
 * they know whether `"false"` meant a string (#2269, #2847, #3497).
 */
export const unwrapRedactedMarker = (raw: string): string => {
  if (!raw.startsWith("{")) {
    return raw;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRedactedMarker(parsed)) {
      return typeof parsed.value === "string" ? parsed.value : JSON.stringify(parsed.value);
    }
  } catch {
    // not JSON — a plain value
  }
  return raw;
};

/**
 * Context of the runtime environment.
 *
 * E.g. the context of a running Worker, Task, Process, Function
 */
export class RuntimeContext extends Context.Service<RuntimeContext, BaseRuntimeContext>()(
  "RuntimeContext",
) {
  static phantom = Layer.empty as Layer.Layer<RuntimeContext>;
}

export const CurrentRuntimeContext = Effect.serviceOption(RuntimeContext).pipe(
  Effect.map(Option.getOrUndefined),
);

/**
 * Read a variable from the process environment as the string it is, without
 * unpacking it. For facts about the running process (a Lambda's function
 * name), read outside the ambient `Config` so a deploy never records them as
 * values to bind. `undefined` when unset or empty.
 */
export const readEnvString = (
  key: string,
  provider: ConfigProvider.ConfigProvider = processEnvProvider(),
): Effect.Effect<string | undefined> =>
  provider.load([key]).pipe(
    Effect.map((node) => node?.value || undefined),
    Effect.orElseSucceed(() => undefined),
  );
