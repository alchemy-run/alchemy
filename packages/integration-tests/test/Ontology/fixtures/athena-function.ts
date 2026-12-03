import * as Athena from "@alchemy.run/aws/Athena";
import * as Glue from "@alchemy.run/aws/Glue";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as S3 from "@alchemy.run/aws/S3";
import * as S3Tables from "@alchemy.run/aws/S3Tables";
import * as OntologyAWS from "@alchemy.run/ontology/AWS";
import * as Lake from "@alchemy.run/ontology/Lake";
import * as Output from "alchemy/Output";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";
import { account, Balance, Bank, customer, HeldBy, Overdrawn } from "../bank.ts";

export class AthenaFunction extends Lambda.Function<Lambda.Function>()("AthenaFunction") {}

/** A Lambda that keeps a lake in an S3 table and asks Athena what it holds. */
export default AthenaFunction.make(
  {
    main: path.resolve(import.meta.dirname, "athena-function.ts"),
    functionUrl: true,
    timeout: Duration.seconds(300),
  },
  Effect.gen(function* () {
    yield* S3Tables.CatalogIntegration("Catalog");
    const results = yield* S3.Bucket("Results", { forceDestroy: true });
    const workGroup = yield* Athena.WorkGroup("Queries", {
      outputLocation: Output.interpolate`s3://${results.bucketName}/`,
      enforceWorkGroupConfiguration: true,
    });
    const bucket = yield* S3Tables.TableBucket("Lake", {});
    const namespace = yield* S3Tables.Namespace("Bank", {
      tableBucket: bucket.tableBucketArn,
      namespace: "bank",
    });
    const facts = yield* S3Tables.Table("Facts", {
      tableBucket: bucket.tableBucketArn,
      namespace: namespace.namespace,
      name: "facts",
      schema: { fields: OntologyAWS.columns },
    });
    // Athena makes no view over another catalog: the link names the namespace in this one.
    const link = yield* Glue.Database("Link", {
      targetDatabase: {
        // arn:aws:s3tables:<region>:<account>:bucket/<name>
        catalogId: bucket.tableBucketArn.pipe(
          Output.map((arn) => `${arn.split(":")[4]}:s3tablescatalog/${arn.split("/")[1]}`),
        ),
        databaseName: namespace.namespace,
      },
    });
    const views = yield* Glue.Database("Views", {});
    const store = yield* Bank.Store.pipe(
      Effect.provide(
        Lake.EngineStore(Bank).pipe(
          Layer.provide(OntologyAWS.Athena(workGroup, results, { table: facts, link, views })),
        ),
      ),
      // The bank's ontology has nothing a lake cannot hold.
      Effect.orDie,
    );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.originalUrl);
        if (request.method === "POST" && pathname === "/state") {
          yield* store.assert(HeldBy, account("a-1"), customer("sam"));
          yield* store.assert(Balance, account("a-1"), 30);
          yield* store.assert(Balance, account("a-1"), -20);
          return yield* HttpServerResponse.json({ stated: 3 });
        }
        if (pathname === "/overdrawn") {
          return yield* HttpServerResponse.json({
            overdrawn: yield* store.members(Overdrawn),
            balance: yield* store.values(Balance, account("a-1")),
          });
        }
        return yield* HttpServerResponse.json({ ok: true });
      }).pipe(
        // What Athena refused is the answer, so the test can say why.
        Effect.catchTag("StoreError", (error) =>
          HttpServerResponse.json({ error: error.message }, { status: 500 }),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(Athena.QueryHttp)),
);
