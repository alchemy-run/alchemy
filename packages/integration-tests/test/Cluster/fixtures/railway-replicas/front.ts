/**
 * The replicas suite's front: a public Railway Service in the cluster's
 * environment. It calls the replica entity through the pool's gateway.
 */
import * as Railway from "@alchemy.run/railway";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Partition, Site } from "../../../Railway/fixtures/suite-env.ts";
import { Replicas } from "./replica.ts";

export default class ReplicasFront extends Railway.Service<ReplicasFront>()(
  "ClusterReplicasFront",
  {
    project: Site,
    environment: Partition,
    main: import.meta.url,
    port: 3000,
    healthcheck: "/ready",
  },
  Effect.gen(function* () {
    const replicas = yield* Replicas;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [route, id = "x", tx, amount] = new URL(request.url, "http://front").pathname
          .split("/")
          .filter((part) => part.length > 0);
        switch (route) {
          case "ready":
            // JSON: the suite reads every route of the front as JSON.
            return yield* HttpServerResponse.json("ok");
          case "where":
            return yield* HttpServerResponse.json(yield* (yield* replicas.getByName(id)).Where());
          case "credit":
            return yield* HttpServerResponse.json({
              value: yield* (yield* replicas.getByName(id)).Credit({
                txId: tx!,
                amount: Number(amount),
              }),
            });
          default:
            return HttpServerResponse.empty({ status: 404 });
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(String(cause), { status: 500 })),
        ),
      ),
    };
  }),
) {}
