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
}

/** The typed props a container and a pod have in common. */
export interface SharedTypedProps {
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

const entries = (record: Record<string, string> | undefined) =>
  Object.keys(record ?? {})
    .sort()
    .map((key) => `${key}=${record![key]}`);

const put = (
  section: Record<string, QuadletValue>,
  key: string,
  value: QuadletValue | undefined,
) => {
  if (value === undefined || (typeof value !== "string" && value.length === 0)) return;
  section[key] = value;
};

const portOf = (port: PortMapping) => {
  const protocol = port.protocol && port.protocol !== "tcp" ? `/${port.protocol}` : "";
  const host = port.hostIp ? `${port.hostIp}:` : "";
  // `ip::container` and a bare `container` both leave the host port to Podman.
  if (port.external === undefined || port.external === "") {
    return `${host}${port.hostIp ? ":" : ""}${port.internal}${protocol}`;
  }
  return `${host}${port.external}:${port.internal}${protocol}`;
};

const volumeOf = (mount: VolumeMount) => {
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

/** The keys a container and a pod share. */
export const renderShared = (props: SharedTypedProps): Record<string, QuadletValue> => {
  const section: Record<string, QuadletValue> = {};
  put(section, "PublishPort", props.ports?.map(portOf));
  put(section, "Network", props.networks?.map(networkOf));
  put(section, "Volume", props.volumes?.map(volumeOf));
  put(section, "HostName", props.hostname);
  put(section, "DNS", props.dns);
  return section;
};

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
  /** Replace the image's `ENTRYPOINT`. */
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

/** The keys of a `[Container]` section the typed props describe. */
export const renderContainer = (props: TypedContainerProps): Record<string, QuadletValue> => {
  const section = renderShared(props);
  put(section, "Exec", props.exec === undefined ? undefined : commandLine(props.exec));
  put(
    section,
    "Entrypoint",
    props.entrypoint === undefined ? undefined : commandLine(props.entrypoint),
  );
  put(
    section,
    "Environment",
    entries(props.environment).map((entry) => word(literal(entry))),
  );
  put(section, "EnvironmentFile", props.environmentFiles);
  put(section, "Secret", props.secrets?.map(secretOf));
  put(section, "Pod", props.pod === undefined ? undefined : refOf(props.pod));
  put(section, "User", props.user);
  put(section, "Group", props.group);
  put(section, "WorkingDir", props.workdir);
  put(
    section,
    "Tmpfs",
    props.tmpfs?.map((mount) => {
      const options = [
        ...(mount.size ? [`size=${mount.size}`] : []),
        ...(mount.mode ? [`mode=${mount.mode}`] : []),
      ];
      return `${mount.path}${options.length ? `:${options.join(",")}` : ""}`;
    }),
  );
  if (props.readOnly) section.ReadOnly = "true";
  put(section, "AddDevice", props.devices);
  put(section, "AddCapability", props.capabilities?.add);
  put(section, "DropCapability", props.capabilities?.drop);
  put(section, "Memory", props.memory);
  put(section, "Label", renderLabels(props.labels, secretVersions(props.secrets)));
  if (props.healthCheck) {
    const check = props.healthCheck;
    section.HealthCmd = shellLine(check.command);
    put(section, "HealthInterval", check.interval);
    put(section, "HealthTimeout", check.timeout);
    put(section, "HealthStartPeriod", check.startPeriod);
    if (check.retries !== undefined) section.HealthRetries = String(check.retries);
    put(section, "HealthOnFailure", check.onFailure);
  }
  put(section, "AutoUpdate", props.autoUpdate);
  return section;
};

/** The keys of a `[Pod]` section the typed props describe. */
export const renderPod = (props: SharedTypedProps): Record<string, QuadletValue> => {
  const section = renderShared(props);
  put(section, "Label", renderLabels(props.labels));
  return section;
};

/** The keys of a `[Kube]` section the typed props describe: only ports and networks are shared with containers. */
export const renderKube = (
  props: Pick<SharedTypedProps, "ports" | "networks">,
): Record<string, QuadletValue> => {
  const { PublishPort, Network } = renderShared(props);
  const section: Record<string, QuadletValue> = {};
  put(section, "PublishPort", PublishPort);
  put(section, "Network", Network);
  return section;
};

/** Typed keys first, the raw section on top: a key set in both is the raw one, whole. */
export const mergeSections = (
  typed: Record<string, QuadletValue>,
  raw: QuadletSection | undefined,
): QuadletSection => ({ ...typed, ...raw });
