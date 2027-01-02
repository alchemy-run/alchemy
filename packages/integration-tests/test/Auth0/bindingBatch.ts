import * as Auth0 from "@alchemy.run/auth0";
import { Auth0Auth } from "@alchemy.run/auth0/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/auth0/Credentials";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { ERROR_CLAIM, RESULT_CLAIM, SCENARIO_KEY } from "./fixtures/scenario.ts";

/**
 * Test side of the batch binding tests (see `fixtures/scenario.ts`): one
 * Machine to Machine application per scenario, an API to request tokens
 * for, and the token request that runs a scenario and reads its result.
 */

/**
 * A batch's whole life in one `beforeAll`: deploy the stack, run the
 * scenarios, destroy it. The hook holds {@link batchExclusive}, so the
 * batch's applications and its Action exist only while it holds the
 * tenant's credentials-exchange trigger and an applications permit. The
 * tests assert on what `run` returned; `afterAll` destroys again in case
 * the hook failed half-way.
 */
export const runBatch = <Out, A, E1, R1, E2, R2, E3, R3>(
  deploy: Effect.Effect<Out, E1, R1>,
  run: (out: Out) => Effect.Effect<A, E2, R2>,
  destroy: Effect.Effect<unknown, E3, R3>,
) =>
  Effect.gen(function* () {
    // A failed deploy or run still destroys before the hook lets go of its
    // applications permit, so the next batch has room for its own.
    const { out, result } = yield* Effect.gen(function* () {
      const out = yield* deploy;
      return { out, result: yield* run(out) };
    }).pipe(Effect.onError(() => Effect.ignore(destroy)));
    yield* destroy;
    return { out, ...result };
  });

/**
 * One application per scenario, granted a token for one API. Each counts
 * against `auth0Applications` (with the host's own identity application):
 * keep a batch to one or two scenarios.
 */
export const scenarioApplications = <const Names extends ReadonlyArray<string>>(
  prefix: string,
  names: Names,
) =>
  Effect.gen(function* () {
    const api = yield* Auth0.ResourceServer(`${prefix}Api`, {
      scopes: [{ value: "run:scenario" }],
    });
    const apps = {} as Record<Names[number], ScenarioClient>;
    for (const name of names as ReadonlyArray<Names[number]>) {
      const client = yield* Auth0.Client(`${prefix}${name}`, {
        appType: "non_interactive",
        grantTypes: ["client_credentials"],
        metadata: { [SCENARIO_KEY]: name },
      });
      yield* Auth0.ClientGrant(`${prefix}${name}Grant`, {
        clientId: client.clientId,
        audience: api.identifier,
        scope: ["run:scenario"],
      });
      apps[name] = client;
    }
    return { api, apps };
  });

type ScenarioClient = Effect.Success<ReturnType<typeof Auth0.Client>>;

export class TokenRequestFailed extends Data.TaggedError("TokenRequestFailed")<{
  readonly status: number;
}> {}

/** What one scenario run reported: its result, or the error it failed with. */
export interface ScenarioRun {
  readonly result?: Record<string, unknown>;
  readonly error?: string;
}

/**
 * Mint a client-credentials token for a scenario's application and read
 * what the Action reported. Only the claims are read, never kept; the
 * tenant domain is masked out of an error.
 */
const runOnce = (input: {
  domain: string;
  clientId: string;
  clientSecret: Redacted.Redacted<string> | undefined;
  audience: string;
  /** More parameters for the token request's body; the Action reads them as `event.request.body`. */
  body?: Record<string, string>;
}) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(`https://${input.domain}/oauth/token`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          grant_type: "client_credentials",
          client_id: input.clientId,
          client_secret: input.clientSecret ? Redacted.value(input.clientSecret) : "",
          audience: input.audience,
          ...input.body,
        }),
      ),
    );
    if (response.status !== 200) {
      return yield* new TokenRequestFailed({ status: response.status });
    }
    const body = (yield* response.json) as { access_token: string };
    const claims = yield* Effect.sync(
      () =>
        JSON.parse(
          Buffer.from(body.access_token.split(".")[1] ?? "", "base64url").toString("utf8"),
        ) as Record<string, unknown>,
    );
    const result = claims[RESULT_CLAIM];
    const error = claims[ERROR_CLAIM];
    return {
      ...(typeof result === "string" ? { result: JSON.parse(result) } : {}),
      ...(typeof error === "string" ? { error: error.split(input.domain).join("<domain>") } : {}),
    } as ScenarioRun;
  }).pipe(Effect.provide(FetchHttpClient.layer));

/**
 * Run a scenario, retrying until the deployed Action reports (a new
 * deployment takes a few seconds to run on every token). Each attempt
 * mints one token, so attempts stay few.
 */
export const runScenario = (input: Parameters<typeof runOnce>[0]) =>
  runOnce(input).pipe(
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 4 }),
    Effect.repeat({
      schedule: Schedule.spaced("4 seconds"),
      until: (run) => run.result !== undefined || run.error !== undefined,
      times: 10,
    }),
  );

/**
 * Out-of-band Management API calls, with the credentials the providers use,
 * retried while the tenant's global rate limit answers 429.
 */
export const distilled = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
    Effect.provide(
      fromAuthProvider().pipe(
        Layer.provide(Auth0Auth),
        Layer.provide(ProfileStoreLive),
        Layer.provide(CredentialsStoreLive),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
  );
