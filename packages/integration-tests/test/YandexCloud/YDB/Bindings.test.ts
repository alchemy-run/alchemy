import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as YandexCloud from "@alchemy.run/yandex-cloud";
import * as DynamoDB from "@distilled.cloud/aws/dynamodb";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import {
  AdminHost,
  AuditorHost,
  EditorHost,
  TableName,
  UsersDb,
  UsersTable,
  ViewerHost,
} from "./fixtures/ydb-host.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: YandexCloud.providers(),
});

const tags = ["provider:yandex-cloud", "provider:yandex-cloud:ydb", "live"];

const Stack = Alchemy.Stack(
  "YandexYdbBindings",
  { providers: YandexCloud.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const db = yield* UsersDb;
    yield* UsersTable;
    return {
      endpoint: db.documentApiEndpoint,
      auditor: (yield* AuditorHost).url,
      viewer: (yield* ViewerHost).url,
      editor: (yield* EditorHost).url,
      admin: (yield* AdminHost).url,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

const documentApi = (endpoint: string) =>
  Effect.provide(AwsCompatible.layerDocumentApi({ endpoint }));

type Outcome = { ok?: true; error?: string };

/**
 * Call `?op=` until the outcome settles: a fresh role takes a moment to
 * propagate, so an allowed operation may be refused at first.
 */
type Host = "auditor" | "viewer" | "editor" | "admin";

const call = (host: Host, op: string, until: (outcome: Outcome) => boolean) =>
  Effect.gen(function* () {
    const url = (yield* stack)[host];
    const client = yield* HttpClient.HttpClient;
    return yield* client.get(`${url}?op=${op}`).pipe(
      // A refusal takes the Document API ~30 s; never wait on a hung call.
      Effect.timeout("70 seconds"),
      Effect.flatMap((response) =>
        response.status === 200
          ? (response.json as Effect.Effect<Outcome, unknown>)
          : Effect.fail(new Error(`HTTP ${response.status}`)),
      ),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
      Effect.repeat({ schedule: Schedule.spaced("3 seconds"), until, times: 10 }),
    );
  });

const allowed = (host: Host, op: string) =>
  Effect.gen(function* () {
    expect(yield* call(host, op, (outcome) => outcome.ok === true)).toEqual({ ok: true });
  });

const refused = (host: Host, op: string) =>
  Effect.gen(function* () {
    const outcome = yield* call(host, op, (o) => o.error !== undefined);
    expect(outcome.error).toBe("DocumentApiAccessDenied");
  });

describe("DatabaseAuditor", { tags }, () => {
  test.provider(
    "lists and describes tables, but cannot read items",
    () =>
      Effect.gen(function* () {
        yield* allowed("auditor", "list");
        yield* allowed("auditor", "describe");
        yield* refused("auditor", "get");
      }),
    { timeout: 180_000 },
  );
});

describe("DatabaseViewer", { tags }, () => {
  test.provider(
    "reads items, but cannot write",
    () =>
      Effect.gen(function* () {
        const { endpoint } = yield* stack;
        yield* DynamoDB.putItem({ TableName, Item: { id: { S: "seed" } } }).pipe(
          documentApi(endpoint),
        );
        yield* allowed("viewer", "get");
        yield* allowed("viewer", "scan");
        yield* refused("viewer", "put");
      }),
    { timeout: 180_000 },
  );
});

describe("DatabaseEditor", { tags }, () => {
  test.provider(
    "writes and deletes items",
    () =>
      Effect.gen(function* () {
        const { endpoint } = yield* stack;
        yield* allowed("editor", "put");
        const written = yield* DynamoDB.getItem({
          TableName,
          Key: { id: { S: "ed" } },
        }).pipe(documentApi(endpoint));
        expect(written.Item?.name).toEqual({ S: "editor" });
        yield* allowed("editor", "delete");
        const gone = yield* DynamoDB.getItem({
          TableName,
          Key: { id: { S: "ed" } },
        }).pipe(documentApi(endpoint));
        expect(gone.Item).toBeUndefined();
      }),
    { timeout: 120_000 },
  );
});

describe("DatabaseAdmin", { tags }, () => {
  test.provider(
    "writes items",
    () =>
      Effect.gen(function* () {
        const { endpoint } = yield* stack;
        yield* allowed("admin", "put");
        const written = yield* DynamoDB.getItem({
          TableName,
          Key: { id: { S: "adm" } },
        }).pipe(documentApi(endpoint));
        expect(written.Item?.name).toEqual({ S: "admin" });
      }),
    { timeout: 120_000 },
  );
});
