import type { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Remote from "@distilled.cloud/nanocode";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { sanitizeKey } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Record from "effect/Record";
import type * as Redacted from "effect/Redacted";
import type { App } from "nanocode-ts/cloudflare";

/** The runner's read-only principals may only send these: GETs that open no socket. */
export const readOperations = {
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

export const writeOperations = {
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

/** Each operation with its inputs, outputs and typed errors, callable only in a deployed host. */
export type Bound<Operations> = {
  readonly [K in keyof Operations]: Operations[K] extends (
    input: infer I,
  ) => Effect.Effect<infer A, infer E, Requirements>
    ? (input: I) => Effect.Effect<A, E, RuntimeContext>
    : never;
};

type Transport = <A, E>(
  call: Effect.Effect<A, E, Requirements>,
) => Effect.Effect<A, E | Remote.NanocodeProtocolError>;

export const bind = <Operations extends Record<string, Operation>>(
  operations: Operations,
  transport: Transport,
) =>
  Record.map(
    operations,
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- generic over the operation table; Bound<Operations> types each method with its own errors
    (operation) => (input: never) => transport(operation(input)),
  ) as unknown as Bound<Operations>;

/** The token as the host reads it: an Output is bound into the host's environment. */
const credentialOf = (
  token: Redacted.Redacted<string>,
): Effect.Effect<Effect.Effect<Redacted.Redacted<string>>> =>
  Output.isOutput(token)
    ? (token as unknown as Output.Output<Redacted.Redacted<string>, never>).asEffect()
    : Effect.succeed(token).pipe(Effect.succeed);

const http = HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));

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
  token: Redacted.Redacted<string>,
) {
  const name = bindingName(runner);
  const credential = yield* credentialOf(token);
  const client = yield* http;
  const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const binding = env[name] as App.PrivateBinding | undefined;
    if (!binding) throw new Error("Missing service binding " + name);
    return binding.fetch(new Request(input, { ...init, redirect: "manual" }));
  };
  return ((call) =>
    Effect.flatMap(credential, (value) =>
      call.pipe(
        Effect.provideService(
          Remote.Credentials,
          Effect.succeed({ baseUrl: "https://runner", token: value }),
        ),
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provideService(FetchHttpClient.Fetch, fetch as typeof globalThis.fetch),
      ),
    )) satisfies Transport;
});

/** Calls go to the runner's public URL, from a host on any platform. */
export const publicUrl = Effect.fn(function* (runner: Worker, token: Redacted.Redacted<string>) {
  const url = yield* (runner.url as Output.Output<string | undefined, never>).asEffect();
  const credential = yield* credentialOf(token);
  const client = yield* http;
  return ((call) =>
    Effect.gen(function* () {
      const baseUrl = yield* url;
      if (!baseUrl)
        return yield* new Remote.NanocodeProtocolError({
          cause: "The Nanocode runner has no public URL. Set workersDev or a domain on the Agent.",
        });
      const value = yield* credential;
      return yield* call.pipe(
        Effect.provideService(Remote.Credentials, Effect.succeed({ baseUrl, token: value })),
        Effect.provideService(HttpClient.HttpClient, client),
      );
    })) satisfies Transport;
});
