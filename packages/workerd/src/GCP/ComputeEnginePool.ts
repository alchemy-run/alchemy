import * as Compute from "@alchemy.run/gcp/Compute";
import { GcpEnvironment } from "@alchemy.run/gcp/Environment";
import * as IAM from "@alchemy.run/gcp/IAM";
import type * as GCP from "@alchemy.run/gcp/Providers";
import * as SecretManager from "@alchemy.run/gcp/SecretManager";
import * as Storage from "@alchemy.run/gcp/Storage";
import type { InputProps } from "alchemy/Input";
import * as Output from "alchemy/Output";
import type { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { ClusterBucket, PoolHost } from "../Host.ts";
import { ADMIN_WORKER } from "../internal/Admin.ts";
import { CLUSTER_PORT } from "../internal/Naming.ts";
import { loadNodeImage, saveNodeImage } from "../internal/NodeImage.ts";
import { makePoolLayer, type PoolSettings } from "../internal/PoolHost.ts";
import type { Providers } from "../Providers.ts";
import type { GcsBucketShape } from "./GcsBucket.ts";

/** Container-Optimized OS: Docker preinstalled, a read-only root. */
const COS_IMAGE = "projects/cos-cloud/global/images/family/cos-stable";
const APP_PATH = "/var/lib/workerd-node";
const ENV_KEY = "workerd-node-env";
const SECRET_KEY = "workerd-node-secret";
const HASH_KEY = "workerd-node-hash";

export interface ComputeEnginePoolOptions extends PoolSettings {
  /**
   * Number of nodes. Each is one VM running one workerd instance: it runs
   * JavaScript on one thread, so more VMs use more cores, and a larger
   * machine type does not.
   * @default 2
   */
  replicas?: number;
  /**
   * Machine type of each node. `t2a`, `c4a` and `n4a` types are arm64.
   * @default "e2-small"
   */
  machineType?: string;
  /**
   * The zones the nodes are spread over.
   * @default the `a`, `b` and `c` zones of the region the Stack deploys to
   */
  zones?: string[];
  /**
   * The private range of the subnetwork the nodes reach each other on.
   * @default "10.48.0.0/20"
   */
  cidrBlock?: string;
}

/** Arm machine series (Axion and Ampere); every other series is x86. */
const platformOf = (machineType: string) =>
  /^(t2a|c4a|n4a)-/.test(machineType) ? ("linux/arm64" as const) : ("linux/amd64" as const);

const isGcs = (bucket: unknown): bucket is GcsBucketShape =>
  typeof bucket === "object" && bucket !== null && "bucketName" in bucket;

/**
 * Boot one node: load the node image from the program bucket and run it on
 * the VM's own network, with the pool's secrets read from Secret Manager as
 * the VM's service account. Then wait on the metadata server, and run the
 * current script again whenever the image, its environment or the script
 * changes, so a deploy reaches running nodes without replacing them.
 */
const startupScript = (options: {
  readonly bucket: string;
  readonly stopTimeout: number;
}) => `#!/bin/bash
set -uo pipefail
MD=http://metadata.google.internal/computeMetadata/v1
mkdir -p ${APP_PATH}
# Container-Optimized OS drops inbound traffic except SSH: the network's
# firewall rules decide which ports are reachable.
iptables -C INPUT -p tcp -j ACCEPT 2>/dev/null || iptables -A INPUT -p tcp -j ACCEPT
token() {
  TOKEN="$(curl -sf -H 'Metadata-Flavor: Google' "$MD/instance/service-accounts/default/token" | sed -E 's/.*"access_token":"([^"]+)".*/\\1/')"
}
read_secret() {
  token
  VERSION="$(curl -sf -H 'Metadata-Flavor: Google' "$MD/instance/attributes/${SECRET_KEY}")" || return 1
  BODY="$(curl -sf -H "Authorization: Bearer $TOKEN" "https://secretmanager.googleapis.com/v1/$VERSION:access")" || return 1
  WORKERD_SECRETS="$(printf '%s' "$BODY" | tr -d '\\n' | sed -E 's/.*"data": *"([^"]*)".*/\\1/' | base64 -d)" || return 1
  export WORKERD_SECRETS
}
start() {
  # A grant made with the VM takes a moment to reach Cloud Storage and
  # Secret Manager. A node that is already running keeps what it runs.
  TRIES=0
  until token && curl -sf -H "Authorization: Bearer $TOKEN" -o ${APP_PATH}/node.tar.next \\
      "https://storage.googleapis.com/storage/v1/b/${options.bucket}/o/node.tar?alt=media" && read_secret; do
    TRIES=$((TRIES + 1))
    if [ "$TRIES" -ge 60 ]; then
      echo "workerd-node: cannot read its image or its secrets" > /dev/ttyS0
      return 1
    fi
    sleep 5
  done
  mv ${APP_PATH}/node.tar.next ${APP_PATH}/node.tar
  ${loadNodeImage(`${APP_PATH}/node.tar`)}
  curl -sf -H 'Metadata-Flavor: Google' "$MD/instance/attributes/${ENV_KEY}" > ${APP_PATH}/env.list
  # workerd hands its objects to the other nodes before it exits.
  docker stop -t ${options.stopTimeout} workerd-node >/dev/null 2>&1 || true
  docker rm -f workerd-node >/dev/null 2>&1 || true
  docker run -d --name workerd-node --restart always --network host \\
    --env-file ${APP_PATH}/env.list -e WORKERD_SECRETS "$IMAGE"
  docker image prune -af >/dev/null 2>&1 || true
}
etag() {
  curl -sf -H 'Metadata-Flavor: Google' -D - -o /dev/null "$MD/instance/attributes/?recursive=true$1" \\
    | grep -i '^etag:' | awk '{print $2}' | tr -d '\\r'
}
start
(
  ETAG="$(etag "")"
  while true; do
    NEXT="$(etag "&wait_for_change=true&timeout_sec=3600&last_etag=$ETAG")"
    if [ -n "$NEXT" ] && [ "$NEXT" != "$ETAG" ]; then
      curl -sf -H 'Metadata-Flavor: Google' "$MD/instance/attributes/startup-script" > ${APP_PATH}/startup.sh \\
        && exec setsid bash ${APP_PATH}/startup.sh
    fi
    sleep 5
  done
) >/dev/null 2>&1 < /dev/null &
# The node's logs on the serial console (\`gcloud compute instances get-serial-port-output\`).
pgrep -f "docker logs -f workerd-node" >/dev/null || setsid sh -c 'while true; do docker logs -f workerd-node 2>&1 | sed -u "s/^/workerd-node: /" > /dev/ttyS0; sleep 2; done' >/dev/null 2>&1 < /dev/null &
`;

interface Ingress {
  readonly region: string;
  readonly network: Compute.Network;
  readonly subnetwork: Compute.Subnetwork;
  readonly cidr: string;
  readonly tag: string;
  readonly address: Compute.Address;
}

/**
 * Run a workerd pool on Compute Engine: VMs that are the pool's nodes,
 * each running workerd in Docker on Container-Optimized OS and serving
 * every Worker given the pool, behind a passthrough load balancer with one
 * static address. A Worker's `url` is `http://<address>:<port>`. The nodes
 * form a cluster through the pool's bucket and reach each other on port
 * 7000, which the network's firewall admits only from the subnetwork.
 *
 * The VMs run as a service account of the pool's own. They reach the
 * bucket as that account, which the pool grants it: no key exists. The
 * cluster's key and the Workers' secrets are one Secret Manager secret,
 * which each VM reads as its service account when it starts.
 *
 * A deploy uploads the node image and updates the VMs' metadata: each
 * running VM loads the new image and restarts workerd, without being
 * replaced.
 *
 * The pool is given its bucket as a Layer: `WorkerdGCP.GcsBucket` declares one.
 *
 * ### Running Workers on Compute Engine
 * **Example:** Three VMs, with the cluster's state in Cloud Storage
 * ```typescript
 * export const Bucket = WorkerdGCP.GcsBucket("State", { location: "us-central1" });
 *
 * export const Default = WorkerdGCP.ComputeEnginePool("Default", { replicas: 3 }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * **Example:** arm64 VMs
 * ```typescript
 * export const Default = WorkerdGCP.ComputeEnginePool("Default", {
 *   machineType: "t2a-standard-1",
 * }).pipe(Layer.provide(Bucket));
 * ```
 *
 * @layer
 * @provides Workerd.PoolHost
 * @product GCP
 */
export const ComputeEnginePool = (
  id: string,
  options: ComputeEnginePoolOptions = {},
): Layer.Layer<PoolHost, never, Stack | Providers | ClusterBucket | GCP.Providers> =>
  makePoolLayer<Providers | GCP.Providers, Ingress>({
    label: "WorkerdGCP.ComputeEnginePool",
    id,
    settings: options,
    // The network and a static address, before the VMs, so a Worker's URL
    // never depends on them.
    ingress: (name) =>
      Effect.gen(function* () {
        // The region is ambient wherever GCP's providers are.
        const region = yield* GcpEnvironment.current.pipe(
          Effect.map((env) => env.region),
          Effect.orDie,
        ) as unknown as Effect.Effect<string, never, GCP.Providers>;
        const cidr = options.cidrBlock ?? "10.48.0.0/20";
        const tag = name;
        const network = yield* Compute.Network(`${id}Network`, { autoCreateSubnetworks: false });
        const subnetwork = yield* Compute.Subnetwork(`${id}Subnet`, {
          network: network.networkName,
          region,
          ipCidrRange: cidr,
        });
        // Every port but the one the nodes reach each other on.
        yield* Compute.Firewall(`${id}WorkersFirewall`, {
          network: network.networkName,
          direction: "INGRESS",
          allowed: [
            { protocol: "tcp", ports: [`1-${CLUSTER_PORT - 1}`, `${CLUSTER_PORT + 1}-65535`] },
          ],
          sourceRanges: ["0.0.0.0/0"],
          targetTags: [tag],
        });
        yield* Compute.Firewall(`${id}PeersFirewall`, {
          network: network.networkName,
          direction: "INGRESS",
          allowed: [{ protocol: "tcp", ports: [String(CLUSTER_PORT)] }],
          sourceRanges: [cidr],
          targetTags: [tag],
        });
        const address = yield* Compute.Address(`${id}Address`, { region });
        return { region, network, subnetwork, cidr, tag, address };
      }),
    url: (ingress, socket) =>
      Effect.succeed({ url: Output.interpolate`http://${ingress.address.address}:${socket.port}` }),
    nodes: ({ ingress, bucket, program, environment, secrets, declared, stopGracePeriod }) =>
      Effect.gen(function* () {
        const { region } = ingress;
        const zones = options.zones ?? [`${region}-a`, `${region}-b`, `${region}-c`];
        const machineType = options.machineType ?? "e2-small";
        // The node image, saved for the VMs to load: they pull nothing.
        const images = yield* Storage.Bucket(`${id}Program`, {
          location: region,
          forceDestroy: true,
          uniformBucketLevelAccess: true,
        });
        const image = yield* Storage.Object(`${id}ProgramObject`, {
          bucketName: images.bucketName,
          key: "node.tar",
          file: saveNodeImage(program, platformOf(machineType)) as unknown as string,
          contentType: "application/x-tar",
        });
        const account = yield* IAM.ServiceAccount(`${id}NodeAccount`, {
          displayName: "workerd pool nodes",
        });
        const member = Output.interpolate`serviceAccount:${account.email}`;
        const grants: Array<Output.Output<string>> = [];
        const grant = (name: string, props: InputProps<IAM.MemberProps>) =>
          Effect.map(IAM.Member(`${id}${name}`, props), (made) => {
            grants.push(made.role as Output.Output<string>);
          });
        yield* grant("ProgramGrant", {
          kind: "storage.bucket",
          name: images.bucketName,
          role: "roles/storage.objectViewer",
          member,
        });
        // The VMs reach the cluster's bucket as their account: no key is created.
        if (isGcs(bucket)) {
          yield* grant("StateGrant", {
            kind: "storage.bucket",
            name: bucket.bucketName as string,
            role: "roles/storage.objectAdmin",
            member,
          });
        }
        // One secret for the node: the launcher spreads it into the
        // environment workerd reads.
        const secret = yield* SecretManager.Secret(`${id}Secrets`, {
          value: secrets.pipe(
            Output.map((all) =>
              Redacted.make(
                JSON.stringify(
                  Object.fromEntries(
                    Object.entries(all).map(([key, value]) => [key, Redacted.value(value)]),
                  ),
                ),
              ),
            ),
          ),
        });
        yield* grant("SecretGrant", {
          kind: "secretmanager.secret",
          name: secret.name,
          role: "roles/secretmanager.secretAccessor",
          member,
        });
        // A Docker env file: one `NAME=value` per line. Each node finds its
        // own address in the subnetwork's range.
        const envFile = environment.pipe(
          Output.map((env) =>
            Object.entries({ ...env, WORKERD_CLUSTER_NETWORK: ingress.cidr })
              .map(([name, value]) => `${name}=${String(value).replaceAll("\n", " ")}`)
              .join("\n"),
          ),
        );
        const metadata = Output.all(
          images.bucketName,
          image.md5Hash,
          envFile,
          secret.version,
          // The VMs read the image and the secret once the grants exist.
          Output.all(...grants),
        ).pipe(
          Output.map(([bucketName, hash, env, version]) => ({
            "startup-script": startupScript({ bucket: bucketName, stopTimeout: stopGracePeriod }),
            [HASH_KEY]: hash ?? "",
            [ENV_KEY]: env,
            [SECRET_KEY]: version ?? "",
          })),
        );
        const instances: Compute.Instance[] = [];
        for (let i = 0; i < (options.replicas ?? 2); i++) {
          instances.push(
            yield* Compute.Instance(`${id}Node${i}`, {
              zone: zones[i % zones.length]!,
              machineType,
              sourceImage: COS_IMAGE,
              network: Output.interpolate`global/networks/${ingress.network.networkName}`,
              subnetwork: Output.interpolate`regions/${region}/subnetworks/${ingress.subnetwork.subnetworkName}`,
              associatePublicIp: true,
              tags: [ingress.tag],
              serviceAccount: account.email,
              oauthScopes: ["https://www.googleapis.com/auth/cloud-platform"],
              metadata: metadata as unknown as Record<string, string>,
            }),
          );
        }
        // A node is healthy once its admin Worker answers: workerd is serving.
        const admin = declared.find((socket) => socket.name === ADMIN_WORKER)!;
        const health = yield* Compute.HttpHealthCheck(`${id}Health`, {
          port: admin.port,
          requestPath: "/health",
        });
        const targets = yield* Compute.TargetPool(`${id}Targets`, {
          region,
          healthChecks: [health.selfLink as Output.Output<string>],
          instances: instances.map((instance) => instance.selfLink as Output.Output<string>),
        });
        // A passthrough load balancer: every port reaches the nodes, and
        // the firewall decides which of them answer.
        const rule = yield* Compute.ForwardingRule(`${id}Rule`, {
          region,
          ipAddress: ingress.address.address as unknown as string,
          ipProtocol: "TCP",
          portRange: "1-65535",
          target: targets.selfLink as Output.Output<string>,
          loadBalancingScheme: "EXTERNAL",
        });
        return rule.selfLink;
      }),
  });
