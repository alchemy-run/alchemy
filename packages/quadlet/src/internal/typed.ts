import type { QuadletSection, QuadletValue } from "./quadlet.ts";

/**
 * Another Quadlet file, by `ref` (`data.volume`) or as the resource that
 * owns it. A resource passes its own `ref`, which also orders the units.
 */
export type QuadletRef = string | { readonly ref: string };

/** A Podman secret, by name or as the `Quadlet.Secret` resource that owns it. */
export type SecretRef = string | { readonly secretName: string; readonly secretId?: string };

/** A published port, shaped like `Docker.Container`'s port mapping. */
export interface PortMapping {
  /**
   * Port on the host. Leave it out and Podman picks a free one: read it back
   * with `podman port <container> <internal>`.
   */
  external?: number | string;
  /** Port inside the container. */
  internal: number | string;
  /** @default "tcp" */
  protocol?: "tcp" | "udp" | "sctp";
  /** Host address to bind. @default every address */
  hostIp?: string;
}

/** A volume or a bind mount. */
export interface VolumeMount {
  /**
   * A `Quadlet.Volume` (or its `ref`), a Podman volume name, or a host path:
   * a path starting with `/` or `.` is a bind mount.
   */
  source: QuadletRef;
  /** Mount point inside the container. */
  target: string;
  /** Mount read-only. @default false */
  readOnly?: boolean;
  /** Further mount options, such as `z`, `Z` or `U`. */
  options?: string[];
}

/** An in-memory mount. */
export interface TmpfsMount {
  /** Mount point inside the container. */
  path: string;
  /** Size, such as `64m`. */
  size?: string;
  /** POSIX mode, such as `1777`. */
  mode?: string;
}

/** A container's attachment to a network. */
export interface NetworkAttachment {
  /** A `Quadlet.Network` (or its `ref`), or a network name such as `host`. */
  network: QuadletRef;
  /** Names the container answers to on this network. */
  aliases?: string[];
  /** Static IPv4 address from the network's subnet. */
  ip?: string;
  /** Static IPv6 address. */
  ip6?: string;
}

/** A secret exposed to the container. */
export interface SecretMount {
  /** The secret: a `Quadlet.Secret` or its name. */
  secret: SecretRef;
  /**
   * `env` sets an environment variable named by `target`; `mount` writes a
   * file. @default "mount"
   */
  type?: "env" | "mount";
  /** The variable name for `env`; the file name under `/run/secrets` for `mount`. */
  target?: string;
  /** File mode for `mount`, such as `0400`. */
  mode?: string;
  /** Owner of the mounted file. */
  uid?: string;
  /** Group of the mounted file. */
  gid?: string;
}

/** What systemd and Podman do when the health check fails. */
export type HealthOnFailure = "none" | "kill" | "restart" | "stop";

export interface HealthCheck {
  /**
   * The command that probes the container. Podman runs it through the
   * container's shell: a string is the shell command, an array is quoted for you.
   */
  command: string | string[];
  /** Time between probes, such as `30s`. */
  interval?: string;
  /** Time before a probe counts as failed. */
  timeout?: string;
  /** Failures before the container is unhealthy. */
  retries?: number;
  /** Grace period before failures count. */
  startPeriod?: string;
  /** What to do when the container turns unhealthy. */
  onFailure?: HealthOnFailure;
  /**
   * A probe that runs until it succeeds, before the regular check starts. With
   * `notify: "healthy"`, the unit is ready once it passes.
   */
  startup?: StartupHealthCheck;
  /** Where Podman stores health check logs: `local`, `file` or `none`. */
  logDestination?: string;
  /** How many health check attempts Podman keeps in its log. */
  maxLogCount?: number;
  /** The most characters Podman keeps of one health check's output. */
  maxLogSize?: number;
}

/** The startup probe of a {@link HealthCheck}. */
export interface StartupHealthCheck {
  /** The probe, as for {@link HealthCheck.command}. */
  command: string | string[];
  /** Time between startup probes, such as `1s`. */
  interval?: string;
  /** Failures before Podman restarts the container. */
  retries?: number;
  /** Successes needed before the regular check takes over. */
  successes?: number;
  /** Time before one startup probe counts as failed. */
  timeout?: string;
}

/** Options every Quadlet file accepts. */
export interface CommonTypedProps {
  /** `containers.conf` modules to load for this unit (`ContainersConfModule=`). */
  containersConfModules?: string[];
  /**
   * Arguments passed between `podman` and its subcommand (`GlobalArgs=`), such
   * as `--log-level=debug`. Each entry is one argument.
   */
  globalArgs?: string[];
  /**
   * Arguments appended to the `podman` command (`PodmanArgs=`), for a flag the
   * typed props do not cover. Each entry is one argument.
   */
  podmanArgs?: string[];
}

/** The typed props a container and a pod have in common. */
export interface SharedTypedProps extends CommonTypedProps {
  /** Ports published on the host. */
  ports?: PortMapping[];
  /**
   * Networks to join. A `Quadlet.Network` (or its `ref`) also orders this unit
   * after it; a plain name such as `host` is passed through.
   */
  networks?: Array<QuadletRef | NetworkAttachment>;
  /** Volumes and bind mounts. */
  volumes?: VolumeMount[];
  /** Labels on the Podman object. */
  labels?: Record<string, string>;
  /** Hostname inside the container or pod. */
  hostname?: string;
  /** DNS servers. */
  dns?: string[];
  /** DNS search domains. `.` clears the defaults. */
  dnsSearch?: string[];
  /** DNS resolver options, such as `ndots:2`. */
  dnsOptions?: string[];
  /** Extra `/etc/hosts` entries: host name to address. */
  addHosts?: Record<string, string>;
  /** The user namespace mode, such as `auto`, `keep-id` or `host`. */
  userns?: string;
}

const refOf = (value: QuadletRef) => (typeof value === "string" ? value : value.ref);

const secretNameOf = (value: SecretRef) => (typeof value === "string" ? value : value.secretName);

/** Neutralize what systemd expands in a unit value: `%` specifiers and `$` variables. */
// A function replacer: in a replacement string `$$` means one `$`, which would escape nothing.
const literal = (value: string) => value.replaceAll("%", () => "%%").replaceAll("$", () => "$$");

/** A word systemd splits on whitespace: quote it when it would split or unquote. */
const word = (value: string) =>
  value === "" || /[\s"'\\]/.test(value)
    ? `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
    : value;

/** One command line from its words, each quoted for systemd. */
export const commandLine = (value: string | readonly string[]) =>
  typeof value === "string" ? value : value.map((part) => word(literal(part))).join(" ");

const shellWord = (value: string) =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;

/** A shell command from its words: `HealthCmd=` runs through `sh -c`, so each word is quoted for the shell. */
export const shellLine = (value: string | readonly string[]) =>
  typeof value === "string" ? value : literal(value.map(shellWord).join(" "));

/** Sort `[key, value]` pairs by key, the order a Quadlet file is rendered in. */
const byKey = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]) =>
  a < b ? -1 : a > b ? 1 : 0;

const entries = (record: Record<string, string> | undefined) =>
  Object.entries(record ?? {})
    .sort(byKey)
    .map(([key, value]) => `${key}=${value}`);

/** A section from the keys that are set: `undefined` and empty lists are left out. */
const compact = (keys: Record<string, QuadletValue | undefined>): Record<string, QuadletValue> =>
  Object.fromEntries(
    Object.entries(keys).filter(
      (entry): entry is [string, QuadletValue] =>
        entry[1] !== undefined && (typeof entry[1] === "string" || entry[1].length > 0),
    ),
  );

const portOf = (port: PortMapping) => {
  const protocol = port.protocol && port.protocol !== "tcp" ? `/${port.protocol}` : "";
  const host = port.hostIp ? `${port.hostIp}:` : "";
  // `ip::container` and a bare `container` both leave the host port to Podman.
  if (port.external === undefined || port.external === "") {
    return `${host}${port.hostIp ? ":" : ""}${port.internal}${protocol}`;
  }
  return `${host}${port.external}:${port.internal}${protocol}`;
};

export const volumeOf = (mount: VolumeMount) => {
  const flags = [...(mount.readOnly ? ["ro"] : []), ...(mount.options ?? [])];
  return `${refOf(mount.source)}:${mount.target}${flags.length ? `:${flags.join(",")}` : ""}`;
};

const networkOf = (entry: QuadletRef | NetworkAttachment) => {
  if (typeof entry === "string" || "ref" in entry) return refOf(entry);
  const options = [
    ...(entry.aliases ?? []).map((alias) => `alias=${alias}`),
    ...(entry.ip ? [`ip=${entry.ip}`] : []),
    ...(entry.ip6 ? [`ip6=${entry.ip6}`] : []),
  ];
  return `${refOf(entry.network)}${options.length ? `:${options.join(",")}` : ""}`;
};

/** Arguments are words systemd splits on whitespace: each is quoted whole. */
const argsOf = (args: readonly string[] | undefined) => args?.map((arg) => word(literal(arg)));

/** The keys every Quadlet file accepts. */
export const renderCommon = (props: CommonTypedProps): Record<string, QuadletValue> =>
  compact({
    ContainersConfModule: props.containersConfModules,
    GlobalArgs: argsOf(props.globalArgs),
    PodmanArgs: argsOf(props.podmanArgs),
  });

/** The keys a container and a pod share. */
export const renderShared = (props: SharedTypedProps): Record<string, QuadletValue> => ({
  ...renderCommon(props),
  ...compact({
    PublishPort: props.ports?.map(portOf),
    Network: props.networks?.map(networkOf),
    Volume: props.volumes?.map(volumeOf),
    HostName: props.hostname,
    DNS: props.dns,
    DNSSearch: props.dnsSearch,
    DNSOption: props.dnsOptions,
    AddHost: Object.entries(props.addHosts ?? {})
      .sort(byKey)
      .map(([host, address]) => `${host}:${address}`),
    UserNS: props.userns,
  }),
});

/** `key=value` words for keys systemd splits on whitespace (`Environment=`, `Label=`, `BuildArg=`), sorted by key. */
export const assignments = (record: Record<string, string> | undefined) =>
  entries(record).map((entry) => word(literal(entry)));

/** `Label=` is split on whitespace: each `key=value` is one quoted word. */
export const renderLabels = (labels: Record<string, string> | undefined, extra: string[] = []) =>
  [...entries(labels), ...extra].map((label) => word(literal(label)));

/** The typed props of a `.container` file. */
export interface TypedContainerProps extends SharedTypedProps {
  /** The command to run, replacing the image's `CMD`. A string is the command line as systemd parses it; an array is quoted for you. */
  exec?: string | string[];
  /**
   * Replace the image's `ENTRYPOINT`. An array is the executable and its
   * arguments; a string is passed to Podman as is, so it is one executable, or
   * a JSON array you wrote yourself.
   */
  entrypoint?: string | string[];
  /**
   * Environment variables. They are written to the unit file and show in
   * `systemctl show`: put credentials in `secrets`.
   */
  environment?: Record<string, string>;
  /** Files of `KEY=value` lines, read on the host. */
  environmentFiles?: string[];
  /**
   * Podman secrets to expose. A `Quadlet.Secret` passed whole restarts the
   * container when the secret is rotated, since the container only reads its
   * secrets at start.
   */
  secrets?: Array<SecretRef | SecretMount>;
  /** The pod to join: a `Quadlet.Pod` or its `ref`. */
  pod?: QuadletRef;
  /** User, as `name`, `uid` or `uid:gid`. */
  user?: string;
  /** Group, as `name` or `gid`. */
  group?: string;
  /** Working directory inside the container. */
  workdir?: string;
  /** In-memory mounts. */
  tmpfs?: TmpfsMount[];
  /** Mount the container's root filesystem read-only. */
  readOnly?: boolean;
  /** Host devices to expose, as `/dev/x[:/dev/y][:rwm]`. */
  devices?: string[];
  /** Linux capabilities to add or drop. */
  capabilities?: { add?: string[]; drop?: string[] };
  /** Memory limit, such as `512m`. */
  memory?: string;
  /** Health check, run by Podman and reported to systemd. */
  healthCheck?: HealthCheck;
  /** Let `podman auto-update` replace the container when its image changes. */
  autoUpdate?: "registry" | "local";
  /**
   * When systemd considers the unit started. `true` waits for the container to
   * send `sd_notify` itself, `"healthy"` waits for its health check to pass, and
   * `false` is as soon as the container runs.
   * @default false
   */
  notify?: boolean | "healthy";
  /** The signal that stops the container, such as `SIGQUIT`. @default the image's `STOPSIGNAL`, else `SIGTERM` */
  stopSignal?: string;
  /** Seconds to wait for the container to stop before Podman kills it. @default 10 */
  stopTimeout?: number;
  /** When Podman pulls the image: `always`, `missing`, `never` or `newer`. @default "missing" */
  pull?: "always" | "missing" | "never" | "newer";
  /** Resource limits, such as `{ nofile: "1024:2048" }`. */
  ulimits?: Record<string, string>;
  /** Namespaced kernel parameters, such as `{ "net.core.somaxconn": "1024" }`. */
  sysctls?: Record<string, string>;
  /** Size of `/dev/shm`, such as `256m`. */
  shmSize?: string;
  /** The most processes the container may run. `-1` is unlimited. */
  pidsLimit?: number;
  /** OCI annotations on the container. */
  annotations?: Record<string, string>;
  /** The Podman log driver, such as `journald` or `k8s-file`. */
  logDriver?: string;
  /** Log driver options, such as `{ max-size: "10m" }`. */
  logOptions?: Record<string, string>;
  /** Run a minimal init as PID 1, to forward signals and reap zombies. */
  runInit?: boolean;
  /** Forbid the container's processes from gaining privileges through setuid or capabilities. */
  noNewPrivileges?: boolean;
  /** The container's time zone, such as `Europe/Paris`, or `local`. */
  timezone?: string;
  /** Supplementary groups, by name or id. `keep-groups` keeps the user's own. */
  groupAdd?: string[];
  /** The seccomp profile: a path to a JSON profile, or `unconfined`. */
  seccompProfile?: string;
  /** Mounts in `podman run --mount` syntax, such as `type=bind,source=/a,destination=/b`. */
  mounts?: string[];
  /** Start the container together with its pod. @default true */
  startWithPod?: boolean;
  /** What `systemctl reload` does: run a command in the container, or send it a signal. */
  reload?: { command: string | string[] } | { signal: string };
  /**
   * SELinux label separation. Turn it off, or set the label's `type`, `level`
   * or `fileType`, or let the container run its own labels with `nested`.
   */
  securityLabel?: {
    /** Turn label separation off for the container. */
    disable?: boolean;
    /** The label type of the container's processes. */
    type?: string;
    /** The label level of the container's processes. */
    level?: string;
    /** The label type of the container's files. */
    fileType?: string;
    /** Let labels work inside the container, so it can separate the containers it creates. */
    nested?: boolean;
  };
  /** The AppArmor profile. `unconfined` turns confinement off. */
  appArmor?: string;
  /** Paths the container cannot read, such as `/proc/kcore`. */
  mask?: string[];
  /** Paths to expose that Podman masks by default, or `"ALL"` for every one. Shell globs such as `/proc/*` are allowed. */
  unmask?: string[] | "ALL";
  /** The umask inside the container. @default "0022" */
  umask?: string;
  /** With `readOnly`, mount a writable tmpfs on `/dev`, `/dev/shm`, `/run`, `/tmp` and `/var/tmp`. @default true */
  readOnlyTmpfs?: boolean;
  /** UID mappings for a new user namespace, as `container_uid:from_uid:amount`. */
  uidMap?: string[];
  /** GID mappings for a new user namespace, as `container_gid:from_gid:amount`. */
  gidMap?: string[];
  /** The name of a map in `/etc/subuid` for a new user namespace. */
  subUidMap?: string;
  /** The name of a map in `/etc/subgid` for a new user namespace. */
  subGidMap?: string;
  /** How the container uses cgroups. Quadlet's default is `split`, not Podman's `enabled`. @default "split" */
  cgroupsMode?: "enabled" | "disabled" | "no-conmon" | "split";
  /** Pass the host's environment variables into the container. */
  environmentHost?: boolean;
  /** Ports, or ranges such as `"50-59"`, to expose from the container without publishing them. */
  exposeHostPorts?: Array<number | string>;
  /** Pass the proxy variables (`http_proxy`, `no_proxy`, …) of the Podman process into the container. */
  httpProxy?: boolean;
  /** How Podman treats the volumes an image declares. @default "anonymous" */
  imageVolume?: "anonymous" | "tmpfs" | "ignore";
  /**
   * Run a directory on the host as the container's root filesystem, instead
   * of an image. It is an image source beside `image`, `context` and `main`,
   * and the same `podman run --rootfs` syntax applies, including overlay mounts.
   */
  rootfs?: string;
}

const secretOf = (entry: SecretRef | SecretMount) => {
  if (typeof entry === "string" || "secretName" in entry) return secretNameOf(entry);
  const options = [
    ...(entry.type ? [`type=${entry.type}`] : []),
    ...(entry.target ? [`target=${entry.target}`] : []),
    ...(entry.mode ? [`mode=${entry.mode}`] : []),
    ...(entry.uid ? [`uid=${entry.uid}`] : []),
    ...(entry.gid ? [`gid=${entry.gid}`] : []),
  ];
  return [secretNameOf(entry.secret), ...options].join(",");
};

/** Label that changes when a secret is rewritten, so the container's file changes and it restarts. */
const secretVersions = (secrets: TypedContainerProps["secrets"]) =>
  (secrets ?? []).flatMap((entry) => {
    const ref = typeof entry === "string" || "secretName" in entry ? entry : entry.secret;
    return typeof ref === "string" || ref.secretId === undefined
      ? []
      : [`alchemy::secret::${ref.secretName}=${ref.secretId}`];
  });

const tmpfsOf = (mount: TmpfsMount) => {
  const options = [
    ...(mount.size ? [`size=${mount.size}`] : []),
    ...(mount.mode ? [`mode=${mount.mode}`] : []),
  ];
  return `${mount.path}${options.length ? `:${options.join(",")}` : ""}`;
};

/** A number or boolean key's value, `undefined` when it is not set. */
const text = (value: number | boolean | string | undefined) =>
  value === undefined ? undefined : String(value);

const renderHealthCheck = (check: HealthCheck | undefined) =>
  check === undefined
    ? {}
    : compact({
        HealthCmd: shellLine(check.command),
        HealthInterval: check.interval,
        HealthTimeout: check.timeout,
        HealthStartPeriod: check.startPeriod,
        HealthRetries: text(check.retries),
        HealthOnFailure: check.onFailure,
        HealthLogDestination: check.logDestination,
        HealthMaxLogCount: text(check.maxLogCount),
        HealthMaxLogSize: text(check.maxLogSize),
        HealthStartupCmd:
          check.startup === undefined ? undefined : shellLine(check.startup.command),
        HealthStartupInterval: check.startup?.interval,
        HealthStartupRetries: text(check.startup?.retries),
        HealthStartupSuccess: text(check.startup?.successes),
        HealthStartupTimeout: check.startup?.timeout,
      });

const renderReload = (reload: TypedContainerProps["reload"]) =>
  compact({
    ReloadCmd: reload !== undefined && "command" in reload ? shellLine(reload.command) : undefined,
    ReloadSignal: reload !== undefined && "signal" in reload ? reload.signal : undefined,
  });

/** The keys of a `[Container]` section the typed props describe. */
export const renderContainer = (props: TypedContainerProps): Record<string, QuadletValue> => ({
  ...renderShared(props),
  ...compact({
    Exec: props.exec === undefined ? undefined : commandLine(props.exec),
    // Podman's `--entrypoint` is one string, not a word list: more than one word is a JSON array.
    Entrypoint:
      props.entrypoint === undefined
        ? undefined
        : typeof props.entrypoint === "string"
          ? props.entrypoint
          : literal(JSON.stringify(props.entrypoint)),
    Environment: entries(props.environment).map((entry) => word(literal(entry))),
    EnvironmentFile: props.environmentFiles,
    Secret: props.secrets?.map(secretOf),
    Pod: props.pod === undefined ? undefined : refOf(props.pod),
    User: props.user,
    Group: props.group,
    WorkingDir: props.workdir,
    Tmpfs: props.tmpfs?.map(tmpfsOf),
    ReadOnly: props.readOnly ? "true" : undefined,
    AddDevice: props.devices,
    AddCapability: props.capabilities?.add,
    DropCapability: props.capabilities?.drop,
    Memory: props.memory,
    Label: renderLabels(props.labels, secretVersions(props.secrets)),
    AutoUpdate: props.autoUpdate,
    Notify: text(props.notify),
    StopSignal: props.stopSignal,
    StopTimeout: text(props.stopTimeout),
    Pull: props.pull,
    Ulimit: assignments(props.ulimits),
    Sysctl: assignments(props.sysctls),
    ShmSize: props.shmSize,
    PidsLimit: text(props.pidsLimit),
    Annotation: assignments(props.annotations),
    LogDriver: props.logDriver,
    LogOpt: assignments(props.logOptions),
    RunInit: text(props.runInit),
    NoNewPrivileges: text(props.noNewPrivileges),
    Timezone: props.timezone,
    GroupAdd: props.groupAdd,
    SeccompProfile: props.seccompProfile,
    Mount: props.mounts?.map(literal),
    StartWithPod: text(props.startWithPod),
    AppArmor: props.appArmor,
    Mask: props.mask?.join(":"),
    Unmask: Array.isArray(props.unmask) ? props.unmask.join(":") : props.unmask,
    Umask: props.umask,
    ReadOnlyTmpfs: text(props.readOnlyTmpfs),
    UIDMap: props.uidMap,
    GIDMap: props.gidMap,
    SubUIDMap: props.subUidMap,
    SubGIDMap: props.subGidMap,
    CgroupsMode: props.cgroupsMode,
    EnvironmentHost: text(props.environmentHost),
    ExposeHostPort: props.exposeHostPorts?.map(String),
    HttpProxy: text(props.httpProxy),
    ImageVolume: props.imageVolume,
    Rootfs: props.rootfs,
    SecurityLabelDisable: text(props.securityLabel?.disable),
    SecurityLabelType: props.securityLabel?.type,
    SecurityLabelLevel: props.securityLabel?.level,
    SecurityLabelFileType: props.securityLabel?.fileType,
    SecurityLabelNested: text(props.securityLabel?.nested),
  }),
  ...renderHealthCheck(props.healthCheck),
  ...renderReload(props.reload),
});

/** The typed props of a `.pod` file. */
export interface TypedPodProps extends SharedTypedProps {
  /** What the pod does when its last container exits: `stop` or `continue`. @default "stop" */
  exitPolicy?: "stop" | "continue";
  /** Size of `/dev/shm`, shared by the pod's containers, such as `256m`. */
  shmSize?: string;
  /** Seconds to wait for the pod's containers to stop before Podman kills them. */
  stopTimeout?: number;
}

/** The keys of a `[Pod]` section the typed props describe. */
export const renderPod = (props: TypedPodProps): Record<string, QuadletValue> => ({
  ...renderShared(props),
  ...compact({
    Label: renderLabels(props.labels),
    ExitPolicy: props.exitPolicy,
    ShmSize: props.shmSize,
    StopTimeout: text(props.stopTimeout),
  }),
});

/** The typed props of a `.kube` file. */
export interface TypedKubeProps extends CommonTypedProps {
  /** Ports published on the host. */
  ports?: PortMapping[];
  /** Networks to join, as for a container. */
  networks?: Array<QuadletRef | NetworkAttachment>;
  /**
   * The unit's exit code when a container fails: `all` fails only if every
   * container does, `any` if one does, `none` never.
   * @default "none"
   */
  exitCodePropagation?: "all" | "any" | "none";
  /** Remove volumes too when the unit stops (`podman kube down --force`). */
  kubeDownForce?: boolean;
  /** The Podman log driver, such as `journald`. */
  logDriver?: string;
  /** The user namespace mode, such as `auto`. */
  userns?: string;
}

/** The keys of a `[Kube]` section the typed props describe. */
export const renderKube = (props: TypedKubeProps): Record<string, QuadletValue> => {
  const { PublishPort, Network } = renderShared(props);
  return {
    ...renderCommon(props),
    ...compact({
      PublishPort,
      Network,
      ExitCodePropagation: props.exitCodePropagation,
      KubeDownForce: text(props.kubeDownForce),
      LogDriver: props.logDriver,
      UserNS: props.userns,
    }),
  };
};

/** One subnet of a network, with the gateway and address range that belong to it. */
export interface NetworkSubnet {
  /** The subnet in CIDR notation, such as `10.89.0.0/24`. */
  subnet: string;
  /** The gateway containers use. Podman picks the subnet's first address when it is left out. */
  gateway?: string;
  /** The addresses containers are given, in CIDR notation, such as `10.89.0.128/25`. */
  ipRange?: string;
}

/** The typed props of a `.network` file. */
export interface TypedNetworkProps extends CommonTypedProps {
  /** The network driver. @default "bridge" */
  driver?: "bridge" | "macvlan" | "ipvlan";
  /**
   * The network's subnets. Podman pairs the gateways and ranges with the
   * subnets by position, so either every entry sets `gateway` or none does,
   * and the same for `ipRange`.
   */
  subnets?: NetworkSubnet[];
  /** Give the network IPv6 addresses as well as IPv4. */
  ipv6?: boolean;
  /** Cut the network off from the outside: containers on it cannot reach beyond it. */
  internal?: boolean;
  /** Turn off the network's DNS, so containers cannot resolve each other by name. */
  disableDns?: boolean;
  /** DNS servers for containers on this network. */
  dns?: string[];
  /** How addresses are handed out: `host-local`, `dhcp` or `none`. @default "host-local" */
  ipamDriver?: "host-local" | "dhcp" | "none";
  /** The bridge's name, or for `macvlan` and `ipvlan` the parent interface. */
  interfaceName?: string;
  /** Driver options, such as `{ mtu: "1400", isolate: "true" }`. */
  options?: Record<string, string>;
  /** Labels on the network. */
  labels?: Record<string, string>;
  /** Remove the network when its service stops. */
  deleteOnStop?: boolean;
}

/**
 * Why a network's subnets cannot be written, or `undefined` when they can.
 * Quadlet writes `Subnet=`, `Gateway=` and `IPRange=` as separate lists that
 * Podman pairs by position: a gateway for only some subnets would attach to the wrong one.
 */
export const subnetProblem = (subnets: ReadonlyArray<NetworkSubnet> | undefined) => {
  const unpaired = (field: "gateway" | "ipRange") => {
    const set = (subnets ?? []).filter((entry) => entry[field] !== undefined).length;
    return set !== 0 && set !== (subnets ?? []).length;
  };
  return unpaired("gateway")
    ? "Podman pairs gateways with subnets by position: set 'gateway' on every subnet, or on none."
    : unpaired("ipRange")
      ? "Podman pairs ranges with subnets by position: set 'ipRange' on every subnet, or on none."
      : undefined;
};

/** The keys of a `[Network]` section the typed props describe. */
export const renderNetwork = (props: TypedNetworkProps): Record<string, QuadletValue> => ({
  ...renderCommon(props),
  ...compact({
    Driver: props.driver,
    Subnet: props.subnets?.map((entry) => entry.subnet),
    Gateway: props.subnets?.flatMap((entry) =>
      entry.gateway === undefined ? [] : [entry.gateway],
    ),
    IPRange: props.subnets?.flatMap((entry) =>
      entry.ipRange === undefined ? [] : [entry.ipRange],
    ),
    IPv6: text(props.ipv6),
    Internal: text(props.internal),
    DisableDNS: text(props.disableDns),
    DNS: props.dns,
    IPAMDriver: props.ipamDriver,
    InterfaceName: props.interfaceName,
    // One `--opt` per line: Quadlet does not split a value on commas.
    Options: entries(props.options).map(literal),
    Label: renderLabels(props.labels),
    NetworkDeleteOnStop: text(props.deleteOnStop),
  }),
});

/** The typed props of a `.volume` file. */
export interface TypedVolumeProps extends CommonTypedProps {
  /** The volume driver: `local`, `image`, or a plugin. @default "local" */
  driver?: string;
  /**
   * The image the volume is a copy of: a `Quadlet.Image` (or its `ref`), or an
   * image name. Needs `driver: "image"`. A `.build` is not accepted: Quadlet
   * resolves only `.image` units here.
   */
  image?: QuadletRef;
  /** The device to mount, such as `/dev/sdb1` or `tmpfs`. */
  device?: string;
  /** The device's filesystem type, as for `mount -t`. */
  type?: string;
  /** Mount options, as for `mount -o`, such as `uid=1000,size=64m`. */
  mountOptions?: string;
  /** The user that owns the volume's mount point. Not passed to `mount`. */
  uid?: number;
  /** The group that owns the volume's mount point. Not passed to `mount`. */
  gid?: number;
  /** The user passed to `mount` as `uid=`, by name or id. */
  user?: string | number;
  /** The group passed to `mount` as `gid=`, by name or id. */
  group?: string | number;
  /** Copy the image's files into the volume the first time it is used. */
  copy?: boolean;
  /** Labels on the volume. */
  labels?: Record<string, string>;
}

/** The keys of a `[Volume]` section the typed props describe. */
export const renderVolume = (props: TypedVolumeProps): Record<string, QuadletValue> => ({
  ...renderCommon(props),
  ...compact({
    Driver: props.driver,
    Image: props.image === undefined ? undefined : refOf(props.image),
    Device: props.device,
    Type: props.type,
    Options: props.mountOptions,
    UID: text(props.uid),
    GID: text(props.gid),
    User: text(props.user),
    Group: text(props.group),
    Copy: text(props.copy),
    Label: renderLabels(props.labels),
  }),
});

/**
 * A secret a build reads, as `podman build --secret`. It names a file or an
 * environment variable of the machine that builds: a `Quadlet.Secret` is not
 * visible to the build.
 */
export type BuildSecret =
  | {
      /** The id the Dockerfile mounts it by (`RUN --mount=type=secret,id=…`). */
      id: string;
      /** Path, on the host, of the file that holds the secret. */
      src: string;
    }
  | {
      /** The id the Dockerfile mounts it by. */
      id: string;
      /** Environment variable of the build unit that holds the secret, set with `service.Environment`. */
      env: string;
    };

/** The typed props of a `.build` file beyond the image's own settings. */
export interface TypedBuildProps extends CommonTypedProps {
  /**
   * Build for this operating system. A `[Build]` section has no key for it, so
   * Alchemy passes `--os` through `PodmanArgs=`.
   * @default the host's
   */
  os?: string;
  /** The network the build's `RUN` steps use: a `Quadlet.Network` (or its `ref`), or a mode such as `host`. */
  network?: QuadletRef;
  /** Volumes and bind mounts available during `RUN` steps. */
  volumes?: VolumeMount[];
  /** Environment variables set in the built image. */
  environment?: Record<string, string>;
  /** OCI annotations on the image. */
  annotations?: Record<string, string>;
  /** DNS servers for the build's `RUN` steps. */
  dns?: string[];
  /** Verify the registry's TLS certificate for base images. @default true */
  tlsVerify?: boolean;
  /** Times to retry a failed pull of a base image. */
  retry?: number;
  /** Delay between retries, such as `10s`. */
  retryDelay?: string;
  /** Remove intermediate containers even when the build fails. @default true */
  forceRm?: boolean;
  /** Path, on the host, of an alternate `.containerignore`. */
  ignoreFile?: string;
  /** Supplementary groups for the build's `RUN` steps. */
  groupAdd?: string[];
  /** Secrets the Dockerfile mounts during a `RUN` step. */
  secrets?: BuildSecret[];
}

/** The keys of a `[Build]` section the typed props describe. */
export const renderBuild = (props: TypedBuildProps): Record<string, QuadletValue> => ({
  ...renderCommon(props),
  ...compact({
    PodmanArgs: [
      ...(props.os === undefined ? [] : [`--os=${props.os}`]),
      ...(argsOf(props.podmanArgs) ?? []),
    ],
    Network: props.network === undefined ? undefined : refOf(props.network),
    Volume: props.volumes?.map(volumeOf),
    Environment: assignments(props.environment),
    Annotation: assignments(props.annotations),
    DNS: props.dns,
    TLSVerify: text(props.tlsVerify),
    Retry: text(props.retry),
    RetryDelay: props.retryDelay,
    ForceRM: text(props.forceRm),
    IgnoreFile: props.ignoreFile,
    GroupAdd: props.groupAdd,
    Secret: props.secrets?.map((secret) =>
      "src" in secret ? `id=${secret.id},src=${secret.src}` : `id=${secret.id},env=${secret.env}`,
    ),
  }),
});

/** The typed props `.image` and `.artifact` files share beyond their pull settings. */
export interface TypedPullProps extends CommonTypedProps {
  /** Path, on the host, of a key that decrypts an encrypted image or artifact. */
  decryptionKey?: string;
}

/** The keys of an `[Image]` or `[Artifact]` section these props describe. */
export const renderPull = (props: TypedPullProps): Record<string, QuadletValue> => ({
  ...renderCommon(props),
  ...compact({ DecryptionKey: props.decryptionKey }),
});

/**
 * What systemd does with the unit when its target is reached: the `[Install]`
 * keys Quadlet honors. A unit that is `enabled` starts at boot through the
 * targets named here.
 */
export interface QuadletInstall {
  /** Targets that start this unit, such as `multi-user.target`. @default "multi-user.target" (`default.target` for a `user` unit) */
  wantedBy?: string[];
  /** Targets that require this unit: they fail when it does. */
  requiredBy?: string[];
  /** Targets that keep this unit running, restarting it when it stops. */
  upheldBy?: string[];
  /** Further names the unit answers to. */
  alias?: string[];
}

/** The keys of an `[Install]` section these props describe. */
export const renderInstall = (install: QuadletInstall): Record<string, QuadletValue> =>
  compact({
    WantedBy: install.wantedBy,
    RequiredBy: install.requiredBy,
    UpheldBy: install.upheldBy,
    Alias: install.alias,
  });

/** Settings of Quadlet itself, rendered as the `[Quadlet]` section. */
export interface QuadletSettings {
  /**
   * Quadlet makes a unit wait for the network by default, so a pull can reach
   * its registry. `false` leaves that out, for a unit that needs no network or
   * orders itself with `unit`.
   * @default true
   */
  defaultDependencies?: boolean;
  /**
   * How a unit depends on the paths it mounts: `Requires` stops it when a mount
   * goes away, `Wants` does not. `Wants` needs systemd 256 or later.
   */
  setMountsDependency?: "Requires" | "Wants";
}

/** The keys of a `[Quadlet]` section these settings describe. */
export const renderQuadlet = (settings: QuadletSettings): Record<string, QuadletValue> =>
  compact({
    DefaultDependencies: text(settings.defaultDependencies),
    SetMountsDependency: settings.setMountsDependency,
  });

/** Typed keys first, the raw section on top: a key set in both is the raw one, whole. */
export const mergeSections = (
  typed: Record<string, QuadletValue>,
  raw: QuadletSection | undefined,
): QuadletSection => ({ ...typed, ...raw });
