import * as Lambda from "@alchemy.run/aws/Lambda";
import * as S3Tables from "@alchemy.run/aws/S3Tables";
import * as OntologyAWS from "@alchemy.run/ontology/AWS";
import * as Lake from "@alchemy.run/ontology/Lake";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";
import { account, Balance, Bank, customer, HeldBy, SavingsAccount } from "../bank.ts";

// The rows are the same whatever reads them: only the views are an engine's.
const lake = Lake.layout(Bank, "postgres");
export const rows = [
  lake.stated(HeldBy, account("a-1"), customer("sam"), { seq: 1, at: 1_000 }),
  lake.stated(Balance, account("a-1"), 30, { seq: 2, at: 2_000 }),
  lake.stated(Balance, account("a-1"), -20, { seq: 3, at: 3_000 }),
  lake.declared(SavingsAccount, account("a-1"), true, { seq: 4, at: 4_000 }),
  lake.retracted(HeldBy, account("a-1"), undefined, { seq: 5, at: 5_000 }),
];

export class LakeFunction extends Lambda.Function<Lambda.Function>()("LakeFunction") {}

/** A Lambda that writes a lake's rows into an S3 table: `POST /state`, then `GET /channel`. */
export default LakeFunction.make(
  { main: path.resolve(import.meta.dirname, "lake-function.ts"), functionUrl: true },
  Effect.gen(function* () {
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
    const writer = yield* Lake.Writer.pipe(Effect.provide(OntologyAWS.Writer(facts)));
    const getChannel = yield* S3Tables.GetChannel(facts);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.originalUrl);
        if (request.method === "POST" && pathname === "/state") {
          yield* writer.write(rows);
          return yield* HttpServerResponse.json({ written: rows.length });
        }
        if (pathname === "/channel") {
          const channel = yield* getChannel();
          return yield* HttpServerResponse.json({
            state: channel.state,
            buffered: channel.approximateNumberOfBufferedRows,
          });
        }
        return yield* HttpServerResponse.json({ ok: true });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(S3Tables.PutRowsHttp, S3Tables.GetChannelHttp))),
);
