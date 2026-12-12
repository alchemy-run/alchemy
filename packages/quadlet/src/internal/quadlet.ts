import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved, stripEffects } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { createPhysicalName } from "alchemy/PhysicalName";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import { sha256 } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import {
  describeHost,
  hostIdentity,
  normalizeHost,
  QUADLET_CONCURRENCY,
  QuadletTransports,
  type QuadletHostError,
  type HostInput,
  type QuadletHost,
  type Transport,
} from "./host.ts";
import {
  drifted,
  inspectSecret,
  removeSecret,
  SECRET_INSTANCE_LABEL,
  storeSecret,
} from "./secret.ts";
import {
  removeStaged,
  stageDirOf,
  stagedExists,
  type QuadletStageError,
  type Staged,
} from "./stage.ts";
import {
  command,
  makePodman,
  makeSystemctl,
  type PodmanKind,
  type UnitScope,
  type UnitState,
} from "./systemctl.ts";
import { mergeSections, renderQuadlet, type QuadletSettings } from "./typed.ts";

/** A Quadlet key's value. An array renders the key once per entry, as `Environment=` and `PublishPort=` allow. */
export type QuadletValue = string | ReadonlyArray<string>;

/** Keys of one Quadlet section, rendered in sorted order. */
export type QuadletSection = Record<string, QuadletValue>;

/** Props every Quadlet file shares. */
export interface QuadletProps {
  /**
   * Name of the file, without its extension. The file is `<name>.<kind>` and
   * changing it replaces the resource.
   * @default Generated from the stack, stage and logical id, lowercase and at most 63 characters.
   */
  name?: string;
  /** Keys of the `[Unit]` section, such as `After` and `Requires`. */
  unit?: QuadletSection;
  /** Keys of the `[Service]` section, such as `Restart` and `TimeoutStartSec`. */
  service?: QuadletSection;
  /**
   * Settings of Quadlet's generator, written to the `[Quadlet]` section: turn
   * off the default wait for the network, or change how the unit depends on its mounts.
   */
  quadlet?: QuadletSettings;
  /**
   * `system` manages the machine's units and `user` the login user's, with
   * `systemctl --user`. A user manager needs a login session or lingering.
   * @default "system"
   */
  scope?: UnitScope;
  /**
   * Directory the file lives in.
   * @default "/etc/containers/systemd" for `system`, `~/.config/containers/systemd` for `user`.
   */
  directory?: string;
  /**
   * The machine the file is written to: `ssh://user@host:port`, `user@host`, or
   * an object. Leave it out for the machine that runs the deploy. Changing it
   * replaces the resource.
   */
  host?: HostInput;
  /**
   * Keep the login user's systemd manager running when they have no session
   * (`loginctl enable-linger`). A `user` unit on a remote host stops when the
   * deploy's SSH session closes, and never starts at boot, unless it lingers.
   * It is not undone when the resource is destroyed, since other units share it.
   */
  linger?: boolean;
}

/** What every Quadlet resource reports. */
export interface QuadletAttributes {
  /** Absolute path of the file this resource owns, on its host. */
  path: string;
  /** The name, as in `<name>.<kind>`. */
  name: string;
  /** The generated systemd unit. */
  unitName: string;
  /** The Podman object the unit creates: `ContainerName=`, `PodName=`, `NetworkName=` or `VolumeName=`, else `systemd-<name>`. */
  objectName: string;
  /** How another Quadlet file refers to this one: `<name>.<kind>`. */
  ref: string;
  /** The systemd manager the unit belongs to. */
  scope: UnitScope;
  /** The machine the file is on, `undefined` for the one that runs the deploy. */
  host: QuadletHost | undefined;
  /** SHA-256 of the file Alchemy last wrote. */
  contentHash: string;
  /** SHA-256 of the file on disk when last observed. It differs from `contentHash` after an out-of-band edit. */
  observedHash: string;
  /** What systemd reports about the unit. */
  unitState: UnitState | undefined;
  /**
   * Directory on the host that holds files the unit needs beside its own: a
   * build context, a Kubernetes manifest, registry credentials. `undefined`
   * when it needs none. It is removed with the resource.
   */
  stagePath: string | undefined;
  /**
   * The `.build` file a container owns beside its own when it builds its image
   * from `context` or `dockerfile`. `undefined` when it runs a registry image.
   * `lookup` does not report it.
   */
  companion: CompanionAttributes | undefined;
}

/** A file a resource owns beside its own, and the unit it generates. */
export interface CompanionAttributes {
  /** Absolute path of the file, on the resource's host. */
  path: string;
  /** The generated systemd unit. */
  unitName: string;
  /** The Podman object the unit creates: the image tag of a build. */
  objectName: string;
  /** SHA-256 of the file Alchemy last wrote. */
  contentHash: string;
  /** Directory of the files the unit reads: the staged build context. */
  stagePath: string | undefined;
}

/** Props for `lookup`: find a Quadlet file this stack does not manage by its name. */
export interface QuadletLookup {
  /** Name of the file, without its extension. */
  name: string;
  /** The machine the file is on. @default the machine that runs the deploy */
  host?: HostInput;
  /** @default "system" */
  scope?: UnitScope;
  /** Directory the file lives in. @default the scope's Quadlet directory */
  directory?: string;
}

/** A unit's file could not be turned into a running unit. */
export class QuadletUnitError extends Data.TaggedError("QuadletUnitError")<{
  readonly path: string;
  readonly message: string;
  /** The error that caused this one, when there is one. */
  readonly cause?: unknown;
}> {}

/** A volume's options changed, which Quadlet cannot apply to the volume that exists. */
export class QuadletVolumeChangeError extends Data.TaggedError("QuadletVolumeChangeError")<{
  /** The volume's file name. Not `name`: that would shadow the error's own. */
  readonly volume: string;
  readonly message: string;
}> {}

/** A container's image source is missing, ambiguous or inconsistent. */
export class QuadletImageSourceError extends Data.TaggedError("QuadletImageSourceError")<{
  /** The container's file name. Not `name`: that would shadow the error's own. */
  readonly resource: string;
  readonly message: string;
}> {}

/** Props that cannot be written as a unit file: a combination Podman would misread or refuse. */
export class QuadletPropsError extends Data.TaggedError("QuadletPropsError")<{
  /** The resource's file name. Not `name`: that would shadow the error's own. */
  readonly resource: string;
  readonly message: string;
}> {}

/** A pod's name is also its hostname, which is longer than Linux allows. */
export class QuadletPodNameError extends Data.TaggedError("QuadletPodNameError")<{
  readonly resource: string;
  readonly message: string;
}> {}

export type Kind =
  | "container"
  | "pod"
  | "network"
  | "volume"
  | "image"
  | "build"
  | "kube"
  | "artifact";

interface KindInfo {
  /** The section the file's own keys live in. */
  readonly section: string;
  /** What `<name>` becomes in the generated unit: `<name><suffix>.service`. */
  readonly suffix: string;
  /** The key that names the Podman object the unit creates, if one key does. */
  readonly object: string | undefined;
  /** What the object is called when the file does not say: `systemd-<name>`. Without it the key is required. */
  readonly defaultObject: boolean;
  /** The `podman` subcommand that finds the object. `undefined` when the unit is not an object. */
  readonly podman: PodmanKind | undefined;
  /** Whether deleting the resource removes the object. A cached image or artifact is left for the next user. */
  readonly removesObject: boolean;
}

const KINDS = {
  container: {
    section: "Container",
    suffix: "",
    object: "ContainerName",
    defaultObject: true,
    podman: undefined,
    removesObject: false,
  },
  pod: {
    section: "Pod",
    suffix: "-pod",
    object: "PodName",
    defaultObject: true,
    podman: "pod",
    removesObject: true,
  },
  network: {
    section: "Network",
    suffix: "-network",
    object: "NetworkName",
    defaultObject: true,
    podman: "network",
    removesObject: true,
  },
  volume: {
    section: "Volume",
    suffix: "-volume",
    object: "VolumeName",
    defaultObject: true,
    podman: "volume",
    removesObject: true,
  },
  image: {
    section: "Image",
    suffix: "-image",
    object: "Image",
    defaultObject: false,
    podman: "image",
    removesObject: false,
  },
  build: {
    section: "Build",
    suffix: "-build",
    object: "ImageTag",
    defaultObject: false,
    podman: "image",
    removesObject: false,
  },
  kube: {
    section: "Kube",
    suffix: "",
    object: undefined,
    defaultObject: false,
    podman: undefined,
    removesObject: false,
  },
  artifact: {
    section: "Artifact",
    suffix: "-artifact",
    object: "Artifact",
    defaultObject: false,
    podman: "artifact",
    removesObject: false,
  },
} as const satisfies Record<Kind, KindInfo>;

/** What a resource contributes to the file: its own section, and whether systemd starts it at boot. */
export interface FileSpec {
  readonly kind: Kind;
  readonly name: string;
  readonly body: QuadletSection;
  /** A key rendered first in the section, such as `Image`. */
  readonly first?: readonly [string, QuadletValue];
  readonly unit?: QuadletSection;
  readonly service?: QuadletSection;
  /** Keys of the `[Quadlet]` section: settings of the generator itself. */
  readonly quadlet?: QuadletSection;
  /** Whether the file has an `[Install]` section, so systemd starts the unit at boot. */
  readonly install: boolean;
  /** The keys of that section. @default `WantedBy=` the scope's default target */
  readonly installKeys?: QuadletSection;
  readonly scope: UnitScope;
  /**
   * Hash of what the unit reads that is not in the file: staged files, or the
   * file of an image it runs. A comment in the header, so a change to it changes
   * the file and runs the unit again.
   */
  readonly inputs?: string;
}

/**
 * A `.build` file a resource owns beside its own: a container that builds its
 * image from a context. The container's file names it as `Image=<name>.build`
 * and carries its hash, so a rebuilt image restarts the container.
 */
export interface CompanionConfig {
  /** Name of the file, without its extension: `<name>.build`. */
  readonly name: string;
  /** Describe the files the build reads on the host. Writes nothing. */
  readonly prepare: (
    transport: Transport,
  ) => Effect.Effect<
    Staged | undefined,
    QuadletHostError | QuadletStageError,
    FileSystem.FileSystem | Path.Path
  >;
  /** The `.build` file. `staged` is `undefined` when only names are needed. */
  readonly specOf: (staged: Staged | undefined) => FileSpec;
}

/**
 * A Podman secret a resource creates for its own unit: a credential that
 * reached the props as `Redacted`. The unit reads it as `Secret=<name>,type=env`,
 * so the value never enters the unit file or `systemctl show`.
 */
export interface OwnedSecret {
  /** Name of the Podman secret. */
  readonly name: string;
  /** The environment variable the container reads it as. */
  readonly env: string;
  readonly value: Redacted.Redacted<string>;
}

const SYSTEM_DIRECTORY = "/etc/containers/systemd";
const MARKER_PREFIX = "# alchemy::";

const lastOf = (value: QuadletValue | undefined) =>
  value === undefined ? undefined : typeof value === "string" ? value : value[value.length - 1];

const renderValue = (key: string, value: QuadletValue): string[] =>
  typeof value === "string" ? [`${key}=${value}`] : value.map((entry) => `${key}=${entry}`);

const renderSection = (
  name: string,
  entries: QuadletSection,
  first?: readonly [string, QuadletValue],
) => [
  `[${name}]`,
  ...(first ? renderValue(first[0], first[1]) : []),
  ...Object.entries(entries)
    .filter(([key]) => key !== first?.[0])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([key, value]) => renderValue(key, value)),
];

/** The ownership header: INI comments, which Quadlet and systemd ignore. */
export const renderMarker = (tags: Record<string, string>, instanceId: string) =>
  [
    "# Managed by Alchemy. Edits are reverted on the next deploy.",
    ...Object.entries({ ...tags, "alchemy::instance": instanceId }).map(
      ([key, value]) => `# ${key}=${value}`,
    ),
  ].join("\n");

/** The file content: a pure function of the spec and the marker, never of the clock. */
export const renderFile = (spec: FileSpec, marker: string) => {
  const { section } = KINDS[spec.kind];
  const install = spec.install
    ? (spec.installKeys ?? {
        WantedBy: spec.scope === "user" ? "default.target" : "multi-user.target",
      })
    : undefined;
  const optional = (name: string, keys: QuadletSection | undefined) =>
    keys && Object.keys(keys).length > 0 ? [renderSection(name, keys)] : [];
  const sections = [
    ...optional("Unit", spec.unit),
    ...optional("Quadlet", spec.quadlet),
    renderSection(section, spec.body, spec.first),
    ...optional("Service", spec.service),
    ...optional("Install", install),
  ];
  const header = spec.inputs === undefined ? marker : `${marker}\n# alchemy::inputs=${spec.inputs}`;
  return `${header}\n\n${sections.map((lines) => lines.join("\n")).join("\n\n")}\n`;
};

/** Read the `# alchemy::key=value` lines of a file. */
export const parseMarker = (content: string): Record<string, string> =>
  Object.fromEntries(
    content.split("\n").flatMap((line) => {
      if (!line.startsWith(MARKER_PREFIX)) return [];
      const at = line.indexOf("=");
      return at < 0 ? [] : [[line.slice(2, at), line.slice(at + 1)] as const];
    }),
  );

/**
 * `pnpm nuke` deletes what `list` found with no state, so it has no instance to
 * name: it passes an empty id, and every file it lists is meant to go.
 */
const isNuke = (instanceId: string) => instanceId === "";

/** The Podman secrets a unit file's header says its resource owns. */
const ownedSecretNames = (content: string | undefined): string[] =>
  content === undefined
    ? []
    : (parseMarker(content)["alchemy::secrets"] ?? "").split(",").filter((name) => name.length > 0);

/**
 * A platform resource's `exports` are Effects that stay unevaluated while
 * planning; the content hash stands for them, so they must not stop a change
 * from reaching `isResolved`.
 */
const withoutEffects = <T>(props: T): T =>
  Predicate.hasProperty(props, "exports")
    ? Object.assign({}, props, { exports: stripEffects(props.exports) })
    : props;

/** `ServiceName=` renames the unit; otherwise `<name>.service`, or `<name>-<kind>.service`. */
export const unitNameOf = (spec: Pick<FileSpec, "kind" | "name" | "body">) =>
  `${lastOf(spec.body.ServiceName) ?? `${spec.name}${KINDS[spec.kind].suffix}`}.service`;

/**
 * The Podman object the unit creates: the file's own key (`VolumeName=`,
 * `ImageTag=`, `Image=`), else `systemd-<name>`. A kube file creates several
 * objects, so it reports its name.
 */
export const objectNameOf = (spec: Pick<FileSpec, "kind" | "name" | "body" | "first">) => {
  const info: KindInfo = KINDS[spec.kind];
  if (info.object === undefined) return spec.name;
  const own =
    lastOf(spec.body[info.object]) ??
    (spec.first?.[0] === info.object ? lastOf(spec.first[1]) : undefined);
  return own ?? (info.defaultObject ? `systemd-${spec.name}` : spec.name);
};

/** The name a resource's file is given: the `name` prop, else one generated from the stack, stage and logical id. */
export const physicalNameOf = (
  id: string,
  props: Pick<QuadletProps, "name"> | undefined,
  instanceId: string,
  maxLength = 63,
) =>
  props?.name !== undefined
    ? Effect.succeed(props.name)
    : createPhysicalName({ id, instanceId, maxLength, lowercase: true });

/** Last `key=` value in a file: how `lookup` recovers `ServiceName=` and the object name without the props. */
const keyOf = (content: string, key: string) => {
  const prefix = `${key}=`;
  return content
    .split("\n")
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length).trim())
    .at(-1);
};

const posixJoin = (...parts: string[]) => parts.join("/").replace(/\/{2,}/g, "/");

export interface LifecycleConfig<P extends QuadletProps> {
  readonly kind: Kind;
  readonly specOf: (props: P, name: string, staged: Staged | undefined) => FileSpec;
  /**
   * The `.build` file the resource owns beside its own, when its props ask for
   * one. The lifecycle writes it first, runs it, and points the main file's
   * `Image=` at it. `specOf` does not need to render `Image` then.
   */
  readonly companion?: (props: P, name: string) => CompanionConfig | undefined;
  /**
   * The name of the companion's file for a resource named `name`, from the name
   * alone. `list` finds the companion of a file it meets without any props.
   */
  readonly companionName?: (name: string) => string;
  /** Reject props that cannot describe a unit, before anything is read or written. */
  readonly validate?: (
    props: P,
    name: string,
  ) => QuadletImageSourceError | QuadletPodNameError | QuadletPropsError | undefined;
  /** The longest name `reconcile` generates when `name` is not set. @default 63 */
  readonly maxNameLength?: number;
  /**
   * Podman secrets the unit reads that this resource owns. `reconcile` stores
   * them before it starts the unit and removes the ones no longer listed; a
   * rotated value is a new secret id, which changes the file and restarts the
   * unit. The file's header names them so `delete` finds them without state.
   */
  readonly ownedSecrets?: (props: P, name: string) => ReadonlyArray<OwnedSecret>;
  /**
   * Describe the files the unit needs on its host beside its own, when it needs
   * any. Runs in `diff` and `reconcile` and writes nothing; `reconcile` writes
   * them before it starts the unit. `specOf` must also work without them, since
   * it is called for the previous props too.
   */
  readonly prepare?: (
    props: P,
    name: string,
    transport: Transport,
  ) => Effect.Effect<
    Staged | undefined,
    QuadletHostError | QuadletStageError,
    FileSystem.FileSystem | Path.Path
  >;
  /**
   * What "in sync" means for the unit. `service`: it runs, or is stopped when
   * `running` is `false`. `object`: it is a oneshot that creates a Podman
   * volume or network, so the object must exist. Its unit state says nothing:
   * a volume's service ends `inactive` once it has run.
   */
  readonly mode: "service" | "object";
  /** Whether the unit should be running, in `service` mode. `undefined` means yes. */
  readonly running: (props: P) => boolean | undefined;
  /**
   * Run the unit again when its file changes: restart a running service, or
   * rerun the oneshot of an `object` unit (a rebuild).
   */
  readonly restartOnChange: boolean;
  /**
   * What a change to the kind's own section means for the object that exists.
   * Quadlet creates volumes and networks with `--ignore`, so rewriting the
   * file alone would silently change nothing.
   */
  readonly onSectionChange: "update" | "replace" | "refuse";
}

/** The provider lifecycle every Quadlet kind shares. A kind supplies how its props become a file. */
export const makeLifecycle = <P extends QuadletProps>(declared: LifecycleConfig<P>) =>
  Effect.gen(function* () {
    // Every kind accepts `quadlet`, so it is applied here once, not in each resource's `specOf`.
    const config: LifecycleConfig<P> = {
      ...declared,
      specOf: (props, name, staged) => {
        const spec = declared.specOf(props, name, staged);
        return props.quadlet === undefined
          ? spec
          : { ...spec, quadlet: mergeSections(renderQuadlet(props.quadlet), spec.quadlet) };
      },
    };
    const transports = yield* QuadletTransports;
    /** Staging reads and packs files on the machine that runs the deploy: capture them at build, provide them per call. */
    const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const withFiles = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
      effect.pipe(Effect.provideContext(files));
    const podmanKind = KINDS[config.kind].podman;

    const directoryOf = (transport: Transport, props: Pick<QuadletProps, "directory" | "scope">) =>
      props.directory !== undefined
        ? Effect.succeed(props.directory)
        : props.scope === "user"
          ? transport.home.pipe(Effect.map((home) => posixJoin(home, ".config/containers/systemd")))
          : Effect.succeed(SYSTEM_DIRECTORY);

    const fileOf = (
      transport: Transport,
      props: Pick<QuadletProps, "directory" | "scope">,
      name: string,
      kind: Kind = config.kind,
    ) =>
      directoryOf(transport, props).pipe(
        Effect.map((directory) => posixJoin(directory, `${name}.${kind}`)),
      );

    const attributesOf = (
      spec: FileSpec,
      props: Pick<QuadletProps, "host">,
      file: string,
      hashes: { contentHash: string; observedHash: string },
      unitState: UnitState | undefined,
      stagePath: string | undefined,
      companion: CompanionAttributes | undefined,
    ): QuadletAttributes => ({
      path: file,
      name: spec.name,
      unitName: unitNameOf(spec),
      objectName: objectNameOf(spec),
      ref: `${spec.name}.${config.kind}`,
      scope: spec.scope,
      host: normalizeHost(props.host),
      ...hashes,
      unitState,
      stagePath,
      companion,
    });

    /** The `.build` file a container owns beside its own: its staged files, its spec and the rendered content. */
    const desiredCompanion = Effect.fn("quadlet.desired.companion")(function* (
      companionConfig: CompanionConfig,
      props: P,
      name: string,
      baseMarker: string,
      transport: Transport,
    ) {
      const staged = yield* withFiles(companionConfig.prepare(transport));
      const spec = companionConfig.specOf(staged);
      const content = renderFile(
        spec,
        `${baseMarker}\n# alchemy::companion-of=${name}.${config.kind}`,
      );
      return {
        config: companionConfig,
        staged,
        spec,
        file: yield* fileOf(transport, props, companionConfig.name, "build"),
        content,
        hash: yield* sha256(content),
      };
    });

    /**
     * Credentials the unit reads through Podman secrets. A secret that is missing, holds
     * another value or was relabelled is `pending`: the file then differs from the one on
     * disk, so a plan shows the update, and `reconcile` stores it before it renders again.
     */
    const withOwnedSecrets = Effect.fn("quadlet.desired.secrets")(function* (
      spec: FileSpec,
      secrets: ReadonlyArray<OwnedSecret>,
      baseMarker: string,
      labels: Record<string, string>,
      transport: Transport,
    ) {
      if (secrets.length === 0) return { spec, marker: baseMarker };
      const ids = yield* Effect.forEach(
        secrets,
        (secret) =>
          inspectSecret(transport, secret.name).pipe(
            Effect.map((stored) =>
              stored !== undefined && !drifted(stored, secret.value, labels)
                ? `${secret.name}=${stored.id}`
                : `${secret.name}=pending`,
            ),
          ),
        { concurrency: QUADLET_CONCURRENCY },
      );
      const existing = spec.body.Secret;
      return {
        spec: {
          ...spec,
          body: {
            ...spec.body,
            Secret: [
              ...(existing === undefined
                ? []
                : typeof existing === "string"
                  ? [existing]
                  : existing),
              ...secrets.map((secret) => `${secret.name},type=env,target=${secret.env}`),
            ],
          },
          // A secret's id changes whenever its value is rewritten: that is what restarts the unit.
          inputs: yield* sha256([spec.inputs ?? "", ...ids].join("\n")),
        } satisfies FileSpec,
        marker: `${baseMarker}\n# alchemy::secrets=${secrets.map((secret) => secret.name).join(",")}`,
      };
    });

    /**
     * Everything a unit's files will contain: the main file, its staged files
     * and its companion. Diff and reconcile both call it, so what a plan
     * compares is what a deploy writes.
     */
    const desiredOf = Effect.fn("quadlet.desired")(function* (
      id: string,
      instanceId: string,
      props: P,
      name: string,
      transport: Transport,
    ) {
      const tags = yield* createInternalTags(id);
      const baseMarker = renderMarker(tags, instanceId);
      const staged = config.prepare
        ? yield* withFiles(config.prepare(props, name, transport))
        : undefined;

      const companionConfig = config.companion?.(props, name);
      const companion = companionConfig
        ? yield* desiredCompanion(companionConfig, props, name, baseMarker, transport)
        : undefined;

      const base = config.specOf(props, name, staged);
      // The container runs the image its companion builds, and restarts when that build's file changes.
      const built: FileSpec = companion
        ? { ...base, first: ["Image", `${companion.config.name}.build`], inputs: companion.hash }
        : base;

      const secrets = config.ownedSecrets?.(props, name) ?? [];
      const { spec, marker } = yield* withOwnedSecrets(
        built,
        secrets,
        baseMarker,
        { ...tags, [SECRET_INSTANCE_LABEL]: instanceId },
        transport,
      );

      const content = renderFile(spec, marker);
      return { spec, staged, content, hash: yield* sha256(content), marker, companion, secrets };
    });

    type Desired = Effect.Success<ReturnType<typeof desiredOf>>;

    const companionAttributes = (desired: Desired): CompanionAttributes | undefined =>
      desired.companion && {
        path: desired.companion.file,
        unitName: unitNameOf(desired.companion.spec),
        objectName: objectNameOf(desired.companion.spec),
        contentHash: desired.companion.hash,
        stagePath: desired.companion.staged?.dir,
      };

    /** Remove Podman secrets a unit owned, unless a replacement under the same name stored them under its own instance. */
    const removeOwnedSecrets = Effect.fn("quadlet.removeOwnedSecrets")(function* (
      transport: Transport,
      names: ReadonlyArray<string>,
      instanceId: string,
    ) {
      yield* Effect.annotateCurrentSpan({ count: names.length });
      yield* Effect.forEach(
        names,
        (secret) =>
          Effect.gen(function* () {
            const stored = yield* inspectSecret(transport, secret);
            if (stored === undefined) return;
            const owner = stored.labels[SECRET_INSTANCE_LABEL];
            if (!isNuke(instanceId) && owner !== undefined && owner !== instanceId) return;
            yield* removeSecret(transport, secret);
          }),
        { discard: true, concurrency: QUADLET_CONCURRENCY },
      );
    });

    /**
     * Stop a unit and remove its file, unless a replacement under the same name
     * rewrote the file under its own instance: the old generation must not
     * touch that. Returns whether the file is gone.
     */
    const removeUnitFile = Effect.fn("quadlet.removeUnitFile")(function* (
      transport: Transport,
      target: { path: string; unitName: string; scope: UnitScope },
      instanceId: string,
    ) {
      yield* Effect.annotateCurrentSpan({ unit: target.unitName });
      const systemctl = makeSystemctl(transport);
      const live = yield* transport.readFileIfPresent(target.path);
      const owner = live === undefined ? undefined : parseMarker(live)["alchemy::instance"];
      if (!isNuke(instanceId) && owner !== undefined && owner !== instanceId) return false;
      if ((yield* systemctl.show(target.scope, target.unitName)) !== undefined) {
        yield* systemctl.stop(target.scope, target.unitName);
      }
      yield* transport.remove(target.path);
      return true;
    });

    /** Whether the section this kind owns differs between two generations of the props. */
    const sectionChanged = (olds: P, news: P, name: string) => {
      const before = config.specOf(olds, name, undefined);
      const after = config.specOf(news, name, undefined);
      return !deepEqual([before.first, before.body], [after.first, after.body]);
    };

    /** The `.build` file a container owns, as it is on the host: its hash is what we last wrote. */
    const observeCompanion = Effect.fn("quadlet.observe.companion")(function* (
      transport: Transport,
      props: P,
      name: string,
      output: QuadletAttributes | undefined,
      companionConfig: CompanionConfig,
    ) {
      const companionSpec = companionConfig.specOf(undefined);
      const companionFile =
        output?.companion?.path ?? (yield* fileOf(transport, props, companionConfig.name, "build"));
      const companionContent = yield* transport.readFileIfPresent(companionFile);
      if (companionContent === undefined) return undefined;
      return {
        path: companionFile,
        unitName: unitNameOf(companionSpec),
        objectName: objectNameOf(companionSpec),
        contentHash: output?.companion?.contentHash ?? (yield* sha256(companionContent)),
        stagePath: output?.companion?.stagePath,
      } satisfies CompanionAttributes;
    });

    const read = Effect.fn("quadlet.read")(function* (input: {
      id: string;
      instanceId: string;
      olds: P;
      output: QuadletAttributes | undefined;
      previous?: QuadletAttributes;
    }) {
      const { id, instanceId, olds, output, previous } = input;
      // An interrupted create leaves no attributes: locate the file from the props alone.
      if (olds === undefined) return undefined;
      const name =
        output?.name ?? (yield* physicalNameOf(id, olds, instanceId, config.maxNameLength));
      return yield* transports.use(olds.host, (transport) =>
        Effect.gen(function* () {
          const systemctl = makeSystemctl(transport);
          const spec = config.specOf(olds, name, undefined);
          const file = output?.path ?? (yield* fileOf(transport, olds, name));
          const content = yield* transport.readFileIfPresent(file);
          if (content === undefined) return undefined;

          const observedHash = yield* sha256(content);

          // The companion build file is observed the same way: its hash is what we last wrote.
          const companionConfig = config.companion?.(olds, name);
          const companion = companionConfig
            ? yield* observeCompanion(transport, olds, name, output, companionConfig)
            : undefined;

          const attrs = attributesOf(
            spec,
            olds,
            file,
            { contentHash: output?.contentHash ?? observedHash, observedHash },
            yield* systemctl.show(spec.scope, unitNameOf(spec)),
            output?.stagePath,
            companion,
          );
          if (output) return attrs;

          // Without prior state, adopt only a file that carries our branding.
          const owned = yield* hasAlchemyTags(id, parseMarker(content));
          return owned ? attrs : unownedUnlessPrevious(attrs, previous, "path");
        }),
      );
    });

    const diff = Effect.fn("quadlet.diff")(function* (input: {
      id: string;
      instanceId: string;
      olds: P;
      news: Input<P>;
      output: QuadletAttributes | undefined;
    }) {
      const { id, instanceId, olds, output } = input;
      const news = withoutEffects(input.news);
      if (!isResolved(news)) return undefined;
      const name = yield* physicalNameOf(id, news, instanceId, config.maxNameLength);
      // The engine plans a new resource without calling diff, so `reconcile` checks too.
      const invalid = config.validate?.(news, name);
      if (invalid) return yield* invalid;
      // A different file, machine, unit or Podman object is a different physical
      // thing: `ServiceName=` and `VolumeName=` rename them without renaming the file.
      if (olds) {
        const oldName = yield* physicalNameOf(id, olds, instanceId, config.maxNameLength);
        if (
          oldName !== name ||
          (olds.scope ?? "system") !== (news.scope ?? "system") ||
          olds.directory !== news.directory ||
          hostIdentity(olds.host) !== hostIdentity(news.host) ||
          unitNameOf(config.specOf(olds, oldName, undefined)) !==
            unitNameOf(config.specOf(news, name, undefined)) ||
          objectNameOf(config.specOf(olds, oldName, undefined)) !==
            objectNameOf(config.specOf(news, name, undefined))
        ) {
          return { action: "replace", deleteFirst: true } as const;
        }
      }
      if (!output || !olds) return undefined;

      return yield* transports.use(news.host, (transport) =>
        Effect.gen(function* () {
          // Read what the unit needs beside its file: a changed build context changes the file,
          // and a changed companion changes the main file through its hash.
          const desired = yield* desiredOf(id, instanceId, news, name, transport);
          const { spec } = desired;
          if (desired.hash !== output.contentHash) {
            if (config.onSectionChange !== "update" && sectionChanged(olds, news, name)) {
              if (config.onSectionChange === "replace") {
                return { action: "replace", deleteFirst: true } as const;
              }
              return yield* new QuadletVolumeChangeError({
                volume: name,
                message:
                  `The options of volume '${name}' changed, but Podman keeps the volume that exists and a replacement would delete its data. ` +
                  "Rename the volume, or set VolumeName to a new name, to get a new one; or remove the volume first.",
              });
            }
            return { action: "update" } as const;
          }

          // The props did not change, but the file or the unit may have, out of band.
          const live = yield* transport.readFileIfPresent(output.path);
          if (live === undefined || (yield* sha256(live)) !== output.contentHash) {
            return { action: "update" } as const;
          }
          if (
            output.stagePath !== undefined &&
            !(yield* stagedExists(transport, output.stagePath))
          ) {
            return { action: "update" } as const;
          }
          if (desired.companion) {
            const owned = output.companion;
            if (owned === undefined) return { action: "update" } as const;
            const companionLive = yield* transport.readFileIfPresent(owned.path);
            if (
              companionLive === undefined ||
              (yield* sha256(companionLive)) !== owned.contentHash ||
              (owned.stagePath !== undefined &&
                !(yield* stagedExists(transport, owned.stagePath))) ||
              !(yield* makePodman(transport).exists("image", owned.objectName))
            ) {
              return { action: "update" } as const;
            }
          }
          if (config.mode === "object" && podmanKind !== undefined) {
            const exists = yield* makePodman(transport).exists(podmanKind, objectNameOf(spec));
            return exists ? undefined : ({ action: "update" } as const);
          }
          const state = yield* makeSystemctl(transport).show(spec.scope, unitNameOf(spec));
          const active = state?.activeState === "active";
          if ((config.running(news) !== false) !== active) return { action: "update" } as const;
          return undefined;
        }),
      );
    });

    const reconcile = Effect.fn("quadlet.reconcile")(function* (input: {
      id: string;
      instanceId: string;
      news: P;
      output?: QuadletAttributes | undefined;
      session: { note: (message: string) => Effect.Effect<void> };
    }) {
      const { id, instanceId, news, output, session } = input;
      const name = yield* physicalNameOf(id, news, instanceId, config.maxNameLength);
      const invalid = config.validate?.(news, name);
      if (invalid) return yield* invalid;
      return yield* transports.use(news.host, (transport) =>
        Effect.gen(function* () {
          const systemctl = makeSystemctl(transport);
          const file = yield* fileOf(transport, news, name);
          const where = describeHost(normalizeHost(news.host));

          // Observe
          const live = yield* transport.readFileIfPresent(file);

          // Store the Podman secrets before the file is rendered: it names their ids,
          // and a rewritten secret is a new id, which restarts the unit.
          const secrets = config.ownedSecrets?.(news, name) ?? [];
          if (secrets.length > 0) {
            const labels = {
              ...(yield* createInternalTags(id)),
              [SECRET_INSTANCE_LABEL]: instanceId,
            };
            // Observe every secret at once, then write the ones that drifted.
            const observed = yield* Effect.forEach(
              secrets,
              (secret) =>
                inspectSecret(transport, secret.name).pipe(
                  Effect.map((stored) => ({ secret, stored })),
                ),
              { concurrency: QUADLET_CONCURRENCY },
            );
            // Sequential: Podman keeps its secrets in one database, and the notes stay in order.
            yield* Effect.forEach(
              observed.filter(({ secret, stored }) => drifted(stored, secret.value, labels)),
              ({ secret }) =>
                storeSecret(transport, secret.name, secret.value, labels).pipe(
                  Effect.andThen(session.note(`Stored secret ${secret.name}`)),
                ),
              { discard: true },
            );
          }
          // Secrets the previous generation owned that this one does not read.
          const staleSecrets = ownedSecretNames(live).filter(
            (secret) => !secrets.some((owned) => owned.name === secret),
          );

          const desired = yield* desiredOf(id, instanceId, news, name, transport);
          const { spec, staged, companion } = desired;
          const unitName = unitNameOf(spec);
          const changed = live === undefined || (yield* sha256(live)) !== desired.hash;
          const companionLive = companion
            ? yield* transport.readFileIfPresent(companion.file)
            : undefined;
          const companionChanged =
            companion !== undefined &&
            (companionLive === undefined || (yield* sha256(companionLive)) !== companion.hash);
          // The previous generation built its image; this one runs a registry image or another build.
          const stale =
            output?.companion !== undefined &&
            (companion === undefined || output.companion.path !== companion.file)
              ? output.companion
              : undefined;

          // A user manager that stops with its last session takes the unit with it.
          if (spec.scope === "user") yield* ensureLinger(transport, news, file, session);

          // The files the unit reads must be on the host before it starts.
          if (staged) {
            yield* withFiles(staged.write(transport));
            yield* session.note(`Staged files in ${where}:${staged.dir}`);
          }
          if (companion?.staged) {
            yield* withFiles(companion.staged.write(transport));
            yield* session.note(`Staged files in ${where}:${companion.staged.dir}`);
          }

          // Ensure the files, the build before the unit that names it, then make
          // systemd regenerate the units from them.
          if (companion && companionChanged) {
            yield* transport.writeFileAtomic(companion.file, companion.content, 0o644);
            yield* session.note(`Wrote ${where}:${companion.file}`);
          }
          if (changed) {
            yield* transport.writeFileAtomic(file, desired.content, 0o644);
            yield* session.note(`Wrote ${where}:${file}`);
          }
          // The main file no longer names it, so the previous build can go.
          if (stale) {
            const removed = yield* removeUnitFile(
              transport,
              { ...stale, scope: spec.scope },
              instanceId,
            );
            if (removed && stale.stagePath !== undefined) {
              yield* removeStaged(transport, stale.stagePath);
            }
          }
          if (changed || companionChanged || stale) yield* systemctl.daemonReload(spec.scope);

          // The generator drops a file it cannot parse without failing the reload.
          const before = yield* systemctl.show(spec.scope, unitName);
          if (before === undefined) {
            return yield* new QuadletUnitError({
              path: file,
              message:
                `systemd did not generate '${unitName}' from '${file}'. ` +
                "Check the file's syntax with `podman-system-generator --dryrun` " +
                `${spec.scope === "user" ? "--user " : ""}and that Podman's Quadlet generator is installed.`,
            });
          }

          // Build the image the container runs, when its file or its image is missing.
          if (companion) {
            const buildUnit = unitNameOf(companion.spec);
            const buildState = yield* systemctl.show(spec.scope, buildUnit);
            if (buildState === undefined) {
              return yield* new QuadletUnitError({
                path: companion.file,
                message: `systemd did not generate '${buildUnit}' from '${companion.file}'.`,
              });
            }
            const built = yield* makePodman(transport).exists(
              "image",
              objectNameOf(companion.spec),
            );
            if (!built || companionChanged) {
              // A build does not stay active, so `start` runs it again. `restart` would also
              // restart the container through `Requires=`, which the sync below does once.
              yield* buildState.activeState === "active"
                ? systemctl.restart(spec.scope, buildUnit)
                : systemctl.start(spec.scope, buildUnit);
              yield* session.note(`Built ${objectNameOf(companion.spec)} on ${where}`);
            }
          }

          // Sync the run state.
          const active = before.activeState === "active";
          // A deploy is an explicit request to run the unit: clear the start-rate counters
          // first, so a few quick redeploys are not refused as "attempted too often".
          // Best effort: `reset-failed` may refuse a unit that never failed. A host or SSH failure still fails the deploy.
          const fresh = systemctl
            .resetFailed(spec.scope, unitName)
            .pipe(Effect.catchTag("QuadletCommandError", () => Effect.void));
          if (config.mode === "object" && podmanKind !== undefined) {
            // Restart, not start: a network's service stays active after its object was removed.
            // A changed file runs the unit again too: a rebuilt image is a new image.
            const exists = yield* makePodman(transport).exists(podmanKind, objectNameOf(spec));
            if (!exists || (changed && config.restartOnChange)) {
              yield* fresh;
              yield* systemctl.restart(spec.scope, unitName);
            }
          } else if (config.running(news) === false) {
            if (active) yield* systemctl.stop(spec.scope, unitName);
          } else if (!active) {
            yield* fresh;
            yield* systemctl.start(spec.scope, unitName);
          } else if (changed && config.restartOnChange) {
            yield* fresh;
            yield* systemctl.restart(spec.scope, unitName);
          }

          // The unit no longer reads them, so they can go.
          yield* removeOwnedSecrets(transport, staleSecrets, instanceId);

          return attributesOf(
            spec,
            news,
            file,
            { contentHash: desired.hash, observedHash: desired.hash },
            yield* systemctl.show(spec.scope, unitName),
            staged?.dir,
            companionAttributes(desired),
          );
        }),
      );
    });

    const remove = Effect.fn("quadlet.delete")(function* (input: {
      instanceId: string;
      output: QuadletAttributes;
    }) {
      const { instanceId, output } = input;
      return yield* transports.use(output.host, (transport) =>
        Effect.gen(function* () {
          const systemctl = makeSystemctl(transport);
          // The file's header names the secrets it owns; read it before it goes.
          const secrets = ownedSecretNames(yield* transport.readFileIfPresent(output.path));

          // A replacement under the same name rewrote the file under its own
          // instance: the old generation must not stop or remove it.
          if (!(yield* removeUnitFile(transport, output, instanceId))) return;

          // The container is gone, so the build it ran from can go too. Its image stays in the store.
          const companion = output.companion;
          const companionRemoved =
            companion !== undefined &&
            (yield* removeUnitFile(transport, { ...companion, scope: output.scope }, instanceId));
          yield* systemctl.daemonReload(output.scope);

          // A unit that ended `failed` stays listed as `not-found failed` once its file is gone.
          // Best effort: `reset-failed` refuses a unit systemd holds no record of.
          yield* Effect.forEach(
            [
              output.unitName,
              ...(companionRemoved && companion !== undefined ? [companion.unitName] : []),
            ],
            (unit) =>
              systemctl
                .resetFailed(output.scope, unit)
                .pipe(Effect.catchTag("QuadletCommandError", () => Effect.void)),
            { discard: true },
          );

          // The generated unit only creates the object, and stopping it keeps it.
          if (podmanKind !== undefined && KINDS[config.kind].removesObject) {
            yield* makePodman(transport).remove(podmanKind, output.objectName);
          }

          // Nothing reads the staged files or the secrets once the unit is gone.
          if (output.stagePath !== undefined) yield* removeStaged(transport, output.stagePath);
          if (companionRemoved && companion.stagePath !== undefined) {
            yield* removeStaged(transport, companion.stagePath);
          }
          yield* removeOwnedSecrets(transport, secrets, instanceId);
        }),
      );
    });

    /**
     * What a file on disk says about itself, with no props: its unit, its object, its hash
     * and what systemd reports. `owned` also looks for what the resource keeps beside it,
     * a staged directory and a companion build, which only a resource Alchemy wrote has.
     */
    const observeOwned = Effect.fn("quadlet.observe.owned")(function* (
      transport: Transport,
      props: Pick<QuadletProps, "directory" | "scope">,
      scope: UnitScope,
      name: string,
      kind: Kind,
    ) {
      const dir = yield* stageDirOf(transport, scope, kind, name);
      const stagePath = (yield* stagedExists(transport, dir)) ? dir : undefined;

      const companionName = config.companionName?.(name);
      if (companionName === undefined) return { stagePath, companion: undefined };
      const companionFile = yield* fileOf(transport, props, companionName, "build");
      const companionContent = yield* transport.readFileIfPresent(companionFile);
      if (companionContent === undefined) return { stagePath, companion: undefined };

      const companionSpec = {
        kind: "build",
        name: companionName,
        body: {
          ServiceName: keyOf(companionContent, "ServiceName") ?? [],
          ImageTag: keyOf(companionContent, "ImageTag") ?? [],
        },
      } satisfies Pick<FileSpec, "kind" | "name" | "body">;
      // The companion's stage is the container's own directory.
      const companion: CompanionAttributes = {
        path: companionFile,
        unitName: unitNameOf(companionSpec),
        objectName: objectNameOf(companionSpec),
        contentHash: yield* sha256(companionContent),
        stagePath,
      };
      // It is reported once, on the companion.
      return { stagePath: undefined, companion };
    });

    const observe = Effect.fn("quadlet.observe")(function* (
      transport: Transport,
      where: { directory?: string; scope: UnitScope; host: HostInput | undefined },
      name: string,
      kind: Kind,
      owned: boolean,
    ) {
      yield* Effect.annotateCurrentSpan({ kind, name });
      const props = { directory: where.directory, scope: where.scope };
      const file = yield* fileOf(transport, props, name, kind);
      const content = yield* transport.readFileIfPresent(file);
      if (content === undefined) return undefined;

      const objectKey: string | undefined = KINDS[kind].object;
      const body: Record<string, QuadletValue> = {
        ServiceName: keyOf(content, "ServiceName") ?? [],
        ...(objectKey ? { [objectKey]: keyOf(content, objectKey) ?? [] } : {}),
      };
      const named = { kind, name, body } satisfies Pick<FileSpec, "kind" | "name" | "body">;
      const unitName = unitNameOf(named);
      const hash = yield* sha256(content);
      const systemctl = makeSystemctl(transport);

      // A staged directory sits at `<kind>-<name>` for a resource that stages its own files.
      const { stagePath, companion } = owned
        ? yield* observeOwned(transport, props, where.scope, name, kind)
        : { stagePath: undefined, companion: undefined };

      return {
        path: file,
        name,
        unitName,
        objectName: objectNameOf(named),
        ref: `${name}.${kind}`,
        scope: where.scope,
        host: normalizeHost(where.host),
        contentHash: hash,
        observedHash: hash,
        unitState: yield* systemctl.show(where.scope, unitName),
        stagePath,
        companion,
      } satisfies QuadletAttributes;
    });

    /** Observe a file this stack does not manage. Read-only: nothing is written and no state row exists. */
    const lookup = Effect.fn("quadlet.lookup")(function* (input: QuadletLookup) {
      return yield* transports.use(input.host, (transport) =>
        observe(
          transport,
          { directory: input.directory, scope: input.scope ?? "system", host: input.host },
          input.name,
          config.kind,
          false,
        ),
      );
    });

    /**
     * Every file of this kind Alchemy wrote on the machine that runs the deploy, in the
     * default directory of each scope: how `pnpm nuke` finds a leaked unit, as it has no
     * state and no props. A `directory` or `host` prop puts a file where this cannot look.
     */
    const list = Effect.fn("quadlet.list")(function* () {
      return yield* transports.use(undefined, (transport) =>
        Effect.gen(function* () {
          const perScope = yield* Effect.forEach(
            ["user", "system"] as const,
            (scope) =>
              Effect.gen(function* () {
                const directory = yield* directoryOf(transport, { scope });
                // A directory that does not exist, or that this user cannot read, has nothing to find.
                const listed = yield* transport.exec([
                  "sh",
                  "-c",
                  'grep -ls "^# alchemy::instance=" "$1"/*."$2" 2>/dev/null || true',
                  "sh",
                  directory,
                  config.kind,
                ]);
                const files = listed.stdout.split("\n").filter((line) => line.length > 0);
                const observed = yield* Effect.forEach(
                  files,
                  (file) =>
                    Effect.gen(function* () {
                      const content = yield* transport.readFileIfPresent(file);
                      if (content === undefined) return undefined;
                      // A container's build is removed with its container, which reports it.
                      if (parseMarker(content)["alchemy::companion-of"] !== undefined) {
                        return undefined;
                      }
                      const base = file.slice(file.lastIndexOf("/") + 1);
                      const name = base.slice(0, base.length - config.kind.length - 1);
                      return yield* observe(
                        transport,
                        { directory, scope, host: undefined },
                        name,
                        config.kind,
                        true,
                      );
                    }),
                  { concurrency: QUADLET_CONCURRENCY },
                );
                return observed.filter((found): found is QuadletAttributes => found !== undefined);
              }),
            { concurrency: QUADLET_CONCURRENCY },
          );
          return perScope.flat();
        }),
      );
    });

    return { list, read, diff, reconcile, delete: remove, lookup };
  });

/**
 * A remote `user` unit lives only as long as its user manager. Without
 * lingering that is the deploy's own SSH session, so enable it on request and
 * refuse to deploy a unit that would die when the connection closes.
 */
const ensureLinger = Effect.fn("quadlet.ensureLinger")(function* (
  transport: Transport,
  props: QuadletProps,
  file: string,
  session: { note: (message: string) => Effect.Effect<void> },
) {
  yield* Effect.annotateCurrentSpan({ file });
  const user = yield* transport.user;
  if (yield* makeSystemctl(transport).lingers(user)) return;
  if (props.linger === true) {
    yield* command(transport, ["loginctl", "enable-linger", user]).pipe(
      Effect.catchTag("QuadletCommandError", (cause) =>
        Effect.fail(new QuadletUnitError({ path: file, message: cause.message, cause })),
      ),
    );
    yield* session.note(`Enabled lingering for ${user}`);
    return;
  }
  const message =
    `'${user}' does not linger, so their user units stop when the last session ends and do not start at boot. ` +
    "Set `linger: true` on the resource, or run `loginctl enable-linger " +
    `${user}\` on the host.`;
  if (transport.host === undefined) {
    yield* session.note(`Warning: ${message}`);
    return;
  }
  return yield* new QuadletUnitError({ path: file, message });
});
