import * as Lambda from "@alchemy.run/aws/Lambda";
import * as RedshiftData from "@alchemy.run/aws/RedshiftData";
import * as RedshiftServerless from "@alchemy.run/aws/RedshiftServerless";
import * as OntologyAWS from "@alchemy.run/ontology/AWS";
import * as Lake from "@alchemy.run/ontology/Lake";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import path from "pathe";
import { eventCase, storeCases } from "../storeCases.ts";

export class RedshiftFunction extends Lambda.Function<Lambda.Function>()("RedshiftFunction") {}

/**
 * A Lambda that keeps a lake in Redshift Serverless and runs one store case
 * per request: `GET /case/<n>`.
 */
export default RedshiftFunction.make(
  {
    main: path.resolve(import.meta.dirname, "redshift-function.ts"),
    functionUrl: true,
    timeout: Duration.seconds(600),
    memorySize: 512,
  },
  Effect.gen(function* () {
    const namespace = yield* RedshiftServerless.Namespace("LakeNamespace", {
      dbName: "dev",
      adminUsername: Redacted.make("alchemyadmin"),
      manageAdminPassword: true,
    });
    // The smallest a workgroup goes. It bills only while a statement runs.
    const workgroup = yield* RedshiftServerless.Workgroup("LakeWorkgroup", {
      namespaceName: namespace.namespaceName,
      baseCapacity: 8,
      publiclyAccessible: false,
    });
    const engine = Layer.succeed(
      Lake.Engine,
      yield* Lake.Engine.pipe(Effect.provide(OntologyAWS.Redshift(workgroup))),
    );
    const cases = Object.entries(storeCases);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.originalUrl);
        if (pathname === "/events") {
          const exit = yield* Effect.exit(
            eventCase(
              "redshift",
              (sql) =>
                Effect.flatMap(Lake.Engine, (lake) => lake.query(sql)).pipe(Effect.provide(engine)),
              { table: "facts_events" },
            ),
          );
          return yield* HttpServerResponse.json({
            name: "an event is a view with a column per field",
            failed: exit._tag === "Failure" ? String(exit.cause).slice(0, 4000) : undefined,
          });
        }
        const n = /^\/case\/(\d+)$/.exec(pathname)?.[1];
        if (n === undefined) return yield* HttpServerResponse.json({ cases: cases.length });
        const [name, run] = cases[Number(n)]!;
        // Each case has its own table, so none reads another's rows.
        const exit = yield* Effect.exit(
          run((ontology) =>
            Lake.EngineStore(ontology, { table: `facts_${n}` }).pipe(Layer.provide(engine)),
          ),
        );
        return yield* HttpServerResponse.json({
          name,
          failed: exit._tag === "Failure" ? String(exit.cause).slice(0, 4000) : undefined,
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(RedshiftData.StatementsHttp)),
);
