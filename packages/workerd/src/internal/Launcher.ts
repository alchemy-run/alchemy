/**
 * The program every node of a pool starts with. workerd needs the address
 * the other nodes reach this one at, and the directories its disk services
 * keep their state in; neither is known when the image is built. The
 * launcher finds the address, makes the directories, and runs workerd,
 * passing it the signals the supervisor sends.
 *
 * It is plain Node with no dependencies, so the node image needs nothing
 * installed.
 *
 * @internal
 */
export const LAUNCHER = String.raw`import { spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { promises as dns } from "node:dns";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";

// A host that keeps secrets in a store of its own hands them over as one
// JSON object, so the node needs one secret however many its Workers have.
// A host whose secret store or environment file would alter JSON's quotes
// hands it over as base64.
if (process.env.WORKERD_SECRETS) {
  const given = process.env.WORKERD_SECRETS.trim();
  const json = given.startsWith("{") ? given : Buffer.from(given, "base64").toString("utf8");
  Object.assign(process.env, JSON.parse(json));
  delete process.env.WORKERD_SECRETS;
}
const env = process.env;
const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
const log = (message) => console.log("[workerd-launcher] " + message);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

for (const dir of manifest.dirs) mkdirSync(dir, { recursive: true });

// This machine's addresses, without the bridges a container engine adds to
// a host: a node on its host's network sees those too.
const local = () =>
  Object.entries(networkInterfaces())
    .filter(([name]) => !/^(docker|br-|veth|cni|flannel)/.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .filter((address) => address && !address.internal);

const isPrivate = (address) => {
  if (address.family === "IPv4") {
    const [a, b] = address.address.split(".").map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return /^f[cd]/i.test(address.address);
};

// The address the other nodes reach this one at. A host that knows it sets
// WORKERD_CLUSTER_ADVERTISE. Otherwise WORKERD_CLUSTER_DISCOVER names a DNS
// record that lists every node (a Swarm service's tasks, a headless
// Service): the one address of it this machine has is its own.
// WORKERD_CLUSTER_NETWORK names the private network's IPv4 range instead,
// and WORKERD_CLUSTER_FAMILY=IPv6 a network that is IPv6 only.
// Without any of them, it is the machine's first private address.
// Google Cloud's metadata server, which answers a Cloud Run instance too.
const gcpMetadata = async (path) => {
  const response = await fetch("http://metadata.google.internal/computeMetadata/v1/" + path, {
    headers: { "Metadata-Flavor": "Google" },
  });
  if (!response.ok) throw new Error("The metadata server answered " + response.status + " for " + path);
  return response.text();
};

const advertise = async () => {
  if (env.WORKERD_CLUSTER_ADVERTISE) return env.WORKERD_CLUSTER_ADVERTISE;
  // A Cloud Run instance learns its address on the VPC network from the
  // metadata server: its container doesn't see that interface.
  if (env.WORKERD_CLUSTER_ADVERTISE_FROM === "gce-metadata") {
    for (let attempt = 0; attempt < 60; attempt++) {
      const own = await gcpMetadata("instance/network-interfaces/0/ip").catch(() => "");
      if (own.trim()) return own.trim();
      await sleep(1000);
    }
    throw new Error("The metadata server names no address for this instance");
  }
  if (env.WORKERD_CLUSTER_DISCOVER) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const mine = new Set(local().map((address) => address.address));
      const listed = await dns.lookup(env.WORKERD_CLUSTER_DISCOVER, { all: true }).catch(() => []);
      const own = listed.find((address) => mine.has(address.address));
      if (own) return own.address;
      await sleep(1000);
    }
    throw new Error("None of this machine's addresses is listed by " + env.WORKERD_CLUSTER_DISCOVER);
  }
  // A host whose machines have several private addresses (a Docker bridge
  // beside the private network) names the network's range.
  if (env.WORKERD_CLUSTER_NETWORK) {
    const [base, bits] = env.WORKERD_CLUSTER_NETWORK.split("/");
    const number = (ip) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
    const size = 2 ** (32 - Number(bits));
    const inRange = (address) =>
      address.family === "IPv4" && Math.floor(number(address.address) / size) === Math.floor(number(base) / size);
    // The private interface can come up after the machine does.
    for (let attempt = 0; attempt < 60; attempt++) {
      const own = local().find(inRange);
      if (own) return own.address;
      await sleep(1000);
    }
    throw new Error("This machine has no address in " + env.WORKERD_CLUSTER_NETWORK);
  }
  // A host whose private network is IPv6 only (Railway's) says so: the
  // machine's IPv4 address there doesn't reach the other nodes.
  if (env.WORKERD_CLUSTER_FAMILY === "IPv6") {
    for (let attempt = 0; attempt < 60; attempt++) {
      const own = local().find((address) => address.family === "IPv6" && isPrivate(address));
      if (own) return own.address;
      await sleep(1000);
    }
    throw new Error("This machine has no private IPv6 address for the cluster to use");
  }
  const address = local().find(isPrivate);
  if (!address) throw new Error("This machine has no private address for the cluster to use");
  return address.address;
};

// Create the cluster's bucket, on a store that has none yet: a signed
// PUT of the bucket, which answers 409 when it is already there.
const createBucket = async () => {
  const bucket = new URL(env.WORKERD_CLUSTER_BUCKET).host;
  const endpoint = new URL(env.AWS_ENDPOINT_URL);
  const region = env.AWS_REGION || "us-east-1";
  const now = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = now.slice(0, 8);
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  const hmac = (key, value) => createHmac("sha256", key).update(value).digest();
  const payload = hash("");
  const headers = "host:" + endpoint.host + "\nx-amz-content-sha256:" + payload + "\nx-amz-date:" + now + "\n";
  const signed = "host;x-amz-content-sha256;x-amz-date";
  const request = ["PUT", "/" + bucket, "", headers, signed, payload].join("\n");
  const scope = date + "/" + region + "/s3/aws4_request";
  const key = ["s3", "aws4_request"].reduce(hmac, hmac(hmac("AWS4" + env.AWS_SECRET_ACCESS_KEY, date), region));
  const signature = createHmac("sha256", key)
    .update(["AWS4-HMAC-SHA256", now, scope, hash(request)].join("\n"))
    .digest("hex");
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(new URL("/" + bucket, endpoint), {
        method: "PUT",
        headers: {
          "x-amz-content-sha256": payload,
          "x-amz-date": now,
          authorization:
            "AWS4-HMAC-SHA256 Credential=" + env.AWS_ACCESS_KEY_ID + "/" + scope +
            ", SignedHeaders=" + signed + ", Signature=" + signature,
        },
      });
      if (response.ok || response.status === 409) return;
      throw new Error("The bucket's store answered " + response.status + ": " + (await response.text()));
    } catch (error) {
      if (attempt >= 60) throw error;
      await sleep(1000);
    }
  }
};

// workerd reads temporary AWS keys from a container credentials endpoint,
// as ECS and EKS Pod Identity give one. An EC2 instance has its role's keys
// in the instance metadata service instead: serve them, in the same shape,
// on a loopback address workerd is told to ask.
const serveInstanceRole = async () => {
  const imds = "http://169.254.169.254/latest";
  const read = async () => {
    const token = await (
      await fetch(imds + "/api/token", {
        method: "PUT",
        headers: { "x-aws-ec2-metadata-token-ttl-seconds": "300" },
      })
    ).text();
    const headers = { "x-aws-ec2-metadata-token": token };
    const base = imds + "/meta-data/iam/security-credentials/";
    const role = (await (await fetch(base, { headers })).text()).trim().split("\n")[0];
    const response = await fetch(base + role, { headers });
    if (!response.ok) throw new Error("the instance has no role: " + response.status);
    return response.text();
  };
  const server = createServer((_request, response) => {
    read().then(
      (body) => response.writeHead(200, { "content-type": "application/json" }).end(body),
      (error) => response.writeHead(500).end(String(error)),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  env.AWS_CONTAINER_CREDENTIALS_FULL_URI = "http://127.0.0.1:" + server.address().port + "/";
};
if (env.WORKERD_AWS_INSTANCE_ROLE === "1") await serveInstanceRole();

const args = ["serve", "--experimental"];
let nodeAddress;
if (manifest.clustered) {
  if (env.WORKERD_CLUSTER_BUCKET_CREATE === "1") await createBucket();
  const address = await advertise();
  nodeAddress = address;
  const host = address.includes(":") ? "[" + address + "]" : address;
  // An IPv6 private network (Fly, Railway) is listened on as IPv6.
  const any = address.includes(":") ? "[::]" : "0.0.0.0";
  args.push("--cluster-addr", any + ":" + manifest.clusterPort, "--cluster-advertise", host + ":" + manifest.clusterPort);
  log("joining the cluster as " + host + ":" + manifest.clusterPort);
}
// Fill in the values the configuration leaves to this node's environment:
// secrets workerd's configuration can only hold as text. The filled-in copy
// is written beside the original, inside the container, and never built
// into an image.
const configPath = new URL("./config.capnp", import.meta.url).pathname;
const config = readFileSync(configPath, "utf8");
const escape = (value) =>
  [...value]
    .map((char) => {
      const code = char.codePointAt(0);
      if (char === '"') return "\\\"";
      if (char === "\\") return "\\\\";
      if (char === "\n") return "\\n";
      if (char === "\r") return "\\r";
      if (char === "\t") return "\\t";
      return code < 0x20 || code === 0x7f ? "\\x" + code.toString(16).padStart(2, "0") : char;
    })
    .join("");
if (config.includes("@@WORKERD_ENV")) {
  const rendered = configPath.replace(/config\.capnp$/, "config.rendered.capnp");
  writeFileSync(
    rendered,
    // A value with line breaks (a PEM) travels as base64: a platform's
    // environment doesn't always keep them.
    config.replace(/@@WORKERD_ENV(_B64)?:([A-Za-z0-9_]+)@@/g, (_marker, base64, variable) => {
      if (env[variable] === undefined) throw new Error("The node's environment has no " + variable);
      return escape(base64 ? Buffer.from(env[variable], "base64").toString("utf8") : env[variable]);
    }),
    { mode: 0o600 },
  );
  args.push(rendered);
} else {
  args.push(configPath);
}

const child = spawn("workerd", args, { stdio: "inherit" });

// A host with no load balancer that finds the nodes (Cloud Run) has each
// node list itself: an object named by its address in a Cloud Storage
// bucket, written again every few seconds while the node serves. Whatever
// sends requests to the nodes reads the list and skips a stale entry.
let unregister = async () => {};
if (env.WORKERD_NODE_REGISTRY && nodeAddress) {
  const slash = env.WORKERD_NODE_REGISTRY.indexOf("/");
  const bucket = env.WORKERD_NODE_REGISTRY.slice(0, slash);
  const object = encodeURIComponent(env.WORKERD_NODE_REGISTRY.slice(slash + 1) + "/" + nodeAddress);
  const authorization = async () =>
    "Bearer " + JSON.parse(await gcpMetadata("instance/service-accounts/default/token")).access_token;
  let stopping = false;
  const beat = async () => {
    if (stopping) return;
    // workerd answers here once it serves, and stops when told to stop.
    const ready = await fetch("http://127.0.0.1:" + manifest.clusterPort + "/ready").catch(() => undefined);
    if (!ready || !ready.ok) return;
    const response = await fetch(
      "https://storage.googleapis.com/upload/storage/v1/b/" + bucket + "/o?uploadType=media&name=" + object,
      { method: "POST", headers: { authorization: await authorization(), "content-type": "text/plain" }, body: String(Date.now()) },
    );
    if (!response.ok) log("could not list this node: the registry answered " + response.status);
  };
  const timer = setInterval(() => beat().catch((error) => log("could not list this node: " + error)), 3000);
  unregister = async () => {
    stopping = true;
    clearInterval(timer);
    await fetch("https://storage.googleapis.com/storage/v1/b/" + bucket + "/o/" + object, {
      method: "DELETE",
      headers: { authorization: await authorization() },
    }).catch(() => undefined);
  };
}

// workerd hands its Durable Objects to its peers on SIGTERM; SIGINT stops
// it at once, as a crash does. A supervisor that sends either means "stop".
// The node leaves the list first, so no new request is sent to it.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    unregister().finally(() => child.kill("SIGTERM"));
  });
}
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
`;
