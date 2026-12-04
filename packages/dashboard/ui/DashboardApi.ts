// The dashboard API of src/internal/Router.ts, read over HTTP with the Schemas of
// src/internal/Schema.ts.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { assembleStagePayload } from "../src/internal/Sanitize.ts";
import {
  Health,
  Session,
  StageAnswer,
  StageRows,
  Stacks,
  Stages,
  type StagePayload,
} from "../src/internal/Schema.ts";
import { type StackBoxChanges, UiStateAnswer } from "../src/internal/UiStateSchema.ts";

/** A failed answer of the dashboard API, with what to do about it. */
export class ApiError extends Schema.TaggedError<ApiError>()("ApiError", {
  message: Schema.String,
}) {}

/** The router's `status` is the store's, and null when the store gave none. */
const ErrorBody = Schema.Struct({
  error: Schema.String,
  status: Schema.Number.pipe(Schema.NullOr, Schema.optional),
});
const readErrorBody = Schema.decodeUnknownOption(ErrorBody);

/** The text of a failed answer: the router's `error`, and the store's status when it gave one. */
function failure(status: number, body: Option.Option<unknown>) {
  const error = Option.flatMap(body, readErrorBody);
  if (Option.isNone(error)) {
    return `The dashboard API answered ${status}`;
  }
  const upstream = error.value.status;
  if (upstream === 401) {
    return "The state store refused the dashboard's token (401). Check the token secret's name.";
  }
  return `${error.value.error}${upstream === undefined || upstream === null ? "" : ` (${upstream})`}`;
}

/** A decoded answer, with its `ETag` when it has one. */
type Answer<A> = { readonly value: A; readonly etag: string | null };

/**
 * The answer of `path` as `schema` gives it. Any other answer fails with what to do about it. With
 * `known`, an earlier answer with an ETag, it asks only for a newer one: 304 gives `known` itself, not
 * decoded again.
 */
const getAnswer = <S extends Schema.ConstraintDecoder<unknown>>(
  client: HttpClient.HttpClient,
  path: string,
  schema: S,
  urlParams: Record<string, string>,
  known: Answer<S["Type"]> | undefined,
) =>
  Effect.gen(function* () {
    const response = yield* client.get(path, {
      urlParams,
      headers:
        known === undefined || known.etag === null
          ? { accept: "application/json" }
          : { accept: "application/json", "if-none-match": known.etag },
    });
    if (response.status === 304 && known !== undefined) {
      return known;
    }
    const json = (response.headers["content-type"] ?? "").startsWith("application/json");
    const body = json ? yield* Effect.option(response.json) : Option.none();
    if (response.status < 200 || response.status >= 300) {
      return yield* ApiError.make({ message: failure(response.status, body) });
    }
    if (Option.isNone(body)) {
      // Cloudflare Access answers with its login page when the session has ended.
      return yield* ApiError.make({
        message: json
          ? "The dashboard API answered with JSON that does not parse. Reload the page."
          : "The dashboard API answered with a page instead of JSON, such as the Cloudflare Access login page. Reload the page to sign in again.",
      });
    }
    const value = yield* Schema.decodeEffect(schema)(body.value).pipe(
      Effect.mapError(() =>
        ApiError.make({
          message:
            "The dashboard API answered with JSON of another shape. Reload the page, and deploy the dashboard again if it stays.",
        }),
      ),
    );
    return { value, etag: response.headers["etag"] ?? null };
  }).pipe(
    Effect.catchTag(["HttpClientError"], (error) =>
      Effect.fail(ApiError.make({ message: error.message })),
    ),
  );

const getJson = <S extends Schema.ConstraintDecoder<unknown>>(
  client: HttpClient.HttpClient,
  path: string,
  schema: S,
  urlParams: Record<string, string> = {},
) => Effect.map(getAnswer(client, path, schema, urlParams, undefined), ({ value }) => value);

/** Puts `body` as JSON at `path`. Any answer but a success fails. */
const putJson = (
  client: HttpClient.HttpClient,
  path: string,
  body: unknown,
  urlParams: Record<string, string> = {},
) =>
  client
    .put(path, { urlParams, body: HttpBody.text(JSON.stringify(body), "application/json") })
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.asVoid,
      Effect.catchTag(["HttpClientError"], (error) =>
        Effect.fail(ApiError.make({ message: error.message })),
      ),
    );

/** Asks for `path` with the last answer of these `urlParams` in `answers`, and keeps the new one. */
const getRemembered = <S extends Schema.ConstraintDecoder<unknown>>(
  client: HttpClient.HttpClient,
  answers: Map<string, Answer<S["Type"]>>,
  path: string,
  schema: S,
  urlParams: Record<string, string>,
) => {
  const key = JSON.stringify(urlParams);
  return getAnswer(client, path, schema, urlParams, answers.get(key)).pipe(
    Effect.tap((answer) => Effect.sync(() => answers.set(key, answer))),
  );
};

export class DashboardApi extends Context.Service<
  DashboardApi,
  {
    readonly session: Effect.Effect<typeof Session.Type, ApiError>;
    readonly health: Effect.Effect<typeof Health.Type, ApiError>;
    readonly stacks: Effect.Effect<typeof Stacks.Type, ApiError>;
    readonly stages: (stack: string) => Effect.Effect<typeof Stages.Type, ApiError>;
    /**
     * A whole stage: one request for a small stage, else one more for each batch of its rows. Each
     * request asks only for a newer answer than the last one, and `changed` is false when no answer
     * was newer than the ones of the stage that this API gave last.
     */
    readonly stage: (
      stack: string,
      stage: string,
    ) => Effect.Effect<{ payload: StagePayload; changed: boolean }, ApiError>;
    /** The UI state on the server. */
    readonly uiState: Effect.Effect<UiStateAnswer, ApiError>;
    readonly putBoxes: (stack: string, changes: StackBoxChanges) => Effect.Effect<void, ApiError>;
    /** Replaces one part of the person's state with `value`. */
    readonly putPersonal: (part: string, value: unknown) => Effect.Effect<void, ApiError>;
  }
>()("alchemy-dashboard/DashboardApi") {
  static readonly layerHttp = Layer.effect(
    DashboardApi,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      // The last answers, by their query parameters, and the stage they gave, by its ETags.
      const firsts = new Map<string, Answer<typeof StageAnswer.Type>>();
      const batches = new Map<string, Answer<typeof StageRows.Type>>();
      const stages = new Map<string, { etags: string; payload: StagePayload }>();
      return DashboardApi.of({
        session: getJson(client, "/api/session", Session),
        health: getJson(client, "/api/health", Health),
        stacks: getJson(client, "/api/stacks", Stacks),
        stages: (stack) => getJson(client, "/api/stages", Stages, { stack }),
        uiState: getJson(client, "/api/ui-state", UiStateAnswer),
        putBoxes: (stack, changes) => putJson(client, "/api/ui-state/boxes", changes, { stack }),
        putPersonal: (part, value) =>
          putJson(client, `/api/ui-state/personal/${encodeURIComponent(part)}`, value),
        stage: (stack, stage) =>
          Effect.gen(function* () {
            const first = yield* getRemembered(client, firsts, "/api/stage", StageAnswer, {
              stack,
              stage,
            });
            const etags = [first.etag];
            const rows = first.value.complete ? [] : [...first.value.rows];
            for (let after = first.value.complete ? null : first.value.nextAfter; after !== null;) {
              // The type stops the loop's narrowing of `after` from reading this assignment's own type.
              const batch: Answer<typeof StageRows.Type> = yield* getRemembered(
                client,
                batches,
                "/api/stage/rows",
                StageRows,
                { stack, stage, after },
              );
              etags.push(batch.etag);
              rows.push(...batch.value.rows);
              after = batch.value.nextAfter;
            }
            const key = JSON.stringify([stack, stage]);
            const last = stages.get(key);
            const joined = etags.includes(null) ? null : etags.join(" ");
            if (last !== undefined && last.etags === joined) {
              return { payload: last.payload, changed: false };
            }
            const payload = first.value.complete
              ? first.value
              : assembleStagePayload({
                  stack,
                  stage,
                  rows,
                  outputUrls: first.value.outputUrls,
                });
            if (joined !== null) {
              stages.set(key, { etags: joined, payload });
            }
            return { payload, changed: true };
          }),
      });
    }),
  );
}
