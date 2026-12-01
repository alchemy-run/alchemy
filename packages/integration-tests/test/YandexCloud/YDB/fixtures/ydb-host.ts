import * as YandexCloud from "@alchemy.run/yandex-cloud";
import * as DynamoDB from "@distilled.cloud/aws/dynamodb";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const UsersDb = YandexCloud.YDB.Database("UsersDb", {});

export const TableName = "users";

export const UsersTable = Effect.gen(function* () {
  const db = yield* UsersDb;
  return yield* YandexCloud.YDB.Table("Users", {
    documentApiEndpoint: db.documentApiEndpoint,
    tableName: TableName,
    partitionKey: "id",
    attributes: { id: "S" },
  });
});

type Outcome = { readonly ok?: true; readonly error?: string };

// Each operation's outcome: `{ ok: true }`, or the tag of its typed error.
const outcome = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.as<Outcome>({ ok: true }),
    Effect.catch((error) => Effect.succeed<Outcome>({ error: error._tag })),
  );

/**
 * An operation the role does not allow, called straight through the
 * Document API with the function's own IAM token: the cloud, not the
 * client, must refuse it.
 */
const direct =
  <A, E, R>(call: Effect.Effect<A, E, R>) =>
  (endpoint: Effect.Effect<string>) =>
    Effect.flatMap(endpoint, (url) =>
      call.pipe(Effect.provide(AwsCompatible.layerDocumentApi({ endpoint: url }))),
    );

/** Serve `?op=` from `ops`, answering `{ ok: true }` or `{ error: <tag> }`. */
// oxlint-disable-next-line typescript/no-explicit-any -- each op needs its own services
const serve = <Ops extends Record<string, Effect.Effect<Outcome, never, any>>>(ops: Ops) => ({
  fetch: Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const op = new URL(request.url, "http://x").searchParams.get("op") ?? "";
    const run = ops[op] as Ops[keyof Ops] | undefined;
    if (run === undefined) return HttpServerResponse.text(`unknown op ${op}`, { status: 400 });
    return yield* HttpServerResponse.json(yield* run);
  }).pipe(Effect.orDie),
});

// One function per role: each runs as its own service account, so a role's
// limits are not hidden by another's grant. The Document API takes ~30 s to
// refuse an operation the role does not allow, so the default 10 s timeout
// would cut the refusal off.
const props = (handler: string) =>
  ({
    main: import.meta.url,
    handler,
    public: true,
    secretEnv: "env",
    timeout: "60 seconds",
  }) as const;

export class AuditorHost extends YandexCloud.Functions.Function<AuditorHost>()(
  "AuditorHost",
  props("AuditorHost"),
  Effect.gen(function* () {
    const db = yield* UsersDb;
    const auditor = yield* YandexCloud.YDB.DatabaseAuditor(db);
    const endpoint = yield* db.documentApiEndpoint;
    return serve({
      list: outcome(auditor.listTables({})),
      describe: outcome(auditor.describeTable({ TableName })),
      get: outcome(direct(DynamoDB.getItem({ TableName, Key: { id: { S: "seed" } } }))(endpoint)),
    });
  }).pipe(Effect.provide(YandexCloud.YDB.DatabaseAuditorHttp)),
) {}

export class ViewerHost extends YandexCloud.Functions.Function<ViewerHost>()(
  "ViewerHost",
  props("ViewerHost"),
  Effect.gen(function* () {
    const db = yield* UsersDb;
    const viewer = yield* YandexCloud.YDB.DatabaseViewer(db);
    const endpoint = yield* db.documentApiEndpoint;
    return serve({
      get: outcome(viewer.getItem({ TableName, Key: { id: { S: "seed" } } })),
      scan: outcome(viewer.scan({ TableName })),
      put: outcome(direct(DynamoDB.putItem({ TableName, Item: { id: { S: "x" } } }))(endpoint)),
    });
  }).pipe(Effect.provide(YandexCloud.YDB.DatabaseViewerHttp)),
) {}

export class EditorHost extends YandexCloud.Functions.Function<EditorHost>()(
  "EditorHost",
  props("EditorHost"),
  Effect.gen(function* () {
    const editor = yield* YandexCloud.YDB.DatabaseEditor(yield* UsersDb);
    return serve({
      put: outcome(editor.putItem({ TableName, Item: { id: { S: "ed" }, name: { S: "editor" } } })),
      delete: outcome(editor.deleteItem({ TableName, Key: { id: { S: "ed" } } })),
    });
  }).pipe(Effect.provide(YandexCloud.YDB.DatabaseEditorHttp)),
) {}

export class AdminHost extends YandexCloud.Functions.Function<AdminHost>()(
  "AdminHost",
  props("AdminHost"),
  Effect.gen(function* () {
    const admin = yield* YandexCloud.YDB.DatabaseAdmin(yield* UsersDb);
    return serve({
      put: outcome(admin.putItem({ TableName, Item: { id: { S: "adm" }, name: { S: "admin" } } })),
    });
  }).pipe(Effect.provide(YandexCloud.YDB.DatabaseAdminHttp)),
) {}
