import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import { writeFileAtomic } from "alchemy/Util/AtomicFile";
import { sha256 } from "alchemy/Util/sha256";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { makeSystemctl, type UnitScope, type UnitState } from "./internal/systemctl.ts";
import type { Providers } from "./Providers.ts";

/** A Quadlet key's value. An array renders the key once per entry, as `Environment=` and `PublishPort=` allow. */
export type QuadletValue = string | ReadonlyArray<string>;

/** Keys of one Quadlet section, rendered in sorted order. */
export type QuadletSection = Record<string, QuadletValue>;

export interface UnitProps {
  /**
   * Unit name, without the `.container` suffix. This is the physical name: the
   * file is `<name>.container` and the unit systemd runs is `<name>.service`.
   * It is never suffixed, and changing it replaces the unit.
   */
  name: string;
  /** The container image, rendered as `Image=` in `[Container]`. */
  image: string;
  /**
   * Further keys of the `[Container]` section, such as `Exec`, `Environment`,
   * `PublishPort` and `Volume`. `Image` is set by `image`.
   */
  container?: QuadletSection;
  /** Keys of the `[Unit]` section, such as `After` and `Requires`. */
  unit?: QuadletSection;
  /** Keys of the `[Service]` section, such as `Restart` and `TimeoutStartSec`. */
  service?: QuadletSection;
  /**
   * Start the unit at boot. Renders `[Install] WantedBy=`: Quadlet units are
   * generated, so systemd enables them from that section and `systemctl enable`
   * is never involved.
   * @default true
   */
  enabled?: boolean;
  /**
   * Keep the unit running. `false` leaves it stopped, and stops it when it runs.
   * @default true
   */
  running?: boolean;
  /**
   * `system` manages the machine's units and `user` the current user's, with
   * `systemctl --user`. A user manager needs a login session or lingering.
   * @default "system"
   */
  scope?: UnitScope;
  /**
   * Directory the `.container` file lives in.
   * @default "/etc/containers/systemd" for `system`, `~/.config/containers/systemd` for `user`.
   */
  directory?: string;
}

export interface Unit extends Resource<
  "Quadlet.Unit",
  UnitProps,
  {
    /** Absolute path of the `.container` file this resource owns. */
    path: string;
    /** The unit name, as in `<name>.container`. */
    name: string;
    /** The generated systemd unit, `<name>.service`. */
    unitName: string;
    /** The systemd manager the unit belongs to. */
    scope: UnitScope;
    /** SHA-256 of the file Alchemy last wrote. */
    contentHash: string;
    /** SHA-256 of the file on disk when last observed. It differs from `contentHash` after an out-of-band edit. */
    observedHash: string;
    /** What systemd reports about the unit. */
    unitState: UnitState | undefined;
  },
  never,
  Providers
> {}

/**
 * A Podman Quadlet unit: a `.container` file that systemd turns into a service.
 *
 * Alchemy owns the file and observes the generated service, so the container
 * starts at boot, restarts under systemd's policy, and orders against other units.
 *
 * ### Declaring a unit
 * **Example:** A Postgres container
 * ```typescript
 * const db = yield* Quadlet.Unit("Postgres", {
 *   name: "postgres",
 *   image: "docker.io/library/postgres:17",
 *   container: {
 *     Environment: ["POSTGRES_PASSWORD=secret"],
 *     PublishPort: "5432:5432",
 *   },
 *   service: { Restart: "always" },
 * });
 * ```
 *
 * @resource
 */
export const Unit = Resource<Unit>("Quadlet.Unit");

/** A unit's file could not be turned into a running unit. */
export class QuadletUnitError extends Data.TaggedError("QuadletUnitError")<{
  readonly path: string;
  readonly message: string;
}> {}

const SYSTEM_DIRECTORY = "/etc/containers/systemd";
const MARKER_PREFIX = "# alchemy::";

const renderValue = (key: string, value: QuadletValue): string[] =>
  typeof value === "string" ? [`${key}=${value}`] : value.map((entry) => `${key}=${entry}`);

const renderSection = (name: string, entries: QuadletSection, first?: [string, QuadletValue]) => [
  `[${name}]`,
  ...(first ? renderValue(first[0], first[1]) : []),
  ...Object.keys(entries)
    .filter((key) => key !== first?.[0])
    .sort()
    .flatMap((key) => renderValue(key, entries[key]!)),
];

/** The ownership header: INI comments, which Quadlet and systemd ignore. */
const renderMarker = (tags: Record<string, string>, instanceId: string) =>
  [
    "# Managed by Alchemy. Edits are reverted on the next deploy.",
    ...Object.entries({ ...tags, "alchemy::instance": instanceId }).map(
      ([key, value]) => `# ${key}=${value}`,
    ),
  ].join("\n");

/** The file content: a pure function of the props and the marker, never of the clock. */
const renderUnit = (props: UnitProps, marker: string) => {
  const scope = props.scope ?? "system";
  const sections = [
    ...(props.unit && Object.keys(props.unit).length > 0
      ? [renderSection("Unit", props.unit)]
      : []),
    renderSection("Container", props.container ?? {}, ["Image", props.image]),
    ...(props.service && Object.keys(props.service).length > 0
      ? [renderSection("Service", props.service)]
      : []),
    ...(props.enabled === false
      ? []
      : [
          renderSection("Install", {
            WantedBy: scope === "user" ? "default.target" : "multi-user.target",
          }),
        ]),
  ];
  return `${marker}\n\n${sections.map((section) => section.join("\n")).join("\n\n")}\n`;
};

/** Read the `# alchemy::key=value` lines of a file. */
const parseMarker = (content: string): Record<string, string> =>
  Object.fromEntries(
    content.split("\n").flatMap((line) => {
      if (!line.startsWith(MARKER_PREFIX)) return [];
      const at = line.indexOf("=");
      return at < 0 ? [] : [[line.slice(2, at), line.slice(at + 1)] as const];
    }),
  );

const unitNameOf = (name: string) => `${name}.service`;

export const UnitProvider = () =>
  Provider.effect(
    Unit,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const systemctl = yield* makeSystemctl;

      const directoryOf = (props: Pick<UnitProps, "directory" | "scope">) =>
        props.directory !== undefined
          ? Effect.succeed(props.directory)
          : props.scope === "user"
            ? Config.String("HOME").pipe(
                Effect.map((home) => path.join(home, ".config", "containers", "systemd")),
                Effect.orDie,
              )
            : Effect.succeed(SYSTEM_DIRECTORY);

      const fileOf = (props: Pick<UnitProps, "name" | "directory" | "scope">) =>
        directoryOf(props).pipe(Effect.map((dir) => path.join(dir, `${props.name}.container`)));

      const readFileIfPresent = (file: string) =>
        fs.readFileString(file).pipe(
          Effect.map((content): string | undefined => content),
          Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
        );

      const observeState = (props: Pick<UnitProps, "name" | "scope">) =>
        systemctl.show(props.scope ?? "system", unitNameOf(props.name));

      const attributesOf = (
        props: UnitProps,
        file: string,
        hashes: { contentHash: string; observedHash: string },
        unitState: UnitState | undefined,
      ) => ({
        path: file,
        name: props.name,
        unitName: unitNameOf(props.name),
        scope: props.scope ?? "system",
        ...hashes,
        unitState,
      });

      return Unit.Provider.of({
        list: () => Effect.succeed([]),
        stables: ["path", "name", "unitName", "scope"],

        read: Effect.fn(function* ({ id, olds, output, previous }) {
          // An interrupted create leaves no attributes: locate the file from the props alone.
          if (olds?.name === undefined) return undefined;
          const file = yield* fileOf(olds);
          const content = yield* readFileIfPresent(file);
          if (content === undefined) return undefined;

          const observedHash = yield* sha256(content);
          const attrs = attributesOf(
            olds,
            file,
            { contentHash: output?.contentHash ?? observedHash, observedHash },
            yield* observeState(olds),
          );
          if (output) return attrs;

          // Without prior state, adopt only a file that carries our branding.
          const owned = yield* hasAlchemyTags(id, parseMarker(content));
          return owned ? attrs : unownedUnlessPrevious(attrs, previous, "path");
        }),

        diff: Effect.fn(function* ({ id, instanceId, olds, news, output }) {
          if (!isResolved(news)) return undefined;
          if (
            olds &&
            (olds.name !== news.name ||
              (olds.scope ?? "system") !== (news.scope ?? "system") ||
              (yield* directoryOf(olds)) !== (yield* directoryOf(news)))
          ) {
            return { action: "replace", deleteFirst: true } as const;
          }
          if (!output) return undefined;

          const marker = renderMarker(yield* createInternalTags(id), instanceId);
          const desiredHash = yield* sha256(renderUnit(news, marker));
          if (desiredHash !== output.contentHash) return { action: "update" } as const;

          // The props did not change, but the file or the unit may have, out of band.
          const live = yield* readFileIfPresent(output.path);
          if (live === undefined || (yield* sha256(live)) !== output.contentHash) {
            return { action: "update" } as const;
          }
          const state = yield* observeState(news);
          const active = state?.activeState === "active";
          if ((news.running !== false) !== active) return { action: "update" } as const;
          return undefined;
        }),

        reconcile: Effect.fn(function* ({ id, instanceId, news, session }) {
          const scope = news.scope ?? "system";
          const unitName = unitNameOf(news.name);
          const file = yield* fileOf(news);
          const desired = renderUnit(news, renderMarker(yield* createInternalTags(id), instanceId));
          const desiredHash = yield* sha256(desired);

          // Observe
          const live = yield* readFileIfPresent(file);
          const changed = live === undefined || (yield* sha256(live)) !== desiredHash;

          // Ensure the file, then make systemd regenerate the unit from it.
          if (changed) {
            yield* fs.makeDirectory(path.dirname(file), { recursive: true });
            yield* writeFileAtomic(fs, file, desired, 0o644);
            yield* session.note(`Wrote ${file}`);
            yield* systemctl.daemonReload(scope);
          }

          // The generator drops a file it cannot parse without failing the reload.
          const before = yield* systemctl.show(scope, unitName);
          if (before === undefined) {
            return yield* new QuadletUnitError({
              path: file,
              message:
                `systemd did not generate '${unitName}' from '${file}'. ` +
                "Check the file's syntax with `podman-system-generator --dryrun` " +
                `${scope === "user" ? "--user " : ""}and that Podman's Quadlet generator is installed.`,
            });
          }

          // Sync the run state.
          const active = before.activeState === "active";
          if (news.running === false) {
            if (active) yield* systemctl.stop(scope, unitName);
          } else if (!active) {
            yield* systemctl.start(scope, unitName);
          } else if (changed) {
            yield* systemctl.restart(scope, unitName);
          }

          return attributesOf(
            news,
            file,
            { contentHash: desiredHash, observedHash: desiredHash },
            yield* systemctl.show(scope, unitName),
          );
        }),

        delete: Effect.fn(function* ({ instanceId, olds, output }) {
          const scope = olds?.scope ?? output.scope;
          const file = output.path;
          const unitName = output.unitName;

          // A replacement under the same name rewrote the file under its own
          // instance: the old generation must not stop or remove it.
          const live = yield* readFileIfPresent(file);
          const owner = live === undefined ? undefined : parseMarker(live)["alchemy::instance"];
          if (owner !== undefined && owner !== instanceId) return;

          if ((yield* systemctl.show(scope, unitName)) !== undefined) {
            yield* systemctl.stop(scope, unitName);
          }
          yield* fs.remove(file, { force: true });
          yield* systemctl.daemonReload(scope);
        }),
      });
    }),
  );
