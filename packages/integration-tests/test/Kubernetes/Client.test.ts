import {
  applyObject,
  deleteObject,
  readObject,
  resolveKindSpec,
} from "@alchemy.run/kubernetes/Client";
import type { ClusterTransport } from "@alchemy.run/kubernetes/ClusterAdapter";
import { expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { slowApiServer } from "./fixtures/slow-apiserver.ts";

const describe = layer(NodeServices.layer);

const configMap = {
  apiVersion: "v1",
  kind: "ConfigMap",
  metadata: { name: "foo", namespace: "default" },
};
const ref = { apiVersion: "v1", kind: "ConfigMap", name: "foo", namespace: "default" };

describe("Kubernetes client request URLs", (it) => {
  for (const { base, prefix } of [
    { base: "", prefix: "" },
    { base: "/", prefix: "" },
    { base: "/k8s-proxy", prefix: "/k8s-proxy" },
    { base: "/k8s-proxy/", prefix: "/k8s-proxy" },
    { base: "/-/kubernetes-agent/k8s-proxy", prefix: "/-/kubernetes-agent/k8s-proxy" },
    { base: "/-/kubernetes-agent/k8s-proxy/", prefix: "/-/kubernetes-agent/k8s-proxy" },
    { base: "?x=1", prefix: "" },
    { base: "/k8s-proxy?x=1", prefix: "/k8s-proxy" },
    { base: "#part", prefix: "" },
    { base: "/k8s-proxy#part", prefix: "/k8s-proxy" },
  ]) {
    it.effect(
      `keeps the endpoint path ${JSON.stringify(base)}`,
      () =>
        Effect.gen(function* () {
          const { endpoint, requests } = yield* slowApiServer(0);
          const transport: ClusterTransport = {
            endpoint: `${endpoint}${base}`,
            insecureSkipTlsVerify: true,
            headers: Effect.succeed({}),
          };

          // The server answers every GET with a 404; only the URL matters here.
          yield* Effect.flip(
            resolveKindSpec({
              transport,
              input: { apiVersion: "example.com/v1", kind: "Widget" },
            }),
          );
          yield* Effect.flip(readObject({ transport, object: ref }));
          yield* applyObject({ transport, object: configMap });
          yield* deleteObject({ transport, object: ref });

          const object = `${prefix}/api/v1/namespaces/default/configmaps/foo`;
          expect(yield* requests).toEqual([
            `GET ${prefix}/apis/example.com/v1`,
            `GET ${object}`,
            `PATCH ${object}?fieldManager=alchemy&force=true`,
            `DELETE ${object}?propagationPolicy=Background`,
          ]);
        }).pipe(Effect.scoped),
      { tags: ["unit", "provider:kubernetes", "local"] },
    );
  }
});
