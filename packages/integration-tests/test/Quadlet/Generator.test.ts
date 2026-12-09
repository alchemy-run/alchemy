import * as Quadlet from "@alchemy.run/quadlet";
import { buildSpecOf } from "@alchemy.run/quadlet/internal/build";
import { renderFile, renderMarker, type FileSpec } from "@alchemy.run/quadlet/internal/quadlet";
import {
  renderContainer,
  renderInstall,
  renderKube,
  renderQuadlet,
  renderNetwork,
  renderPod,
  renderPull,
  renderVolume,
} from "@alchemy.run/quadlet/internal/typed";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { run, tags } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

/** Where distributions put Podman's Quadlet generator. */
const GENERATORS = [
  "/usr/lib/systemd/system-generators/podman-system-generator",
  "/usr/libexec/podman/quadlet",
  "/usr/lib/podman/quadlet",
];

const spec = (
  kind: FileSpec["kind"],
  name: string,
  body: FileSpec["body"],
  first?: FileSpec["first"],
  extra: Partial<FileSpec> = {},
): FileSpec => ({ kind, name, body, first, install: false, scope: "user", ...extra });

/**
 * Every typed prop of every kind, set at once. Podman's generator refuses a key
 * it does not know and a value it cannot parse, so a misspelled or unsupported
 * key fails this one test, before any slower lifecycle test runs.
 */
const specs: ReadonlyArray<FileSpec> = [
  spec(
    "container",
    "app",
    renderContainer({
      ports: [{ external: 8080, internal: 80, hostIp: "127.0.0.1" }],
      networks: [{ network: "slirp4netns", aliases: ["web"] }],
      volumes: [{ source: "/srv", target: "/data", readOnly: true, options: ["z"] }],
      labels: { "acme.owner": "team a" },
      hostname: "app",
      dns: ["1.1.1.1"],
      dnsSearch: ["example.com"],
      dnsOptions: ["ndots:2"],
      addHosts: { db: "10.0.0.5" },
      userns: "keep-id",
      containersConfModules: ["/etc/containers/alchemy.conf"],
      globalArgs: ["--log-level=debug"],
      podmanArgs: ["--oom-score-adj=100"],
      exec: ["sleep", "300"],
      entrypoint: ["/bin/sh", "-c"],
      environment: { GREETING: "hello world" },
      environmentFiles: ["/etc/app.env"],
      secrets: [{ secret: "token", type: "env", target: "TOKEN" }],
      user: "1000",
      group: "1000",
      workdir: "/data",
      tmpfs: [{ path: "/scratch", size: "16m" }],
      readOnly: true,
      devices: ["/dev/null"],
      capabilities: { add: ["NET_ADMIN"], drop: ["MKNOD"] },
      memory: "256m",
      healthCheck: {
        command: ["true"],
        interval: "5s",
        timeout: "2s",
        retries: 3,
        startPeriod: "1s",
        onFailure: "kill",
        logDestination: "local",
        maxLogCount: 5,
        maxLogSize: 500,
        startup: { command: ["true"], interval: "1s", retries: 5, successes: 1, timeout: "2s" },
      },
      autoUpdate: "registry",
      notify: "healthy",
      stopSignal: "SIGQUIT",
      stopTimeout: 20,
      pull: "newer",
      ulimits: { nofile: "1024:2048" },
      sysctls: { "net.core.somaxconn": "1024" },
      shmSize: "64m",
      pidsLimit: 100,
      annotations: { "acme.note": "a b" },
      logDriver: "journald",
      logOptions: { tag: "app" },
      runInit: true,
      noNewPrivileges: true,
      timezone: "UTC",
      groupAdd: ["keep-groups"],
      seccompProfile: "unconfined",
      mounts: ["type=tmpfs,destination=/mnt"],
      reload: { signal: "SIGHUP" },
    }),
    ["Image", "docker.io/library/alpine:3"],
  ),
  // `[Install]` keys other than the default, and the generator's own `[Quadlet]` section.
  spec("container", "wired", renderContainer({}), ["Image", "docker.io/library/alpine:3"], {
    install: true,
    installKeys: renderInstall({
      wantedBy: ["default.target"],
      requiredBy: ["multi-user.target"],
      upheldBy: ["graphical.target"],
      alias: ["wired-alias.service"],
    }),
    quadlet: renderQuadlet({ defaultDependencies: false, setMountsDependency: "Requires" }),
  }),
  spec("container", "waiting", renderContainer({}), ["Image", "docker.io/library/alpine:3"]),
  spec("container", "member", renderContainer({ pod: "group.pod", startWithPod: false }), [
    "Image",
    "docker.io/library/alpine:3",
  ]),
  spec(
    "container",
    "reloading",
    renderContainer({ reload: { command: ["nginx", "-s", "reload"] } }),
    ["Image", "docker.io/library/nginx:1"],
  ),
  spec(
    "container",
    "hardened",
    renderContainer({
      securityLabel: {
        disable: false,
        type: "spc_t",
        level: "s0:c1,c2",
        fileType: "container_file_t",
        nested: true,
      },
      appArmor: "unconfined",
      mask: ["/proc/kcore", "/proc/keys"],
      unmask: ["/proc/*"],
      umask: "0077",
      readOnly: true,
      readOnlyTmpfs: false,
      uidMap: ["0:1:1", "1:2:65535"],
      gidMap: ["0:1:1"],
      cgroupsMode: "disabled",
      environmentHost: true,
      exposeHostPorts: [8080, "50-59"],
      httpProxy: false,
      imageVolume: "ignore",
    }),
    ["Image", "docker.io/library/alpine:3"],
  ),
  spec("container", "mapped", renderContainer({ subUidMap: "alchemy", subGidMap: "alchemy" }), [
    "Image",
    "docker.io/library/alpine:3",
  ]),
  // A root filesystem on the host stands in for the image.
  spec("container", "directory", renderContainer({ rootfs: "/srv/rootfs" })),
  spec(
    "pod",
    "group",
    renderPod({
      ports: [{ internal: 80 }],
      hostname: "group",
      labels: { a: "b" },
      dns: ["1.1.1.1"],
      dnsSearch: ["example.com"],
      dnsOptions: ["ndots:2"],
      addHosts: { db: "10.0.0.5" },
      userns: "auto",
      containersConfModules: ["/etc/containers/alchemy.conf"],
      globalArgs: ["--log-level=debug"],
      podmanArgs: ["--share=net"],
      exitPolicy: "continue",
      shmSize: "64m",
      stopTimeout: 15,
    }),
  ),
  spec(
    "network",
    "backend",
    renderNetwork({
      driver: "bridge",
      subnets: [
        { subnet: "10.90.0.0/24", gateway: "10.90.0.1", ipRange: "10.90.0.128/25" },
        { subnet: "10.91.0.0/24", gateway: "10.91.0.1", ipRange: "10.91.0.128/25" },
      ],
      ipv6: false,
      internal: true,
      disableDns: false,
      dns: ["1.1.1.1"],
      ipamDriver: "host-local",
      options: { mtu: "1400", isolate: "true" },
      labels: { a: "b" },
      deleteOnStop: true,
      containersConfModules: ["/etc/containers/alchemy.conf"],
      globalArgs: ["--log-level=debug"],
    }),
  ),
  spec(
    "volume",
    "data",
    renderVolume({
      driver: "local",
      device: "tmpfs",
      type: "tmpfs",
      mountOptions: "size=64m",
      uid: 1000,
      gid: 1000,
      user: "1000",
      group: "1000",
      copy: true,
      labels: { a: "b" },
      containersConfModules: ["/etc/containers/alchemy.conf"],
      globalArgs: ["--log-level=debug"],
    }),
  ),
  spec(
    "volume",
    "from-image",
    renderVolume({ driver: "image", image: "docker.io/library/alpine:3" }),
  ),
  buildSpecOf(
    {
      tag: "localhost/built:latest",
      buildArgs: { NODE_ENV: "production" },
      target: "runtime",
      pull: "missing",
      arch: "amd64",
      os: "linux",
      labels: { a: "b" },
      network: "host",
      volumes: [{ source: "/srv", target: "/src", readOnly: true }],
      environment: { MODE: "ci" },
      annotations: { "acme.note": "x" },
      dns: ["1.1.1.1"],
      tlsVerify: true,
      retry: 2,
      retryDelay: "5s",
      forceRm: true,
      ignoreFile: "/srv/.containerignore",
      groupAdd: ["keep-groups"],
      secrets: [
        { id: "npm", src: "/etc/hostname" },
        { id: "token", env: "TOKEN" },
      ],
      containersConfModules: ["/etc/containers/alchemy.conf"],
      globalArgs: ["--log-level=debug"],
    },
    "built",
    { dir: "/tmp/alchemy-stage", hash: "stage-hash" },
  ),
  spec(
    "image",
    "pulled",
    {
      Policy: "always",
      ...renderPull({
        decryptionKey: "/etc/keys/image.pem",
        containersConfModules: ["/etc/containers/alchemy.conf"],
        globalArgs: ["--log-level=debug"],
      }),
    },
    ["Image", "docker.io/library/alpine:3"],
  ),
  spec(
    "artifact",
    "config",
    renderPull({
      decryptionKey: "/etc/keys/artifact.pem",
      containersConfModules: ["/etc/containers/alchemy.conf"],
      globalArgs: ["--log-level=debug"],
    }),
    ["Artifact", "ghcr.io/acme/config:1"],
  ),
  spec("kube", "play", {
    Yaml: "/tmp/alchemy-stage/play.yaml",
    ...renderKube({
      ports: [{ external: 8081, internal: 80 }],
      networks: ["slirp4netns"],
      exitCodePropagation: "any",
      kubeDownForce: true,
      logDriver: "journald",
      userns: "auto",
      containersConfModules: ["/etc/containers/alchemy.conf"],
      globalArgs: ["--log-level=debug"],
      podmanArgs: ["--wait"],
    }),
  }),
];

/** What the generator turns the typed props above into, kind by kind. */
const EXPECTED = [
  // container
  "--stop-signal SIGQUIT",
  "--stop-timeout 20",
  "--pull newer",
  "--ulimit nofile=1024:2048",
  "--sysctl net.core.somaxconn=1024",
  "--shm-size 64m",
  "--pids-limit 100",
  "--sdnotify=healthy",
  "--init",
  "--tz UTC",
  "--log-driver journald",
  "--log-opt tag=app",
  "--security-opt=no-new-privileges",
  "--add-host db:10.0.0.5",
  "--dns-search example.com",
  "--dns-option ndots:2",
  "--userns keep-id",
  "--group-add keep-groups",
  "--mount type=tmpfs,destination=/mnt",
  "--health-startup-cmd true",
  "--health-startup-retries 5",
  "--health-max-log-size 500",
  "--oom-score-adj=100",
  // a JSON array, because Podman reads `--entrypoint` as one string
  `"--entrypoint=[\\"/bin/sh\\",\\"-c\\"]"`,
  "kill --signal SIGHUP systemd-%N",
  "exec systemd-%N nginx -s reload",
  "--pod systemd-group",
  "--security-opt label=type:spc_t",
  "--security-opt label=level:s0:c1,c2",
  "--security-opt label=filetype:container_file_t",
  "--security-opt label=nested",
  "--security-opt apparmor=unconfined",
  "--security-opt mask=/proc/kcore:/proc/keys",
  "--security-opt unmask=/proc/*",
  "--umask 0077",
  "--read-only-tmpfs=false",
  "--uidmap 0:1:1",
  "--gidmap 0:1:1",
  "--subuidname alchemy",
  "--subgidname alchemy",
  "--cgroups disabled",
  "--env-host",
  "--expose 8080",
  "--expose 50-59",
  "--http-proxy=false",
  "--image-volume ignore",
  "--rootfs /srv/rootfs",
  // pod
  "--exit-policy",
  // network: subnets, gateways and ranges are paired entry by entry
  "--subnet 10.90.0.0/24 --gateway 10.90.0.1 --ip-range 10.90.0.128/25 --subnet 10.91.0.0/24",
  "--opt mtu=1400",
  "--opt isolate=true",
  "--internal",
  "--ipam-driver host-local",
  // volume
  "--opt o=uid=1000,gid=1000,size=64m",
  "--driver image --opt image=docker.io/library/alpine:3",
  // build
  "--secret id=npm,src=/etc/hostname",
  "--secret id=token,env=TOKEN",
  "--os=linux",
  "--ignorefile /srv/.containerignore",
  // Podman writes a build's flags in an order that varies from run to run, so each is its own entry.
  "--retry 2",
  "--retry-delay 5s",
  "--force-rm",
  // image and artifact
  "--decryption-key /etc/keys/image.pem",
  "--decryption-key /etc/keys/artifact.pem",
  // kube
  "--service-exit-code-propagation=any",
];

test(
  "podman's own generator accepts every key the typed props write, and turns them into the flags they name",
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const generator = (yield* Effect.filter(GENERATORS, (candidate) => fs.exists(candidate)))[0];
    expect(generator, "no Podman Quadlet generator is installed").toBeDefined();

    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-quadlet-generator-" });
    const marker = renderMarker({}, "generator-test");
    yield* Effect.forEach(
      specs,
      (entry) =>
        fs.writeFileString(
          path.join(directory, `${entry.name}.${entry.kind}`),
          renderFile(entry, marker),
        ),
      { discard: true },
    );

    const result = yield* run([generator!, "--user", "--dryrun"], { QUADLET_UNIT_DIRS: directory });
    // The generator reports a bad file or key on stderr and exits non-zero.
    const problems = result.stderr
      .split("\n")
      .filter((line) => /unsupported|invalid|error|failed|unknown/i.test(line));
    expect({ exitCode: result.exitCode, problems }).toEqual({ exitCode: 0, problems: [] });

    const units = result.stdout;
    // The generated command lines show what each typed prop became.
    const missing = EXPECTED.filter((flag) => !units.includes(flag));
    expect(missing).toEqual([]);

    // `[Quadlet] DefaultDependencies=false` drops the wait for the network, and `[Install]` keeps its keys.
    const unit = (name: string) => units.split(`---${name}.service---`)[1]?.split("\n---")[0] ?? "";
    expect(unit("waiting")).toContain("After=podman-user-wait-network-online.service");
    expect(unit("wired")).not.toContain("podman-user-wait-network-online.service");
    expect(unit("wired")).toContain("[Install]");
    for (const key of [
      "WantedBy=default.target",
      "RequiredBy=multi-user.target",
      "UpheldBy=graphical.target",
      "Alias=wired-alias.service",
    ]) {
      expect(unit("wired")).toContain(key);
    }
  }),
  { tags: tags("generator") },
);
