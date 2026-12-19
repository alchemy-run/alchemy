import * as Compute from "@alchemy.run/gcp/Compute";
import { GcpEnvironment } from "@alchemy.run/gcp/Environment";
import * as IAM from "@alchemy.run/gcp/IAM";
import type * as GCP from "@alchemy.run/gcp/Providers";
import * as Run from "@alchemy.run/gcp/Run";
import * as Storage from "@alchemy.run/gcp/Storage";
import * as Output from "alchemy/Output";
import type { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { ClusterBucket, PoolHost } from "../Host.ts";
import { makePoolLayer, type PoolSettings } from "../internal/PoolHost.ts";
import type { Providers } from "../Providers.ts";
import type { GcsBucketShape } from "./GcsBucket.ts";

export interface CloudRunPoolOptions extends PoolSettings {
  /**
   * Number of nodes. Each is one instance of the pool's Cloud Run worker
   * pool running one workerd instance: it runs JavaScript on one thread, so
   * more instances use more cores.
   * @default 2
   */
  replicas?: number;
  /**
   * CPU of each node.
   * @default "1"
   */
  cpu?: string;
  /**
   * Memory of each node.
   * @default "1Gi"
   */
  memory?: string;
  /**
   * The range of the subnetwork the pool creates for its nodes. Every
   * instance takes four addresses of it.
   * @default "10.52.0.0/20"
   */
  cidrBlock?: string;
}

const isGcs = (bucket: unknown): bucket is GcsBucketShape =>
  typeof bucket === "object" && bucket !== null && "bucketName" in bucket;

/**
 * What a front runs: it reads the list of nodes from the registry bucket
 * and forwards each request, and each WebSocket, to one that is listed.
 * A node that can't be connected to is skipped for the next.
 */
const FRONT_PROGRAM = `
const http = require("http");
const net = require("net");
const slash = process.env.REGISTRY.indexOf("/");
const bucket = process.env.REGISTRY.slice(0, slash);
const prefix = process.env.REGISTRY.slice(slash + 1) + "/";
const port = Number(process.env.TARGET_PORT);
let nodes = [];
let listed = false;
const metadata = (path) =>
  fetch("http://metadata.google.internal/computeMetadata/v1/" + path, {
    headers: { "Metadata-Flavor": "Google" },
  }).then((response) => response.json());
const refresh = async () => {
  const { access_token } = await metadata("instance/service-accounts/default/token");
  const response = await fetch(
    "https://storage.googleapis.com/storage/v1/b/" + bucket + "/o?fields=items(name,updated)&prefix=" + encodeURIComponent(prefix),
    { headers: { authorization: "Bearer " + access_token } },
  );
  if (!response.ok) throw new Error("the registry answered " + response.status);
  const now = Date.now();
  nodes = ((await response.json()).items || [])
    .filter((item) => now - Date.parse(item.updated) < 15000)
    .map((item) => item.name.slice(prefix.length));
  listed = true;
};
const tick = () => refresh().catch((error) => console.error("could not list the nodes: " + error));
setInterval(tick, 2000);
tick();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const dial = (host) =>
  new Promise((resolve, reject) => {
    const socket = net.connect({ host, port, timeout: 3000 });
    socket.once("connect", () => resolve(socket.setTimeout(0)));
    socket.once("timeout", () => socket.destroy(new Error("timed out")));
    socket.once("error", reject);
  });
const connect = async () => {
  for (let waited = 0; !listed && waited < 10000; waited += 250) await sleep(250);
  const order = [...nodes].sort(() => Math.random() - 0.5);
  for (const host of order) {
    try {
      return await dial(host);
    } catch {
      nodes = nodes.filter((node) => node !== host);
    }
  }
  return undefined;
};
const server = http.createServer(async (request, response) => {
  const socket = await connect();
  if (!socket) return response.writeHead(503).end("No node of the pool is serving.");
  const forward = http.request(
    { createConnection: () => socket, method: request.method, path: request.url, headers: request.headers },
    (answer) => {
      response.writeHead(answer.statusCode, answer.headers);
      answer.pipe(response);
    },
  );
  forward.once("error", () => (response.headersSent ? response.destroy() : response.writeHead(502).end()));
  request.pipe(forward);
});
server.on("upgrade", async (request, client, head) => {
  const socket = await connect();
  if (!socket) return client.destroy();
  const lines = [request.method + " " + request.url + " HTTP/1.1"];
  for (let i = 0; i < request.rawHeaders.length; i += 2) lines.push(request.rawHeaders[i] + ": " + request.rawHeaders[i + 1]);
  socket.write(lines.join("\\r\\n") + "\\r\\n\\r\\n");
  if (head.length > 0) socket.write(head);
  socket.pipe(client).pipe(socket);
  socket.once("error", () => client.destroy());
  client.once("error", () => socket.destroy());
});
server.listen(Number(process.env.PORT || 8080));
`;

interface Ingress {
  readonly name: string;
  readonly region: string;
  readonly network: Compute.Network;
  readonly subnetwork: Compute.Subnetwork;
  readonly registry: Storage.Bucket;
  readonly fronts: IAM.ServiceAccount;
  /** Resolves once the fronts may read the registry. */
  readonly frontsGranted: Output.Output<string>;
}

/**
 * Run a workerd pool on Cloud Run: a worker pool whose instances are the
 * pool's nodes, each serving every Worker given the pool. The instances are
 * on a VPC network of the pool's own, where they reach each other on port
 * 7000 and form a cluster through the pool's bucket.
 *
 * A worker pool has no public address, and its instances' addresses change
 * with every rollout. So each node lists its address in a small Cloud
 * Storage bucket while it serves, and each Worker gets a Cloud Run service
 * of its own, its front, that forwards requests to a listed node over the
 * network. A Worker's `url` is its front's `https://….run.app`, with TLS.
 * A front holds no state and scales to zero.
 *
 * The instances reach the cluster's bucket as their service account, which
 * the pool grants it: no key exists. The cluster's key and the Workers'
 * secrets are kept in Secret Manager.
 *
 * The pool is given its bucket as a Layer: `WorkerdGCP.GcsBucket` declares
 * one. Choose `WorkerdGCP.ComputeEnginePool` to run the nodes on VMs behind
 * a load balancer instead.
 *
 * ### Running Workers on Cloud Run
 * **Example:** Three instances, with the cluster's state in Cloud Storage
 * ```typescript
 * export const Bucket = WorkerdGCP.GcsBucket("State", { location: "us-central1" });
 *
 * export const Default = WorkerdGCP.CloudRunPool("Default", { replicas: 3 }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * **Example:** Larger instances
 * ```typescript
 * export const Default = WorkerdGCP.CloudRunPool("Default", {
 *   cpu: "2",
 *   memory: "2Gi",
 * }).pipe(Layer.provide(Bucket));
 * ```
 *
 * @layer
 * @provides Workerd.PoolHost
 * @product GCP
 */
export const CloudRunPool = (
  id: string,
  options: CloudRunPoolOptions = {},
): Layer.Layer<PoolHost, never, Stack | Providers | ClusterBucket | GCP.Providers> =>
  makePoolLayer<Providers | GCP.Providers, Ingress>({
    label: "WorkerdGCP.CloudRunPool",
    id,
    settings: options,
    // The network, the registry and the fronts' identity, before the nodes,
    // so a Worker's URL never depends on them.
    ingress: (name) =>
      Effect.gen(function* () {
        const region = yield* GcpEnvironment.current.pipe(
          Effect.map((env) => env.region),
          Effect.orDie,
        ) as unknown as Effect.Effect<string, never, GCP.Providers>;
        const cidr = options.cidrBlock ?? "10.52.0.0/20";
        const network = yield* Compute.Network(`${id}Network`, { autoCreateSubnetworks: false });
        const subnetwork = yield* Compute.Subnetwork(`${id}Subnet`, {
          network: network.networkName,
          region,
          ipCidrRange: cidr,
        });
        // Only the subnetwork reaches the nodes: each other, and the fronts.
        yield* Compute.Firewall(`${id}NodesFirewall`, {
          network: network.networkName,
          direction: "INGRESS",
          allowed: [{ protocol: "tcp" }],
          sourceRanges: [cidr],
        });
        const registry = yield* Storage.Bucket(`${id}Registry`, {
          location: region,
          forceDestroy: true,
          uniformBucketLevelAccess: true,
        });
        const fronts = yield* IAM.ServiceAccount(`${id}FrontAccount`, {
          displayName: "workerd pool fronts",
        });
        const granted = yield* IAM.Member(`${id}FrontGrant`, {
          kind: "storage.bucket",
          name: registry.bucketName,
          role: "roles/storage.objectViewer",
          member: Output.interpolate`serviceAccount:${fronts.email}`,
        });
        return {
          name,
          region,
          network,
          subnetwork,
          registry,
          fronts,
          frontsGranted: granted.role as Output.Output<string>,
        };
      }),
    // A front for each Worker's port: a public service that forwards to the nodes.
    url: (ingress, socket) =>
      Effect.gen(function* () {
        const front = yield* Run.Service(`${id}${socket.name}Front`, {
          location: ingress.region,
          ingress: "INGRESS_TRAFFIC_ALL",
          // The Worker decides who may call it, as it does on every host.
          invokerIamDisabled: true,
          template: {
            serviceAccount: ingress.fronts.email as unknown as string,
            vpcAccess: {
              egress: "PRIVATE_RANGES_ONLY",
              networkInterfaces: [
                {
                  network: ingress.network.networkName as unknown as string,
                  subnetwork: ingress.subnetwork.subnetworkName as unknown as string,
                },
              ],
            },
            containers: [
              {
                // The stock Node image runs the program as it is: nothing is built.
                image: "node:22-alpine",
                command: ["node", "-e", FRONT_PROGRAM],
                env: [
                  {
                    name: "REGISTRY",
                    value: Output.all(ingress.registry.bucketName, ingress.frontsGranted).pipe(
                      Output.map(([bucket]) => `${bucket}/${ingress.name}`),
                    ) as unknown as string,
                  },
                  { name: "TARGET_PORT", value: String(socket.port) },
                ],
              },
            ],
          },
        });
        return { url: front.uri.pipe(Output.map((uri) => uri ?? "")) };
      }),
    nodes: ({ ingress, bucket, program, environment, secrets, name }) =>
      Effect.gen(function* () {
        const account = yield* IAM.ServiceAccount(`${id}NodeAccount`, {
          displayName: "workerd pool nodes",
        });
        const member = Output.interpolate`serviceAccount:${account.email}`;
        const grants: Array<Output.Output<string>> = [];
        // Each node lists itself in the registry.
        grants.push(
          (yield* IAM.Member(`${id}RegistryGrant`, {
            kind: "storage.bucket",
            name: ingress.registry.bucketName,
            role: "roles/storage.objectAdmin",
            member,
          })).role as Output.Output<string>,
        );
        // The nodes reach the cluster's bucket as their account: no key is created.
        if (isGcs(bucket)) {
          grants.push(
            (yield* IAM.Member(`${id}StateGrant`, {
              kind: "storage.bucket",
              name: bucket.bucketName as string,
              role: "roles/storage.objectAdmin",
              member,
            })).role as Output.Output<string>,
          );
        }
        const pool = yield* Run.WorkerPool(`${id}Nodes`, {
          location: ingress.region,
          context: program.pipe(Output.map((p) => p.dir)) as unknown as string,
          scaling: { manualInstanceCount: options.replicas ?? 2 },
          template: {
            serviceAccount: account.email as unknown as string,
            // On the network both ways: the nodes call each other, and the
            // fronts call them.
            vpcAccess: {
              egress: "PRIVATE_RANGES_ONLY",
              networkInterfaces: [
                {
                  network: ingress.network.networkName as unknown as string,
                  subnetwork: ingress.subnetwork.subnetworkName as unknown as string,
                },
              ],
            },
            containers: [
              {
                resources: {
                  limits: { cpu: options.cpu ?? "1", memory: options.memory ?? "1Gi" },
                },
                // One secret for the node: the launcher spreads it into the
                // environment workerd reads.
                env: [
                  {
                    name: "WORKERD_SECRETS",
                    value: secrets.pipe(
                      Output.map((all) =>
                        Redacted.make(
                          JSON.stringify(
                            Object.fromEntries(
                              Object.entries(all).map(([key, value]) => [
                                key,
                                Redacted.value(value),
                              ]),
                            ),
                          ),
                        ),
                      ),
                    ) as unknown as Redacted.Redacted<string>,
                  },
                ],
              },
            ],
          },
          env: Output.all(environment, ingress.registry.bucketName, Output.all(...grants)).pipe(
            Output.map(([env, registry]) => ({
              ...env,
              // The container doesn't see its address on the network.
              WORKERD_CLUSTER_ADVERTISE_FROM: "gce-metadata",
              WORKERD_NODE_REGISTRY: `${registry}/${name}`,
            })),
          ),
        });
        return pool.uid;
      }),
  });
