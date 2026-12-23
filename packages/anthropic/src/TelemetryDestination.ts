import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { asOAuth } from "./Credentials.ts";
import { isGeneratedName, jsonEqual, physicalName } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Every telemetry destination request names this beta. */
const TELEMETRY_BETA = ["telemetry-destinations-2026-08-11"];

export interface TelemetryDestinationProps {
  /**
   * The destination's name. If omitted, a unique name is generated from the
   * stack, stage and logical ID. Renaming updates it in place.
   */
  name?: string;
  /**
   * The OTLP/HTTP endpoint spans are sent to, such as your collector or
   * your observability vendor's ingest URL.
   */
  endpointUrl: string;
  /**
   * Headers sent with every export, usually the vendor's API key. Values
   * are write-only: the API returns the names alone, so a changed value is
   * sent again on every deploy that changes `headers`.
   */
  headers?: Record<string, string | Redacted.Redacted<string>>;
  /**
   * Whether spans carry prompt and response content, or only metadata
   * (model, tokens, timings).
   * @default "metadata_only"
   */
  contentMode?: "metadata_only" | "content";
  /**
   * The workspaces whose spans are sent: `"all"`, or the ids to include or
   * to leave out.
   */
  workspaces: "all" | { include: string[] } | { exclude: string[] };
  /**
   * Whether the destination is sending. A disabled destination keeps its
   * configuration and receives nothing.
   * @default true
   */
  enabled?: boolean;
}

export interface TelemetryDestinationAttributes {
  /** The destination's id. */
  destinationId: string;
  /** The destination's name. */
  name: string;
  /** The endpoint spans are sent to. */
  endpointUrl: string;
  /** The names of the headers sent with every export. */
  headerNames: string[];
  /** Whether the destination is sending. */
  enabled: boolean;
  /** When the destination was created, RFC 3339. */
  createdAt: string;
}

export interface TelemetryDestination extends Resource<
  "Anthropic.TelemetryDestination",
  TelemetryDestinationProps,
  TelemetryDestinationAttributes,
  never,
  Providers
> {}

/**
 * A telemetry destination: an OpenTelemetry endpoint your organization's
 * traces are exported to, so Claude API calls and agent sessions show up in
 * the observability tool you already use.
 *
 * Creating, changing or deleting a destination takes an OAuth access token
 * with the `org:admin` scope (`authToken` in the Anthropic profile, or
 * `ANTHROPIC_AUTH_TOKEN`): an Admin API key can only read and test one.
 * @see https://platform.claude.com/docs/en/manage-claude/telemetry-destinations
 *
 * ### Exporting traces
 * **Example:** Send every workspace's spans to a collector
 * ```typescript
 * yield* Anthropic.TelemetryDestination("Collector", {
 *   endpointUrl: "https://otel.example.com",
 *   headers: { authorization: Config.Redacted("OTEL_TOKEN") },
 *   workspaces: "all",
 * });
 * ```
 *
 * **Example:** One workspace, with prompt and response content
 * ```typescript
 * yield* Anthropic.TelemetryDestination("StagingTraces", {
 *   endpointUrl: "https://otel.example.com",
 *   contentMode: "content",
 *   workspaces: { include: [staging.workspaceId] },
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const TelemetryDestination = Resource<TelemetryDestination>(
  "Anthropic.TelemetryDestination",
);

const toAttributes = (
  destination: organizations.BetaTelemetryDestination,
): TelemetryDestinationAttributes => ({
  destinationId: destination.id,
  name: destination.display_name ?? "",
  endpointUrl: destination.endpoint_url,
  headerNames: [...destination.header_names].sort(),
  enabled: destination.state.type === "enabled",
  createdAt: destination.created_at,
});

const toWireWorkspaces = (workspaces: TelemetryDestinationProps["workspaces"]) =>
  workspaces === "all"
    ? { type: "all" }
    : "include" in workspaces
      ? { type: "include", workspace_ids: [...workspaces.include].sort() }
      : { type: "exclude", workspace_ids: [...workspaces.exclude].sort() };

const revealHeaders = (headers: TelemetryDestinationProps["headers"]) =>
  Object.fromEntries(
    Object.entries(headers ?? {}).map(([name, value]) => [
      name,
      Redacted.isRedacted(value) ? Redacted.value(value) : value,
    ]),
  );

const observeDestination = (destinationId: string) =>
  organizations
    .getTelemetryDestination({ destination_id: destinationId, anthropicBeta: TELEMETRY_BETA })
    .pipe(
      Effect.map((destination): organizations.BetaTelemetryDestination | undefined => destination),
      Effect.catchTag("NotFound", () => Effect.undefined),
      asOAuth,
    );

const findByName = (name: string) =>
  organizations.listTelemetryDestinations.items({ anthropicBeta: TELEMETRY_BETA }).pipe(
    Stream.filter((destination) => destination.display_name === name),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asOAuth,
  );

export const TelemetryDestinationProvider = () =>
  Provider.effect(
    TelemetryDestination,
    Effect.gen(function* () {
      return {
        stables: ["destinationId", "createdAt"],
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = yield* physicalName(id, olds?.name);
          const destination =
            output !== undefined
              ? yield* observeDestination(output.destinationId)
              : yield* findByName(name);
          if (destination === undefined) return undefined;
          const attrs = toAttributes(destination);
          // A destination has no metadata to stamp: one this stack has no
          // record of creating is somebody else's until adopted.
          return output !== undefined ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, olds, output, session }) {
          const name = yield* physicalName(id, news.name);
          const headers = revealHeaders(news.headers);
          const workspaces = toWireWorkspaces(news.workspaces);
          const contentMode = news.contentMode ?? "metadata_only";
          const enabled = news.enabled ?? true;

          // Observe — the id in state, else the destination of this name.
          let destination =
            output !== undefined
              ? yield* observeDestination(output.destinationId)
              : yield* findByName(name);

          // Ensure
          if (destination === undefined) {
            yield* session.note(`Creating telemetry destination ${name}...`);
            destination = yield* organizations
              .createTelemetryDestination({
                display_name: name,
                endpoint_url: news.endpointUrl,
                headers,
                traces: { enabled: true, content_mode: contentMode },
                workspaces,
                anthropicBeta: TELEMETRY_BETA,
              })
              .pipe(asOAuth);
          }

          // Sync — against what the API reports. Header values are
          // write-only, so they are compared with the last ones deployed.
          const wanted = new Set(Object.keys(headers).map((header) => header.toLowerCase()));
          const headersChanged =
            !jsonEqual([...destination.header_names].sort(), Object.keys(headers).sort()) ||
            (olds !== undefined && !jsonEqual(revealHeaders(olds.headers), headers));
          if (
            destination.display_name !== name ||
            destination.endpoint_url !== news.endpointUrl ||
            destination.traces.content_mode !== contentMode ||
            (destination.state.type === "enabled") !== enabled ||
            !jsonEqual(destination.workspaces, workspaces) ||
            headersChanged
          ) {
            destination = yield* organizations
              .updateTelemetryDestination({
                destination_id: destination.id,
                display_name: name,
                endpoint_url: news.endpointUrl,
                // The API merges headers by name: one that is no longer wanted
                // is removed by sending it as null.
                headers: headersChanged
                  ? {
                      ...Object.fromEntries(
                        destination.header_names
                          .filter((observed) => !wanted.has(observed.toLowerCase()))
                          .map((observed) => [observed, null]),
                      ),
                      ...headers,
                    }
                  : undefined,
                traces: { enabled: true, content_mode: contentMode },
                state: { type: enabled ? "enabled" : "disabled" },
                workspaces,
                anthropicBeta: TELEMETRY_BETA,
              })
              .pipe(asOAuth);
          }
          return toAttributes(destination);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* organizations
            .deleteTelemetryDestination({
              destination_id: output.destinationId,
              anthropicBeta: TELEMETRY_BETA,
            })
            .pipe(
              Effect.catchTag("NotFound", () => Effect.void),
              asOAuth,
            );
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(
            organizations.listTelemetryDestinations.items({ anthropicBeta: TELEMETRY_BETA }),
          ).pipe(asOAuth);
          return Array.from(all)
            .filter((destination) => isGeneratedName(destination.display_name))
            .map(toAttributes);
        }),
      };
    }),
  );
