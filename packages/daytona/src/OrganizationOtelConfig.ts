import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256Object } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  movesOrganization,
  organizationIdFor,
  withControlPlaneAuth,
  type OrganizationRef,
} from "./internal/Context.ts";
import { declarable } from "./internal/Declared.ts";
import { parentPending } from "./internal/Pending.ts";
import type { Ref } from "./internal/Ref.ts";
import { rejectV0State } from "./internal/V0State.ts";
import type { Providers } from "./Providers.ts";

export interface OrganizationOtelConfigProps {
  /** Organization to configure. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** OTLP/HTTP collector endpoint (`https://...`). Updated in place. */
  endpoint: string;
  /** Optional request headers (values are write-only and may be `Redacted`). Updated in place. */
  headers?: Record<string, string | Redacted.Redacted<string>>;
}

export interface OrganizationOtelConfigAttributes {
  /** Organization ID. */
  orgId: string;
  /** Configured OTLP/HTTP endpoint. */
  endpoint: string;
  /** Configured header names (values are write-only). */
  headerNames: string[];
  /** SHA-256 of the header map last written, used to detect header value changes. */
  headersHash: string;
  /** When the configuration was last updated. */
  updatedAt: string | undefined;
}

export type OrganizationOtelConfig = Resource<
  "Daytona.OrganizationOtelConfig",
  OrganizationOtelConfigProps,
  OrganizationOtelConfigAttributes,
  never,
  Providers
>;

/**
 * Configures an organization-wide OTLP/HTTP OpenTelemetry collector endpoint
 * in Daytona (`PUT /orgs/{org_id}/otel-config`).
 *
 * ### Exporting Telemetry to an OTLP Collector
 * **Example:** Forward organization sandbox telemetry to Axiom
 * ```typescript
 * export const Telemetry = Daytona.OrganizationOtelConfig("Telemetry", {
 *   endpoint: "https://api.axiom.co/v1/traces",
 *   headers: {
 *     Authorization: Config.Redacted("AXIOM_TOKEN"),
 *     "X-Axiom-Dataset": "daytona-traces",
 *   },
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const OrganizationOtelConfig = declarable<OrganizationOtelConfig>()(
  Resource<OrganizationOtelConfig>("Daytona.OrganizationOtelConfig"),
);

const unredactHeaders = (
  headers: Record<string, string | Redacted.Redacted<string>> | undefined,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(headers ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, Redacted.isRedacted(v) ? Redacted.value(v) : v]),
  );

const hashHeaders = (headers: Record<string, string>) => sha256Object(headers);

const cpAuth = withControlPlaneAuth("Daytona.OrganizationOtelConfig");

export const OrganizationOtelConfigProvider = () =>
  Provider.effect(
    OrganizationOtelConfig,
    Effect.succeed({
      stables: ["orgId"],
      nuke: { singleton: true },
      diff: Effect.fn(function* ({ news, output }) {
        yield* rejectV0State("Daytona.OrganizationOtelConfig", output, "orgId");
        if (output === undefined) return undefined;
        // An organization's ID is stable, so a pending one means it is being
        // created or replaced: move with it.
        const props = news as OrganizationOtelConfigProps;
        if (parentPending(props.organization)) return { action: "replace" } as const;
        if (!isResolved(news)) return undefined;
        if (yield* movesOrganization(news.organization, output)) {
          return { action: "replace" } as const;
        }
      }),
      read: Effect.fn(function* ({ olds, output, previous }) {
        yield* rejectV0State("Daytona.OrganizationOtelConfig", output, "orgId");
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        const observed = yield* cpAuth(
          organizations
            .getOtelConfig({ org_id: orgId })
            .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
        );
        if (observed === undefined || observed.endpoint === null) return undefined;
        const attrs: OrganizationOtelConfigAttributes = {
          orgId,
          endpoint: observed.endpoint,
          headerNames: observed.header_names,
          // Changed since we wrote it: header values may have been rotated, and
          // they can't be read back, so the saved hash no longer describes them.
          headersHash:
            (observed.updated_at ?? undefined) === output?.updatedAt
              ? (output?.headersHash ?? "")
              : "",
          updatedAt: observed.updated_at ?? undefined,
        };
        return output !== undefined ? attrs : unownedUnlessPrevious(attrs, previous, "orgId");
      }),
      reconcile: Effect.fn(function* ({ news, output }) {
        yield* rejectV0State("Daytona.OrganizationOtelConfig", output, "orgId");
        const orgId = yield* organizationIdFor(news.organization);
        const plainHeaders = unredactHeaders(news.headers);
        const headersHash = yield* hashHeaders(plainHeaders);

        const observed = yield* cpAuth(
          organizations
            .getOtelConfig({ org_id: orgId })
            .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
        );
        const headerNames = Object.keys(plainHeaders).sort();
        if (
          observed !== undefined &&
          observed.endpoint === news.endpoint &&
          deepEqual([...observed.header_names].sort(), headerNames) &&
          output?.headersHash === headersHash &&
          // A change since we wrote it may have rotated header values we can't read back.
          (observed.updated_at ?? undefined) === output.updatedAt
        ) {
          return {
            orgId,
            endpoint: observed.endpoint,
            headerNames: observed.header_names,
            headersHash,
            updatedAt: observed.updated_at ?? undefined,
          };
        }

        const saved = yield* cpAuth(
          organizations.setOtelConfig({
            org_id: orgId,
            endpoint: news.endpoint,
            headers: Object.keys(plainHeaders).length > 0 ? plainHeaders : undefined,
          }),
        );
        return {
          orgId,
          endpoint: saved.endpoint ?? news.endpoint,
          headerNames: saved.header_names,
          headersHash,
          updatedAt: saved.updated_at ?? undefined,
        };
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* rejectV0State("Daytona.OrganizationOtelConfig", output, "orgId");
        yield* cpAuth(
          organizations
            .deleteOtelConfig({ org_id: output.orgId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
