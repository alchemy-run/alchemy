import * as Docker from "@alchemy.run/docker";
import * as Lake from "@alchemy.run/ontology/Lake";
import { StoreError } from "@alchemy.run/ontology/Store";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { account, Balance, Bank, customer, HeldBy } from "./bank.ts";
import { storeCases } from "./storeCases.ts";

const { test } = Test.make({ providers: Docker.providers() });

interface Page {
  readonly nextUri?: string;
  readonly columns?: ReadonlyArray<{ readonly name: string }>;
  readonly data?: ReadonlyArray<ReadonlyArray<unknown>>;
  readonly error?: { readonly message: string };
}

/** Trino over its HTTP protocol: post a statement, then follow `nextUri` to its last page. */
const Trino = (port: number, client: HttpClient.HttpClient) => {
  const page = (request: HttpClientRequest.HttpClientRequest) =>
    client.execute(request).pipe(
      Effect.flatMap((response) => response.json),
      Effect.map((body) => body as unknown as Page),
    );
  const query = (sql: string) =>
    Effect.gen(function* () {
      let current = yield* page(
        HttpClientRequest.post(`http://127.0.0.1:${port}/v1/statement`).pipe(
          HttpClientRequest.setHeaders({
            "X-Trino-User": "test",
            "X-Trino-Catalog": "memory",
            "X-Trino-Schema": "default",
          }),
          HttpClientRequest.bodyText(sql),
        ),
      );
      let columns = current.columns;
      const rows: Array<ReadonlyArray<unknown>> = [...(current.data ?? [])];
      while (current.error === undefined && current.nextUri !== undefined) {
        current = yield* page(HttpClientRequest.get(current.nextUri));
        columns ??= current.columns;
        rows.push(...(current.data ?? []));
      }
      if (current.error !== undefined) {
        return yield* new StoreError({ message: `${current.error.message} in ${sql}` });
      }
      return rows.map((row) =>
        Object.fromEntries((columns ?? []).map((column, i) => [column.name, row[i]])),
      );
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof StoreError
          ? cause
          : new StoreError({ message: `Trino refused: ${sql}`, cause }),
      ),
    );
  return { query, Engine: Layer.succeed(Lake.Engine, { dialect: "trino" as const, query }) };
};

describe("Ontology in a lake read by Trino", { tags: ["provider:docker", "local"] }, () => {
  test.provider(
    "answers the store cases as the in-memory store does, in the SQL Athena speaks",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const db = yield* stack.deploy(
          Docker.Container("Trino", {
            image: "trinodb/trino:476",
            ports: [{ external: 0, internal: 8080 }],
            start: true,
          }),
        );
        const trino = Trino(db.ports["8080/tcp"]!, yield* HttpClient.HttpClient);
        // The server answers before it has finished starting.
        yield* trino
          .query("SELECT 1 AS ok")
          .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 90 }));

        const failed: Array<string> = [];
        for (const [name, run] of Object.entries(storeCases)) {
          // Each case starts with no facts: its ontology's views, over an empty table.
          yield* trino.query(`DROP TABLE IF EXISTS "facts"`);
          const exit = yield* Effect.exit(
            run((ontology) => Lake.EngineStore(ontology).pipe(Layer.provide(trino.Engine))),
          );
          if (exit._tag === "Failure") failed.push(`${name}: ${String(exit.cause)}`);
        }
        // Trino has no recursion to a fixpoint: a transitive property is refused by name.
        expect(failed).toHaveLength(1);
        expect(failed[0]).toContain("symmetric and transitive properties imply their pairs");
        expect(failed[0]).toContain(
          "the transitive property DuplicateOf, which Trino cannot close",
        );

        // The views, queried with nothing of the ontology.
        yield* trino.query(`DROP TABLE IF EXISTS "facts"`);
        yield* Effect.gen(function* () {
          const store = yield* Bank.Store;
          yield* store.assert(HeldBy, account("a-1"), customer("sam"));
          yield* store.assert(Balance, account("a-1"), 30);
          yield* store.assert(Balance, account("a-1"), -20);
        }).pipe(Effect.provide(Lake.EngineStore(Bank).pipe(Layer.provide(trino.Engine))));
        expect(
          yield* trino.query(
            `SELECT a.id, a.balance, a.held_by FROM account a JOIN overdrawn o ON o.id = a.id`,
          ),
        ).toEqual([{ id: "a-1", balance: -20, held_by: "sam" }]);

        yield* stack.destroy();
      }),
    { timeout: 600_000 },
  );
});
