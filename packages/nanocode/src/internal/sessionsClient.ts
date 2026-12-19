import type { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Remote from "@distilled.cloud/nanocode";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { sanitizeKey } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import type * as Redacted from "effect/Redacted";
import type { App } from "nanocode-ts/cloudflare";
import type { AuthorizationError } from "../Errors.ts";
import { retryTransient } from "./retry.ts";

/** The runner's read-only principals may only send these: GETs that open no socket. */
export type ReadOperations = Pick<
  typeof Remote,
  | "getSession"
  | "getTurn"
  | "listEvents"
  | "streamEvents"
  | "listFiles"
  | "getFile"
  | "getBlob"
  | "listHands"
  | "listSubagents"
  | "getSubagent"
  | "listSubagentEvents"
>;

export type WriteOperations = Pick<
  typeof Remote,
  | "warmSession"
  | "createTurn"
  | "streamTurn"
  | "cancelTurn"
  | "askSideQuestion"
  | "uploadFile"
  | "createHand"
  | "sendSubagentMessage"
  | "askSubagentSideQuestion"
  | "setSubagentBudget"
  | "interruptSubagent"
  | "closeSubagent"
>;

export const readOperations: ReadOperations = {
  getSession: Remote.getSession,
  getTurn: Remote.getTurn,
  listEvents: Remote.listEvents,
  streamEvents: Remote.streamEvents,
  listFiles: Remote.listFiles,
  getFile: Remote.getFile,
  getBlob: Remote.getBlob,
  listHands: Remote.listHands,
  listSubagents: Remote.listSubagents,
  getSubagent: Remote.getSubagent,
  listSubagentEvents: Remote.listSubagentEvents,
};

export const writeOperations: WriteOperations = {
  warmSession: Remote.warmSession,
  createTurn: Remote.createTurn,
  streamTurn: Remote.streamTurn,
  cancelTurn: Remote.cancelTurn,
  askSideQuestion: Remote.askSideQuestion,
  uploadFile: Remote.uploadFile,
  createHand: Remote.createHand,
  sendSubagentMessage: Remote.sendSubagentMessage,
  askSubagentSideQuestion: Remote.askSubagentSideQuestion,
  setSubagentBudget: Remote.setSubagentBudget,
  interruptSubagent: Remote.interruptSubagent,
  closeSubagent: Remote.closeSubagent,
};

type Requirements = Remote.Credentials | HttpClient.HttpClient;
type Operation = (input: never) => Effect.Effect<unknown, unknown, Requirements>;

/** Each operation with its inputs, outputs and typed errors, plus `E`, callable only in a deployed host. */
export type Bound<Operations, E = never> = {
  readonly [K in keyof Operations]: Operations[K] extends (
    input: infer I,
  ) => Effect.Effect<infer A, infer Err, Requirements>
    ? (input: I) => Effect.Effect<A, Err | E, RuntimeContext>
    : never;
};

/** Sends a Distilled call with the credential it reads when the call runs. */
export type Transport<E> = <A, Err>(
  call: Effect.Effect<A, Err, Requirements>,
) => Effect.Effect<A, Err | E | Remote.NanocodeProtocolError, RuntimeContext>;

/** Where a client sends its requests: a service binding or the runner's public URL. */
export interface Endpoint {
  readonly baseUrl: Effect.Effect<string, Remote.NanocodeProtocolError>;
  readonly fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

/** Attach to a hand with the token `createHand` minted for it, not the caller's bearer. */
export interface AttachHand {
  readonly session: string;
  readonly name?: string;
  readonly token: Redacted.Redacted<string>;
}

const http = HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));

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
) =>
  Effect.map(http, (client) => {
    const as =
      (token: Redacted.Redacted<string> | undefined) =>
      <A, Err, R>(call: Effect.Effect<A, Err, R>) =>
        Effect.flatMap(endpoint.baseUrl, (baseUrl) =>
          call.pipe(
            Effect.provideService(Remote.Credentials, Effect.succeed({ baseUrl, token })),
            Effect.provideService(HttpClient.HttpClient, client),
            Effect.provideService(FetchHttpClient.Fetch, endpoint.fetch as typeof globalThis.fetch),
          ),
        );
    const call: Transport<E> = (operation) =>
      Effect.flatMap(credential, (token) => as(token)(operation));
    // Distilled leaves the upgraded socket to the caller: the raw response carries it.
    const attachHand = ({ token, ...hand }: AttachHand) =>
      as(token)(
        Remote.attachHand(hand, (request) =>
          Effect.tryPromise({
            try: () => endpoint.fetch(request),
            catch: (cause) => new Remote.NanocodeProtocolError({ cause }),
          }),
        ),
      );
    return { call, attachHand };
  });

/** Bind every operation to `call`. Like the SDK's own client, resend only `reads` when the runner is busy. */
export const bind = <Operations extends Record<string, Operation>, E>(
  operations: Operations,
  call: Transport<E>,
  reads: ReadonlyArray<string> = [],
) =>
  Object.fromEntries(
    Object.entries(operations).map(([name, operation]) => [
      name,
      (input: never) =>
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- generic over the operation table; Bound<Operations> types each method with its own errors
        reads.includes(name) ? retryTransient(call(operation(input))) : call(operation(input)),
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

/** The credential as the host reads it: an Output is bound into the host's environment. */
const credentialOf = (
  token: SessionsCredential,
): Effect.Effect<Effect.Effect<Redacted.Redacted<string>, AuthorizationError, RuntimeContext>> => {
  if (Output.isOutput(token))
    return (token as unknown as Output.Output<Redacted.Redacted<string>, never>).asEffect();
  if ("credential" in token) return Effect.succeed(token.credential);
  const literal = Effect.succeed(token);
  return Effect.succeed(literal);
};

/** The service binding a host Worker uses to reach this runner. */
export const bindingName = (runner: Worker) => sanitizeKey("Nanocode" + runner.LogicalId);

/** Register the runner as a service binding of the host Worker. */
export const bindRunner = (host: Worker, runner: Worker) =>
  host.bind`${runner}`({
    bindings: [{ type: "service", name: bindingName(runner), service: runner.workerName }],
  });

/** Calls go to the runner over a service binding, so the runner needs no public URL. */
export const serviceBinding = Effect.fn(function* (
  env: Record<string, unknown>,
  runner: Worker,
  token: SessionsCredential,
) {
  return yield* connect(
    { baseUrl: Effect.succeed("https://runner"), fetch: bindingFetch(env, bindingName(runner)) },
    yield* credentialOf(token),
  );
});

/** Calls go to the runner's public URL, from a host on any platform. */
export const publicUrl = Effect.fn(function* (runner: Worker, token: SessionsCredential) {
  const url = yield* (runner.url as Output.Output<string | undefined, never>).asEffect();
  const baseUrl = Effect.flatMap(url, (value) =>
    value
      ? Effect.succeed(value)
      : Effect.fail(
          new Remote.NanocodeProtocolError({
            cause:
              "The Nanocode runner has no public URL. Set workersDev or a domain on the Agent.",
          }),
        ),
  );
  return yield* connect(
    { baseUrl, fetch: (input, init) => globalThis.fetch(input, init) },
    yield* credentialOf(token),
  );
});
