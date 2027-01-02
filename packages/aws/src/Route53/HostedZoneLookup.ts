import * as route53 from "@distilled.cloud/aws/route-53";
import { normalizeDnsName } from "alchemy/Util/Dns";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

export class HostedZoneLookupInvalidProps extends Data.TaggedError("HostedZoneLookupInvalidProps")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/**
 * More than one public hosted zone has the name a hostname resolves to, so
 * inference can't tell which one the domain is delegated to.
 */
export class AmbiguousHostedZone extends Data.TaggedError("AmbiguousHostedZone")<{
  readonly domainName: string;
  readonly zoneName: string;
  readonly hostedZoneIds: readonly string[];
  readonly message: string;
}> {}

/** A zone name as Route 53 lists it: lowercase, one trailing dot. */
const normalizeZoneName = (name: string): string => `${normalizeDnsName(name)}.`;

/**
 * Find the most specific PUBLIC Route 53 hosted zone containing
 * `domainName`, walking up its labels (`svc.api.example.com` →
 * `api.example.com` → `example.com`). Names compare case-insensitively.
 * Wildcard labels (`*`) never name a zone, so they fall through to the
 * parent naturally. Returns the bare zone id (no `/hostedzone/` prefix), or
 * `undefined` when no public zone matches. Fails with
 * {@link AmbiguousHostedZone} when two public zones share the matching name.
 *
 * Shared by every provider that infers a hosted zone from a hostname
 * (Route 53 Record/Records, ACM Certificate validation, ECS Service DNS).
 */
export const findPublicHostedZoneId = Effect.fn("findPublicHostedZoneId")(function* (
  domainName: string,
) {
  const labels = normalizeZoneName(domainName)
    .split(".")
    .filter((label) => label.length > 0);
  for (let i = 0; i < labels.length - 1; i++) {
    const candidate = `${labels.slice(i).join(".")}.`;
    // Every zone with this name, public and private, in one page: a private
    // zone may be listed before the public one.
    const listed = yield* route53.listHostedZonesByName({
      DNSName: candidate,
      MaxItems: 100,
    });
    const ids = (listed.HostedZones ?? []).flatMap((zone) =>
      zone.Id !== undefined &&
      zone.Name !== undefined &&
      normalizeZoneName(zone.Name) === candidate &&
      zone.Config?.PrivateZone !== true
        ? [zone.Id.replace(/^\/hostedzone\//, "")]
        : [],
    );
    if (ids.length > 1) {
      return yield* new AmbiguousHostedZone({
        domainName,
        zoneName: candidate,
        hostedZoneIds: ids,
        message:
          `${ids.length} public Route 53 hosted zones are named "${candidate}" ` +
          `(${ids.join(", ")}), so the zone for "${domainName}" is ambiguous — ` +
          `pass "hostedZoneId" explicitly.`,
      });
    }
    if (ids.length === 1) return ids[0];
  }
  return undefined;
});

/**
 * Resolve the hosted zone for `domainName`: the explicit id when given,
 * otherwise the most specific public zone in the account (see
 * {@link findPublicHostedZoneId}). Fails with an actionable error when
 * neither yields a zone.
 */
export const resolveHostedZoneId = Effect.fn("resolveHostedZoneId")(function* (
  hostedZoneId: string | undefined,
  domainName: string,
) {
  if (hostedZoneId !== undefined) {
    return hostedZoneId;
  }
  const inferred = yield* findPublicHostedZoneId(domainName);
  if (inferred === undefined) {
    return yield* new HostedZoneLookupInvalidProps({
      message:
        `No public Route 53 hosted zone in this account contains "${domainName}" — ` +
        `create the zone first or pass "hostedZoneId" explicitly.`,
    });
  }
  return inferred;
});
