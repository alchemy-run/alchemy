import * as Docker from "@alchemy.run/docker";
import * as Ontology from "@alchemy.run/ontology";
import * as OntologyDataHub from "@alchemy.run/ontology/DataHub";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import { Balance, HeldBy, Overdrawn } from "./bank.ts";
import { DataHub } from "./fixtures/datahub.ts";

const { test } = Test.make({ providers: Docker.providers() });

class NotReady extends Data.TaggedError("NotReady")<{ readonly message: string }> {}

// DataHub is five containers and a few gigabytes of memory, and takes minutes to start.
describe.skipIf(!!process.env.FAST)(
  "Ontology in DataHub",
  { tags: ["provider:docker", "local"] },
  () => {
    test.provider(
      "an ontology's terms are the terms of a DataHub glossary",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const gms = yield* stack.deploy(DataHub);
          const url = `http://127.0.0.1:${gms.ports["8080/tcp"]!}`;
          const client = yield* HttpClient.HttpClient;
          const get = (path: string) =>
            client.get(`${url}${path}`).pipe(
              Effect.mapError((cause) => new NotReady({ message: String(cause) })),
              Effect.flatMap((response) =>
                response.status === 200
                  ? Effect.mapError(
                      response.json,
                      (cause) => new NotReady({ message: String(cause) }),
                    )
                  : Effect.fail(new NotReady({ message: `status ${response.status}` })),
              ),
              Effect.map((body) => body as Record<string, any>),
            );
          // The service starts once its database, indices and topics are set up.
          yield* get("/health").pipe(
            Effect.catch(() =>
              client
                .get(`${url}/health`)
                .pipe(
                  Effect.flatMap((r) =>
                    r.status === 200
                      ? Effect.void
                      : Effect.fail(new NotReady({ message: `status ${r.status}` })),
                  ),
                ),
            ),
            Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 120 }),
          );
          const termOf = (urn: string) =>
            get(`/openapi/v3/entity/glossaryterm/${encodeURIComponent(urn)}`).pipe(
              Effect.catchTag("NotReady", (e) =>
                Effect.as(Effect.logInfo(`reading ${urn}: ${e.message}`), undefined),
              ),
            );

          class Small extends Ontology.Graph("Bank", {
            classes: [Overdrawn],
            properties: [HeldBy],
          }) {}
          class Smaller extends Ontology.Graph("Bank", { properties: [Balance] }) {}

          // The service answers before its database, indices and topics are set up.
          const first = yield* OntologyDataHub.publish(Small, {
            url,
            description: "What the bank's words mean.",
          }).pipe(
            Effect.retry({
              while: (e) => e._tag === "DataHubError",
              schedule: Schedule.spaced("5 seconds"),
              times: 120,
            }),
          );
          expect(first.group).toEqual("urn:li:glossaryNode:Bank");
          expect(Object.keys(first.terms).sort()).toEqual(
            ["Account", "Balance", "Customer", "HeldBy", "Overdrawn"].sort(),
          );
          const overdrawn = yield* termOf(first.terms.Overdrawn!).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("2 seconds"),
              until: (term) => term?.glossaryTermInfo !== undefined,
              times: 15,
            }),
          );
          expect(overdrawn?.glossaryTermInfo.value.name).toEqual("Overdrawn");
          expect(overdrawn?.glossaryTermInfo.value.parentNode).toEqual("urn:li:glossaryNode:Bank");
          expect(overdrawn?.glossaryTermInfo.value.definition).toContain(
            "EquivalentTo: Account and (Balance some integer[< 0])",
          );

          // A term the ontology no longer mentions is deleted, once DataHub lists it.
          const second = yield* OntologyDataHub.publish(Smaller, { url }).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("3 seconds"),
              until: (published) => published.removed.length > 0,
              times: 20,
            }),
          );
          expect(second.removed.sort()).toEqual(
            [first.terms.Customer!, first.terms.HeldBy!, first.terms.Overdrawn!].sort(),
          );
          expect(Object.keys(second.terms).sort()).toEqual(["Account", "Balance"]);
          const gone = yield* termOf(first.terms.Overdrawn!).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("2 seconds"),
              until: (term) => term?.glossaryTermInfo === undefined,
              times: 15,
            }),
          );
          expect(gone?.glossaryTermInfo).toBeUndefined();
          expect((yield* termOf(second.terms.Balance!))?.glossaryTermInfo.value.name).toEqual(
            "Balance",
          );

          yield* stack.destroy();
        }),
      { timeout: 1_200_000 },
    );
  },
);
