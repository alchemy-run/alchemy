import * as Mcp from "@distilled.cloud/motherduck/mcp";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { readAllContent } from "./internal/Content.ts";
import type { Providers } from "./Providers.ts";

/** MotherDuck stores at most this many UTF-8 bytes of Flight source. */
const MAX_SOURCE_BYTES = 204_800;

/** `sourceCode` is larger than MotherDuck stores for one Flight. */
export class FlightSourceTooLarge extends Data.TaggedError("FlightSourceTooLarge")<{
  readonly flightName: string;
  readonly bytes: number;
  readonly message: string;
}> {}

/** A Flight vanished right after its create. */
export class FlightUnavailable extends Data.TaggedError("FlightUnavailable")<{
  readonly flightName: string;
  readonly message: string;
}> {}

export interface FlightProps {
  /**
   * Name of the Flight, shown in the MotherDuck app and in logs. A user
   * can't own two Flights with one name. Changing it renames the same
   * Flight.
   */
  name: string;
  /**
   * Python source of the Flight: one file with a top-level `def main():`.
   * At most 204,800 bytes of UTF-8. A change publishes a new version.
   */
  sourceCode: string;
  /**
   * Contents of the `requirements.txt` installed before a run, one pinned
   * package per line.
   * @default ""
   */
  requirementsTxt?: string;
  /**
   * Five-field cron expression, in UTC, that runs the Flight. Without it
   * the Flight runs only on demand, and a schedule set outside Alchemy is
   * switched off.
   */
  scheduleCron?: string;
  /**
   * Non-secret values the Flight reads as environment variables.
   * @default {}
   */
  config?: Record<string, string>;
  /**
   * Names of MotherDuck secrets the Flight reads as environment variables.
   * @default []
   */
  secretNames?: string[];
  /**
   * Name of the MotherDuck access token the Flight connects with. Without
   * it a new Flight uses the owner's `MotherDuck Flights` token, and an
   * existing Flight keeps the token it has.
   */
  accessTokenName?: string;
  /**
   * Seconds one run may take; `0` is no limit. Without it a new Flight
   * gets the plan's default, and an existing Flight keeps its limit.
   */
  maxRuntimeSec?: number;
  /**
   * Size of the runner, named after its memory in GB: `F4`, `F16` or
   * `F32`. Without it a new Flight gets the plan's default (`F16`), and an
   * existing Flight keeps its size.
   */
  instanceType?: "F4" | "F16" | "F32" | (string & {});
}

export interface FlightAttributes {
  /** UUID of the Flight. */
  id: string;
  /** Name of the Flight. */
  name: string;
  /**
   * Number of the latest version. Versions start at 1; every change but a
   * rename or a schedule change adds one.
   */
  currentVersion: number;
  /** Status of the Flight, `ACTIVE` for one that can run. */
  status: string | undefined;
  /**
   * Status of the schedule: `ACTIVE` while the cron runs the Flight,
   * `DISABLED` after a schedule was removed, `undefined` for a Flight that
   * never had one.
   */
  scheduleStatus: string | undefined;
}

export type Flight = Resource<"MotherDuck.Flight", FlightProps, FlightAttributes, never, Providers>;

/**
 * A MotherDuck Flight: a Python job stored in MotherDuck that runs on a
 * cron schedule or on demand. The Flight belongs to the user of the
 * deploying token.
 *
 * Alchemy tracks a Flight by its id. A `name` change renames it, a schedule
 * change edits it in place, and any other change publishes a new version;
 * nothing replaces it. Deploying never runs a Flight: start a run from the
 * MotherDuck app, or with the `run_flight` tool, yourself.
 * @see https://motherduck.com/docs/key-tasks/flights/
 *
 * ### Creating a Flight
 * **Example:** A Flight that runs on demand
 * ```typescript
 * const flight = yield* MotherDuck.Flight("Refresh", {
 *   name: "refresh-orders",
 *   sourceCode: `
 * import duckdb
 *
 * def main():
 *     duckdb.connect("md:").sql("create or replace table orders_daily as from orders")
 * `,
 * });
 * ```
 *
 * **Example:** A Flight from a file, with its requirements
 * ```typescript
 * const fs = yield* FileSystem.FileSystem;
 * const flight = yield* MotherDuck.Flight("Refresh", {
 *   name: "refresh-orders",
 *   sourceCode: yield* fs.readFileString("./flights/refresh.py"),
 *   requirementsTxt: "requests==2.32.3\n",
 * });
 * ```
 *
 * ### Scheduling a Flight
 * `scheduleCron` is a five-field cron expression in UTC. Removing it
 * switches the schedule off.
 *
 * **Example:** Run every day at 06:00 UTC
 * ```typescript
 * yield* MotherDuck.Flight("Refresh", {
 *   name: "refresh-orders",
 *   sourceCode,
 *   scheduleCron: "0 6 * * *",
 * });
 * ```
 *
 * ### Configuring a run
 * **Example:** Config, secrets, and the token a run connects with
 * ```typescript
 * yield* MotherDuck.Flight("Refresh", {
 *   name: "refresh-orders",
 *   sourceCode,
 *   config: { TARGET_DATABASE: "analytics" },
 *   secretNames: ["stripe_api_key"],
 *   accessTokenName: "flights-read-write",
 * });
 * ```
 *
 * **Example:** A larger runner with a one-hour limit
 * ```typescript
 * yield* MotherDuck.Flight("Refresh", {
 *   name: "refresh-orders",
 *   sourceCode,
 *   instanceType: "F32",
 *   maxRuntimeSec: 3600,
 * });
 * ```
 *
 * ### Deleting a Flight
 * A Flight is retained by default: `alchemy destroy` and removing the
 * resource stop tracking it and leave it in MotherDuck, schedule included.
 * Opt into deletion with `RemovalPolicy.destroy()`, which deletes the
 * Flight with its versions, schedule and run history.
 *
 * **Example:** A Flight that outlives the stack (the default)
 * ```typescript
 * yield* MotherDuck.Flight("Refresh", { name: "refresh-orders", sourceCode });
 * ```
 *
 * **Example:** A Flight deleted with the stack
 * ```typescript
 * import * as RemovalPolicy from "alchemy/RemovalPolicy";
 *
 * yield* MotherDuck.Flight("Preview", {
 *   name: "preview-refresh",
 *   sourceCode,
 * }).pipe(RemovalPolicy.destroy());
 * ```
 *
 * ### Declaring a Flight that already exists
 * MotherDuck has no tags, and a Flight has no field that can mark it as
 * Alchemy's, so Alchemy can't tell who created one. When the deploying
 * user already owns a Flight with the declared `name`, including one a
 * previous destroy left behind, it is only taken over with `--adopt` or
 * `adopt(true)`.
 *
 * **Example:** Take over an existing Flight
 * ```typescript
 * yield* MotherDuck.Flight("Refresh", {
 *   name: "refresh-orders",
 *   sourceCode,
 * }).pipe(adopt(true));
 * ```
 *
 * @resource
 * @product Flight
 */
export const Flight = Resource<Flight>("MotherDuck.Flight", { defaultRemovalPolicy: "retain" });

/** A Flight as every tool returns it, once it is known to have an id. */
type Stored = Mcp.ListFlightsResponseFlightsItem & { flight_id: string };

/**
 * MotherDuck marks every member of a result optional. A Flight that comes
 * back without an id can't be tracked, so it fails here instead.
 */
const identified = <F extends { flight_id?: string | undefined }>(
  flight: F | undefined,
  flightName: string,
) =>
  flight?.flight_id === undefined
    ? Effect.fail(
        new FlightUnavailable({
          flightName,
          message: `MotherDuck returned Flight "${flightName}" without an id`,
        }),
      )
    : Effect.succeed({ ...flight, flight_id: flight.flight_id });

const toAttributes = (flight: Stored, name: string): FlightAttributes => ({
  id: flight.flight_id,
  name: flight.flight_name ?? name,
  currentVersion: flight.current_version ?? 1,
  status: flight.status,
  scheduleStatus: flight.schedule_status ?? undefined,
});

/** The Flight with its whole current source, or `undefined` when it is gone. */
const observe = (id: string, name: string) =>
  readAllContent(
    (content_offset) => Mcp.getFlight({ id, content_offset }),
    ({ flight }) => ({
      content: flight?.version_info?.source_code,
      window: flight?.version_info?.source_read,
    }),
  ).pipe(
    Effect.flatMap(({ first, content }) =>
      Effect.map(identified(first.flight, name), (flight) => ({ flight, sourceCode: content })),
    ),
    Effect.catchTag("FlightNotFound", () => Effect.undefined),
  );

/** The deploying user's Flight with this exact name. Names are unique per owner. */
const findByName = Effect.fn(function* (name: string) {
  // `keywords` filters inside one page, so every page is read.
  // ponytail: 40 pages of 50 = 2,000 Flights per owner; raise it if someone gets there.
  for (let page = 0; page < 40; page++) {
    const { flights, has_more } = yield* Mcp.listFlights({
      owner_only: true,
      limit: 50,
      offset: page * 50,
    });
    const match = flights?.find((flight) => flight.flight_name === name);
    if (match || !has_more) return match;
  }
  return undefined;
});

const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

const sameMap = (a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

export const FlightProvider = () =>
  Provider.succeed(Flight, {
    stables: ["id"],
    // No `list`: nothing marks a Flight as made by Alchemy, so listing would
    // hand every Flight the user owns to an account-wide teardown.
    read: Effect.fn(function* ({ olds, output }) {
      if (output !== undefined) {
        const found = yield* Mcp.getFlight({ id: output.id, content_limit: 1 }).pipe(
          Effect.catchTag("FlightNotFound", () => Effect.undefined),
        );
        return found && toAttributes(yield* identified(found.flight, output.name), output.name);
      }
      // No state: a Flight the user already owns under this name may be
      // anyone's work, so taking it over needs `--adopt`.
      const match = yield* findByName(olds.name);
      return match && Unowned(toAttributes(yield* identified(match, olds.name), olds.name));
    }),
    reconcile: Effect.fn(function* ({ news, output, session }) {
      const bytes = yield* Effect.sync(() => new TextEncoder().encode(news.sourceCode).length);
      if (bytes > MAX_SOURCE_BYTES) {
        return yield* new FlightSourceTooLarge({
          flightName: news.name,
          bytes,
          message: `sourceCode of Flight "${news.name}" is ${bytes} bytes; MotherDuck stores at most ${MAX_SOURCE_BYTES}`,
        });
      }

      // What a version holds. An update keeps a field left out, so the
      // fields with a known empty value are always sent, and the three
      // whose default is the plan's only when declared.
      const version = {
        source_code: news.sourceCode,
        requirements_txt: news.requirementsTxt ?? "",
        config: news.config ?? {},
        flight_secret_names: news.secretNames ?? [],
        access_token_name: news.accessTokenName,
        max_runtime_sec: news.maxRuntimeSec,
        instance_type: news.instanceType,
      };

      // Observe: the id in state is the Flight's identity.
      let observed = output ? yield* observe(output.id, news.name) : undefined;

      // Ensure. A name the user already holds fails here with
      // FlightAlreadyExists; `read` offers that Flight for adoption first.
      if (!observed) {
        yield* session.note(`Creating Flight "${news.name}"...`);
        const created = yield* Mcp.createFlight({
          name: news.name,
          schedule_cron: news.scheduleCron,
          ...version,
        });
        const { flight_id } = yield* identified(created.flight, news.name);
        observed = yield* observe(flight_id, news.name);
        if (!observed) {
          return yield* new FlightUnavailable({
            flightName: news.name,
            message: `MotherDuck Flight ${flight_id} vanished after create`,
          });
        }
      }
      const { flight, sourceCode } = observed;
      const stored: Mcp.GetFlightResponseFlightVersionInfo = flight.version_info ?? {};

      // Sync, as one update. Version fields publish a version even when
      // identical, so they are sent only when a stored one differs.
      const versionChanged =
        sourceCode !== version.source_code ||
        (stored.requirements_txt ?? "") !== version.requirements_txt ||
        !sameMap(stored.config ?? {}, version.config) ||
        !sameSet(stored.flight_secret_names ?? [], version.flight_secret_names) ||
        (version.access_token_name !== undefined &&
          version.access_token_name !== stored.access_token_name) ||
        (version.max_runtime_sec !== undefined &&
          version.max_runtime_sec !== stored.max_runtime_sec) ||
        (version.instance_type !== undefined && version.instance_type !== stored.instance_type);

      // A removed schedule keeps its cron and reads back as DISABLED.
      // Clearing a Flight that never had a schedule is an error, so the
      // clearing value is sent only for a schedule that is on.
      const scheduled = flight.schedule_cron != null && flight.schedule_status !== "DISABLED";
      const schedule_cron =
        news.scheduleCron === undefined
          ? scheduled
            ? ""
            : undefined
          : !scheduled || flight.schedule_cron !== news.scheduleCron
            ? news.scheduleCron
            : undefined;

      const name = flight.flight_name !== news.name ? news.name : undefined;

      if (!versionChanged && schedule_cron === undefined && name === undefined) {
        return toAttributes(flight, news.name);
      }
      yield* session.note(
        versionChanged
          ? `Publishing a new version of Flight "${news.name}"...`
          : `Updating Flight "${news.name}"...`,
      );
      const updated = yield* Mcp.updateFlight({
        id: flight.flight_id,
        name,
        schedule_cron,
        ...(versionChanged ? version : {}),
      });
      return toAttributes(yield* identified(updated.flight, news.name), news.name);
    }),
    // Reached only with `RemovalPolicy.destroy()`: a Flight is retained by default.
    delete: Effect.fn(function* ({ output }) {
      yield* Mcp.deleteFlight({ id: output.id }).pipe(
        Effect.catchTag("FlightNotFound", () => Effect.void),
      );
    }),
  });
