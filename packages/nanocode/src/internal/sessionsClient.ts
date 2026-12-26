import type { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Remote from "@distilled.cloud/nanocode";
import * as Output from "alchemy/Output";
import { escapeKey, type RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";
import type { App } from "nanocode-ts/cloudflare";
import { ConfigurationError } from "../ConfigurationError.ts";
import type { AuthorizationError } from "../Errors.ts";
import { retryStart, retryTransient } from "./retry.ts";

/** The runner's read-only principals may only send these: GETs that open no socket. */
const reads = [
  "getSessionMetrics",
  "getTurn",
  "listEvents",
  "streamEvents",
  "listFiles",
  "getFile",
  "getBlob",
  "listHands",
  "listSubagents",
  "getSubagent",
  "listSubagentEvents",
] as const;
export type ReadOperations = Pick<typeof Remote, (typeof reads)[number]>;
export const readOperations: ReadOperations = Struct.pick(Remote, reads);

const writes = [
  "warmSession",
  "createTurn",
  "streamTurn",
  "cancelTurn",
  "askSideQuestion",
  "uploadFile",
  "createHandToken",
  "sendSubagentMessage",
  "askSubagentSideQuestion",
  "setSubagentBudget",
  "interruptSubagent",
  "closeSubagent",
] as const;
export type WriteOperations = Pick<typeof Remote, (typeof writes)[number]>;
export const writeOperations: WriteOperations = Struct.pick(Remote, writes);

type Requirements = Remote.NanocodeOpContext;
type Operation = (
  input: never,
) => Effect.Effect<unknown, unknown, Requirements> | Stream.Stream<unknown, unknown, Requirements>;

/** Each operation with its inputs, outputs and typed errors, plus `E`, callable only in a deployed host. */
export type Bound<Operations, E = never> = {
  readonly [K in keyof Operations]: Operations[K] extends (
    input: infer I,
  ) => Stream.Stream<infer A, infer Err, Requirements>
    ? (input: I) => Stream.Stream<A, Err | E | Remote.ConfigError, RuntimeContext>
    : Operations[K] extends (input: infer I) => Effect.Effect<infer A, infer Err, Requirements>
      ? (input: I) => Effect.Effect<A, Err | E | Remote.ConfigError, RuntimeContext>
      : never;
};

/** Sends a Distilled call with the credential it reads when the call runs. */
export type Transport<E> = <A, Err>(
  call: Effect.Effect<A, Err, Requirements>,
) => Effect.Effect<A, Err | E | Remote.ConfigError, RuntimeContext>;

/** Runs a streaming Distilled call with the credential it reads when the stream starts. */
export type StreamTransport<E> = <A, Err>(
  call: Stream.Stream<A, Err, Requirements>,
) => Stream.Stream<A, Err | E | Remote.ConfigError, RuntimeContext>;

/** Where a client sends its requests: a service binding or the runner's public URL. */
export interface Endpoint {
  readonly baseUrl: Effect.Effect<string, Remote.ConfigError>;
  readonly fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

/** Attach to a hand with the token `createHandToken` minted for it, not the caller's bearer. */
export interface AttachHand {
  readonly session: string;
  readonly name?: string;
  readonly token: Redacted.Redacted<string>;
}

export const http = HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));

/** A Worker's service binding as a `fetch`. Redirects come back to the caller unfollowed. */
export const bindingFetch =
  (env: Record<string, unknown>, name: string) =>
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const binding = env[name] as App.PrivateBinding | undefined;
    if (!binding) throw new Error("Missing service binding " + name);
    return binding.fetch(new Request(input, { ...init, redirect: "manual" }));
  };

/** A Distilled client for `endpoint` that reads `credential` on each call. */
export const connect = <E>(
  endpoint: Endpoint,
  credential: Effect.Effect<Redacted.Redacted<string> | undefined, E, RuntimeContext>,
  sending: typeof http = http,
) =>
  Effect.map(sending, (client) => {
    const fetch = endpoint.fetch as typeof globalThis.fetch;
    // `bind` resends reads itself and never resends a write.
    const once: Remote.Retry.Policy = { while: () => false };
    const services = (token: Redacted.Redacted<string> | undefined) =>
      Effect.flatMap(endpoint.baseUrl, (apiBaseUrl) =>
        Effect.map(
          Remote.check(token === undefined ? { apiBaseUrl } : { apiBaseUrl, token }),
          (checked) =>
            Context.make(Remote.Credentials, Effect.succeed(checked)).pipe(
              Context.add(HttpClient.HttpClient, client),
              Context.add(FetchHttpClient.Fetch, fetch),
              Context.add(Remote.Retry.Retry, once),
            ),
        ),
      );
    const call: Transport<E> = (operation) =>
      Effect.flatMap(credential, (token) =>
        Effect.flatMap(services(token), (context) => Effect.provideContext(operation, context)),
      );
    const stream: StreamTransport<E> = (operation) =>
      credential.pipe(
        Effect.flatMap((token) =>
          Effect.map(services(token), (context) => Stream.provideContext(operation, context)),
        ),
        Stream.unwrap,
      );
    return { call, stream };
  });

/**
 * Forward a hand's WebSocket upgrade over a service binding. Distilled leaves
 * the upgrade out, and Effect's fetch client refuses upgrades.
 */
const forwardHand =
  (fetch: Endpoint["fetch"]) =>
  ({ session, name, token }: AttachHand) => {
    const path = [session, "hands", ...(name === undefined ? [] : [name])];
    const request = HttpClientRequest.get(
      "https://runner/sessions/" + path.map(encodeURIComponent).join("/"),
    ).pipe(
      HttpClientRequest.setHeaders({ upgrade: "websocket", "nanocode-wire": "zstd-stream" }),
      HttpClientRequest.bearerToken(Redacted.value(token)),
    );
    return Effect.tryPromise({
      try: () => fetch(request.url, { headers: request.headers }),
      catch: (cause) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause }),
        }),
    });
  };

/** Bind every operation to `call`. Like the SDK's own client, resend only `reads` when the runner is busy. */
export const bind = <Operations extends Record<string, Operation>, E>(
  operations: Operations,
  call: Transport<E>,
  stream: StreamTransport<E>,
  reads: ReadonlyArray<string> = [],
) =>
  Object.fromEntries(
    Object.entries(operations).map(([name, operation]) => [
      name,
      (input: never) => {
        const sent = operation(input);
        if (Stream.isStream(sent))
          return reads.includes(name) ? retryStart(stream(sent)) : stream(sent);
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- generic over the operation table; Bound<Operations> types each method with its own errors
        return reads.includes(name) ? retryTransient(call(sent)) : call(sent);
      },
    ]),
  ) as unknown as Bound<Operations, E>;

/**
 * How a session binding authenticates: one token for every call, or an Effect
 * that resolves the current caller's token on each call.
 */
export type SessionsCredential =
  | Redacted.Redacted<string>
  | {
      readonly credential: Effect.Effect<
        Redacted.Redacted<string>,
        AuthorizationError,
        RuntimeContext
      >;
    };

/** What the host reads from its environment, which it has to tell from others. */
const bound = <A>(output: Output.Output<A, never>, what: string): Effect.Effect<Effect.Effect<A>> =>
  Output.isAnonymousBinding(output)
    ? Effect.die(
        new ConfigurationError({
          message: `Name a computed Nanocode ${what} with Output.named, so the host can tell it from others`,
        }),
      )
    : output.asEffect();

/** The credential as the host reads it: an Output is bound into the host's environment. */
const credentialOf = (
  token: SessionsCredential,
): Effect.Effect<Effect.Effect<Redacted.Redacted<string>, AuthorizationError, RuntimeContext>> => {
  if (Output.isOutput(token))
    return bound(token as unknown as Output.Output<Redacted.Redacted<string>, never>, "token");
  if ("credential" in token) return Effect.succeed(token.credential);
  const literal = Effect.succeed(token);
  return Effect.succeed(literal);
};

/**
 * The service binding a host Worker uses to reach this runner. That of a process
 * hosted there ends in `Process`, never in `_`.
 */
export const bindingName = (runner: Worker) =>
  "NanocodeRunner_" + escapeKey(runner.LogicalId) + "_";

/** Register the runner as a service binding of the host Worker. */
export const bindRunner = (host: Worker, runner: Worker) => {
  const name = bindingName(runner);
  return Output.claimTarget(
    host,
    name,
    runner.workerName,
    "Give the runners different logical IDs, or call them over their public URLs.",
  ).pipe(
    // Named after the binding: `host.bind` keeps one binding per name, and a
    // Cloudflare client of the same Worker has its own.
    Effect.andThen(
      host.bind`${runner}#binding#${name}`({
        bindings: [{ type: "service", name, service: runner.workerName }],
      }),
    ),
  );
};

/** Calls go to the runner over a service binding, so the runner needs no public URL. */
export const serviceBinding = Effect.fn(function* (
  env: Record<string, unknown>,
  runner: Worker,
  token: SessionsCredential,
) {
  const fetch = bindingFetch(env, bindingName(runner));
  const client = yield* connect(
    { baseUrl: Effect.succeed("https://runner"), fetch },
    yield* credentialOf(token),
  );
  return { ...client, attachHand: forwardHand(fetch) };
});

/** Calls go to the runner's public URL, from a host on any platform. */
export const publicUrl = Effect.fn(function* (runner: Worker, token: SessionsCredential) {
  const url = yield* bound(runner.url as Output.Output<string | undefined, never>, "runner");
  const baseUrl = Effect.flatMap(url, (value) =>
    value
      ? Effect.succeed(value)
      : Effect.fail(
          new Remote.ConfigError({
            message:
              "The Nanocode runner has no public URL. Set workersDev or a domain on the Agent.",
          }),
        ),
  );
  return yield* connect(
    { baseUrl, fetch: (input, init) => globalThis.fetch(input, init) },
    yield* credentialOf(token),
  );
});
