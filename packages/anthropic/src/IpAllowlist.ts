import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { asAdmin } from "./Credentials.ts";
import { jsonEqual } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Every IP allowlist request names this beta. */
const IP_ALLOWLIST_BETA = ["admin-ip-allowlist-2026-10-22"];

export interface IpAllowlistProps {
  /**
   * The addresses requests to your organization may come from, as CIDR
   * ranges (`203.0.113.0/24`) or single addresses. The list replaces the
   * organization's whole: a range left out is removed.
   */
  ipRanges: string[];
}

export interface IpAllowlistAttributes {
  /** The ranges on the organization's list. */
  ipRanges: string[];
  /**
   * Whether the list is enforced. Enforcement is switched in the Console,
   * not here: until it is on, the list has no effect.
   */
  enforced: boolean;
  /**
   * The ranges on the list before this stack first changed it: what
   * destroying the resource puts back.
   */
  ipRangesBefore: string[];
}

export interface IpAllowlist extends Resource<
  "Anthropic.IpAllowlist",
  IpAllowlistProps,
  IpAllowlistAttributes,
  never,
  Providers
> {}

/**
 * Your organization's IP allowlist: the addresses API requests may come
 * from. An organization has one, so declare it in one stack only.
 *
 * The list exists whether or not a stack declares it. Deploying replaces
 * it; destroying the resource puts back the ranges it held before the stack
 * first changed it. Whether the list is enforced is a switch in the
 * Console, and a change takes about 15 minutes to apply.
 *
 * :::caution
 * While the list is enforced, a deploy must come from an address on the new
 * list, and a list that leaves out your other systems shuts them out. Add
 * every address you call the API from before you turn enforcement on.
 * :::
 *
 * Managing it takes the organization's Admin API key (`adminApiKey` in the
 * Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://platform.claude.com/docs/en/manage-claude/admin-api
 *
 * ### Allowing addresses
 * **Example:** The office and the production network
 * ```typescript
 * yield* Anthropic.IpAllowlist("Allowed", {
 *   ipRanges: ["203.0.113.0/24", "198.51.100.7"],
 * });
 * ```
 *
 * **Example:** The addresses of a NAT gateway declared in the same stack
 * ```typescript
 * const address = yield* AWS.EC2.Eip("Egress", {});
 * yield* Anthropic.IpAllowlist("Allowed", {
 *   ipRanges: [address.publicIp],
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const IpAllowlist = Resource<IpAllowlist>("Anthropic.IpAllowlist");

const observe = organizations.getIpAllowlist({ anthropicBeta: IP_ALLOWLIST_BETA }).pipe(asAdmin);

const sorted = (ranges: ReadonlyArray<string>) => [...ranges].sort();

/**
 * Replaces the list with `ipRanges`, based on the version just read. A
 * `Conflict` means the list changed in between: read it again and retry.
 */
const replace = (ipRanges: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const current = yield* observe;
    if (jsonEqual(sorted(current.ip_ranges), sorted(ipRanges))) return current;
    return yield* organizations
      .replaceOrganizationIpAllowlist({
        ip_ranges: [...ipRanges],
        ip_ranges_version: current.ip_ranges_version,
        anthropicBeta: IP_ALLOWLIST_BETA,
      })
      .pipe(asAdmin);
  }).pipe(
    Effect.retry({
      while: (error) => error._tag === "Conflict",
      schedule: Schedule.exponential("200 millis"),
      times: 4,
    }),
  );

export const IpAllowlistProvider = () =>
  Provider.effect(
    IpAllowlist,
    Effect.gen(function* () {
      return {
        stables: ["ipRangesBefore"],
        read: Effect.fn(function* ({ output }) {
          if (output === undefined) return undefined;
          const list = yield* observe;
          return {
            ipRanges: sorted(list.ip_ranges),
            enforced: list.enforcement.type === "enabled",
            ipRangesBefore: output.ipRangesBefore,
          };
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          // Observe — the singleton always exists; remember what it held.
          const observed = yield* observe;
          const ipRangesBefore = output?.ipRangesBefore ?? sorted(observed.ip_ranges);

          // Sync
          if (!jsonEqual(sorted(observed.ip_ranges), sorted(news.ipRanges))) {
            yield* session.note(
              `Replacing the IP allowlist with ${news.ipRanges.length} range(s)...`,
            );
          }
          const list = yield* replace(news.ipRanges);
          return {
            ipRanges: sorted(list.ip_ranges),
            enforced: list.enforcement.type === "enabled",
            ipRangesBefore,
          };
        }),
        // Puts back what the organization had before the stack changed it.
        delete: Effect.fn(function* ({ output }) {
          yield* replace(output.ipRangesBefore);
        }),
      };
    }),
  );
