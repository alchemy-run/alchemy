/**
 * SurrealQL over HTTP on a cluster's own hostname: `POST /sql` with a token
 * minted for one lifecycle operation, and `POST /rpc` to check a sign-in.
 *
 * These requests go to a cluster the stack deployed, not to the SurrealDB
 * Cloud API, which is reached through distilled. `@distilled.cloud/surrealdb`
 * cannot back them: its `createSql` returns no result, selects the database
 * with headers SurrealDB 2 and later ignore, and has no `/rpc`.
 */
import { quoteIdentifier } from "@alchemy.run/sql/Migrations";
import * as cloud from "@distilled.cloud/surrealdb-cloud";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type { ClusterRef } from "../Cluster.ts";

/** A statement answered `ERR`. `/sql` still answers 200, so the status says nothing. */
export class StatementFailed extends Data.TaggedError("Surrealdb.StatementFailed")<{
  readonly message: string;
  /** SurrealDB's error kind, e.g. `AlreadyExists`, `NotFound`, `NotAllowed`. */
  readonly kind: string;
  /** Its finer kind, e.g. `TransactionConflict`. */
  readonly detail?: string | undefined;
}> {}

/** The request itself failed: a parse error (400), a refused token (401), or no answer. */
export class RequestFailed extends Data.TaggedError("Surrealdb.RequestFailed")<{
  readonly message: string;
  readonly status?: number;
  readonly cause?: unknown;
}> {}

const Entry = Schema.Union([
  Schema.Struct({ status: Schema.Literal("OK"), result: Schema.Unknown }),
  Schema.Struct({
    status: Schema.Literal("ERR"),
    result: Schema.String,
    kind: Schema.String,
    details: Schema.Struct({ kind: Schema.String }).pipe(Schema.NullOr, Schema.optional),
  }),
]);

/** A cluster, opened as its owner. */
export interface Session {
  /** `https://<hostname>`. */
  readonly url: string;
  readonly token: Redacted.Redacted<string>;
  /**
   * Selecting a namespace or a database that does not exist creates it on
   * Earth, so a read selects only what it has already seen listed.
   */
  readonly namespace?: string;
  readonly database?: string;
}

/**
 * Open a cluster as its owner for one lifecycle operation. The token lasts
 * ten minutes, stays in memory, and is never part of any attribute. Minting
 * it is a read of the Cloud API.
 */
export const openSession = (cluster: ClusterRef) =>
  cloud.getClusterAuth({ orgID: cluster.organization, clusterID: cluster.clusterId }).pipe(
    Effect.retry({
      while: (error) => error._tag === "InvalidClusterState",
      schedule: Schedule.spaced("2 seconds"),
      times: 45,
    }),
    Effect.map(({ token }): Session => ({ url: `https://${cluster.hostname}`, token })),
  );

/** Send a request to a cluster, again while Earth answers 503 because it is busy. */
const send = Effect.fn("Surrealdb.send")(function* (request: HttpClientRequest.HttpClientRequest) {
  const client = yield* HttpClient.HttpClient;
  return yield* client.execute(HttpClientRequest.acceptJson(request)).pipe(
    Effect.mapError((cause) => new RequestFailed({ message: cause.message, cause })),
    Effect.flatMap((response) =>
      response.status === 200
        ? Effect.succeed(response)
        : response.text.pipe(
            Effect.mapError((cause) => new RequestFailed({ message: cause.message, cause })),
            Effect.flatMap((body) =>
              Effect.fail(
                new RequestFailed({
                  message: `HTTP ${response.status}: ${body}`,
                  status: response.status,
                }),
              ),
            ),
          ),
    ),
    Effect.retry({
      while: (error) => error.status === 503,
      schedule: Schedule.exponential("250 millis"),
      times: 6,
    }),
  );
});

const decode =
  <A>(schema: Schema.Codec<A, unknown>) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.schemaBodyJson(schema)(response).pipe(
      Effect.mapError((cause) => new RequestFailed({ message: cause.message, cause })),
    );

/** Run SurrealQL and return each statement's result; the first real failure fails the call. */
export const query = Effect.fn("Surrealdb.query")(function* (session: Session, sql: string) {
  const entries = yield* send(
    HttpClientRequest.post(`${session.url}/sql`).pipe(
      HttpClientRequest.bearerToken(session.token),
      HttpClientRequest.setHeaders({
        ...(session.namespace !== undefined && { "Surreal-NS": session.namespace }),
        ...(session.database !== undefined && { "Surreal-DB": session.database }),
      }),
      HttpClientRequest.bodyText(sql),
    ),
  ).pipe(Effect.flatMap(decode(Schema.Array(Entry))));
  // A failed transaction marks its other statements `NotExecuted`; skip to the cause.
  const failures = entries.filter((entry) => entry.status === "ERR");
  const failure = failures.find((entry) => entry.details?.kind !== "NotExecuted") ?? failures[0];
  if (failure !== undefined) {
    return yield* new StatementFailed({
      message: failure.result,
      kind: failure.kind,
      detail: failure.details?.kind,
    });
  }
  return entries.map((entry) => entry.result);
});

/** Whether SurrealDB refused a transaction because it collided with another one. */
export const isConflict = (error: StatementFailed | RequestFailed) =>
  error._tag === "Surrealdb.StatementFailed" && error.detail === "TransactionConflict";

/** Run one idempotent definition, again when it collided with another deploy's. */
export const define = (session: Session, sql: string) =>
  query(session, sql).pipe(
    Effect.retry({
      while: isConflict,
      schedule: Schedule.jittered(Schedule.exponential("100 millis")),
      times: 6,
    }),
    Effect.asVoid,
  );

/**
 * {@link define} for a statement that holds a password. SurrealDB quotes the
 * statement below a syntax error, and a transport error holds the request, so
 * both are left out of what fails.
 */
export const defineSecret = (session: Session, sql: string) =>
  define(session, sql).pipe(
    Effect.catchTag("Surrealdb.RequestFailed", ({ message, status }) =>
      Effect.fail(
        new RequestFailed({
          message: message.split(/(?:\\n|\n)\s*-->/)[0]!,
          ...(status !== undefined && { status }),
        }),
      ),
    ),
  );

const RootInfo = Schema.Struct({ namespaces: Schema.Record(Schema.String, Schema.Unknown) });
const NamespaceInfo = Schema.Struct({ databases: Schema.Record(Schema.String, Schema.Unknown) });

/** Whether the database exists, asked without selecting (and so creating) anything missing. */
export const databaseExists = Effect.fn("Surrealdb.databaseExists")(function* (
  session: Session,
  namespace: string,
  name: string,
) {
  const [root] = yield* query(session, "INFO FOR ROOT;");
  const { namespaces } = yield* Schema.decodeUnknownEffect(RootInfo)(root);
  if (!Object.hasOwn(namespaces, namespace)) return false;
  const [info] = yield* query({ ...session, namespace }, "INFO FOR NS;");
  const { databases } = yield* Schema.decodeUnknownEffect(NamespaceInfo)(info);
  return Object.hasOwn(databases, name);
});

const SignInResponse = Schema.Struct({
  result: Schema.String.pipe(Schema.NullOr, Schema.optional),
});

/**
 * Whether a database user can sign in with `password`. Earth signs users in
 * through `/rpc` only: `/signin` and Basic authentication answer 401.
 */
export const canSignIn = Effect.fn("Surrealdb.canSignIn")(function* (
  session: Required<Session>,
  user: string,
  password: Redacted.Redacted<string>,
) {
  const { result } = yield* send(
    HttpClientRequest.post(`${session.url}/rpc`).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        id: 1,
        method: "signin",
        params: [
          {
            ns: session.namespace,
            db: session.database,
            user,
            pass: Redacted.value(password),
          },
        ],
      }),
    ),
  ).pipe(Effect.flatMap(decode(SignInResponse)));
  return typeof result === "string";
});

/** The name a user chose, or a generated one that SurrealQL takes unquoted. */
export const physicalName = (id: string, name: string | undefined) =>
  name !== undefined
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true }).pipe(
        Effect.map((generated) => generated.replaceAll("-", "_")),
      );

/** Quote a name for use as a SurrealQL identifier. */
export const identifier = (name: string) => quoteIdentifier(name, "surrealql");

/** Quote a password for use as a SurrealQL string. */
export const passwordLiteral = (password: Redacted.Redacted<string>) =>
  `'${Redacted.value(password).replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
