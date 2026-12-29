import * as Docker from "@alchemy.run/docker";
import * as Ontology from "@alchemy.run/ontology";
import * as OntologyUnityCatalog from "@alchemy.run/ontology/UnityCatalog";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import { Balance, HeldBy, Overdrawn } from "./bank.ts";

const { test } = Test.make({ providers: Docker.providers() });

describe("Ontology in Unity Catalog", { tags: ["provider:docker", "local"] }, () => {
  test.provider(
    "the lake's table is registered with what its rows mean",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const server = yield* stack.deploy(
          Docker.Container("UnityCatalog", {
            image:
              "unitycatalog/unitycatalog@sha256:cdacdc5e7624795e7b2a18ece0d7357c5a1ec640db17fccb4d0fb208dd0d335b",
            ports: [{ external: 0, internal: 8080 }],
            start: true,
          }),
        );
        const url = `http://127.0.0.1:${server.ports["8080/tcp"]!}`;
        const client = yield* HttpClient.HttpClient;
        const read = (path: string) =>
          client.get(`${url}/api/2.1/unity-catalog/${path}`).pipe(
            Effect.flatMap((response) => response.json),
            Effect.map((body) => body as Record<string, any>),
          );
        // The server takes a while to open its port.
        yield* read("catalogs").pipe(
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
        );

        class Small extends Ontology.Graph("Bank", {
          classes: [Overdrawn],
          properties: [HeldBy],
        }) {}
        class Smaller extends Ontology.Graph("Bank", { properties: [Balance] }) {}
        const options = {
          url,
          catalog: "unity",
          storageLocation: "s3://bank-lake/bank/facts",
          description: "What the bank's words mean.",
        };

        const first = yield* OntologyUnityCatalog.publish(Small, options);
        expect(first).toEqual({
          catalog: "unity",
          schema: "bank",
          table: "facts",
          fullName: "unity.bank.facts",
          changed: true,
        });
        const table = yield* read("tables/unity.bank.facts");
        expect(table.comment).toEqual("What the bank's words mean.");
        expect(table.storage_location.replace(/\/+$/, "")).toEqual("s3://bank-lake/bank/facts");
        expect(table.properties["term.Overdrawn"]).toContain(
          "EquivalentTo: Account and (Balance some integer[< 0])",
        );
        expect(Object.keys(table.properties).sort()).toEqual([
          "ontology",
          "ontology.namespace",
          "term.Account",
          "term.Balance",
          "term.Customer",
          "term.HeldBy",
          "term.Overdrawn",
        ]);
        expect(table.columns.map((column: { name: string }) => column.name)).toEqual([
          "term",
          "subject",
          "op",
          "text",
          "integer",
          "decimal",
          "boolean",
          "seq",
          "at",
        ]);
        expect((yield* read("schemas/unity.bank")).comment).toEqual("What the bank's words mean.");

        // Nothing changed: nothing is registered again.
        expect((yield* OntologyUnityCatalog.publish(Small, options)).changed).toBe(false);

        // A term the ontology no longer mentions is taken off the table.
        expect((yield* OntologyUnityCatalog.publish(Smaller, options)).changed).toBe(true);
        const after = yield* read("tables/unity.bank.facts");
        expect(Object.keys(after.properties).sort()).toEqual([
          "ontology",
          "ontology.namespace",
          "term.Account",
          "term.Balance",
        ]);

        yield* stack.destroy();
      }),
    { timeout: 300_000 },
  );
});
