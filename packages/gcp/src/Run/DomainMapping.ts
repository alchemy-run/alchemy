import * as run from "@distilled.cloud/gcp/run_v1";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { normalizeDnsName, type DnsRecord } from "alchemy/DNS/Adapter";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { tagRecord } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { GcpEnvironment } from "../Environment.ts";
import { inLookupProject } from "../internal/Lookup.ts";
import { alchemyLabelKeys, createInternalLabels, hasAlchemyLabels } from "../Labels.ts";
import type { Providers } from "../Providers.ts";

export interface DomainMappingProps {
  /** Fully qualified hostname under a verified domain. */
  domain: string;
  /** Cloud Run service ID in the same location. */
  routeName: string;
  /** Cloud Run region. Defaults to the provider region. */
  location?: string;
}

export interface DomainMappingLookup {
  /** Fully qualified hostname to look up. */
  domain: string;
  /** Cloud Run region. Defaults to the provider region. */
  location?: string;
  /** Project ID. Defaults to the provider project. */
  project?: string;
}

export type DomainMapping = Resource<
  "GCP.Run.DomainMapping",
  DomainMappingProps,
  {
    /** Full resource name, including project and location. */
    name: string;
    /** Google Cloud project ID. */
    project: string;
    /** Cloud Run region. */
    location: string;
    /** Normalized hostname. */
    domain: string;
    /** Mapped Cloud Run service ID. */
    routeName: string;
    /** Google-assigned identity of this generation of the mapping. */
    uid: string;
    /** Fully qualified DNS records to publish for the managed certificate. */
    records: DnsRecord[];
    /** Last observed Ready condition. Certificate issuance can outlive the deploy. */
    ready: boolean;
  },
  never,
  Providers,
  DomainMappingLookup
>;

/**
 * Maps a verified domain to a Cloud Run service in a supported region.
 * [Cloud Run domain mapping](https://cloud.google.com/run/docs/mapping-custom-domains)
 * is in preview. Google issues the managed certificate after DNS propagates.
 * Changing the service or region for a hostname deletes the old mapping first.
 *
 * ### Mapping a service
 * **Example:** Publish the returned records with Cloud DNS
 * ```typescript
 * const service = yield* GCP.Run.Service("Api", {
 *   location: "us-central1",
 *   template: { containers: [{ image: "us-docker.pkg.dev/cloudrun/container/hello" }] },
 * });
 * const mapping = yield* GCP.Run.DomainMapping("Domain", {
 *   domain: "api.example.com",
 *   location: service.location,
 *   routeName: service.serviceId,
 * });
 * yield* GCP.DNS.RecordList("Records", { zone: "example", records: mapping.records });
 * ```
 *
 * @category Run
 * @resource
 */
export const DomainMapping = Resource<DomainMapping>("GCP.Run.DomainMapping");

export class DomainMappingError extends Data.TaggedError("GCP.Run.DomainMappingError")<{
  mappingName: string;
  message: string;
}> {}

const target = (project: string, location: string, domain: string) => {
  const parent = `projects/${project}/locations/${location}`;
  return { project, location, domain, parent, name: `${parent}/domainmappings/${domain}` };
};

const identify = Effect.fn(function* ({ domain, location }: DomainMappingLookup) {
  const env = yield* GcpEnvironment.current;
  return target(env.project, (location ?? env.region).toLowerCase(), normalizeDnsName(domain));
});

const get = (name: string) =>
  run
    .getProjectsLocationsDomainmappings({ name })
    .pipe(Effect.catchTag("NotFound", () => Effect.succeed(undefined)));

const isAddress = (type: unknown): type is "A" | "AAAA" | "CNAME" =>
  type === "A" || type === "AAAA" || type === "CNAME";

const ready = (mapping: run.DomainMapping) =>
  mapping.status?.conditions?.find((condition) => condition.type === "Ready");

const toAttrs = Effect.fn(function* (
  {
    name,
    project,
    location,
    domain,
  }: Pick<DomainMapping["Attributes"], "name" | "project" | "location" | "domain">,
  mapping: run.DomainMapping,
) {
  const uid = mapping.metadata?.uid;
  const routeName = mapping.spec?.routeName;
  if (!uid || !routeName) {
    return yield* new DomainMappingError({
      mappingName: name,
      message: "Missing Cloud Run mapping UID or route name",
    });
  }
  const records: DnsRecord[] = [];
  for (const { type, rrdata } of mapping.status?.resourceRecords ?? []) {
    if (!rrdata || !isAddress(type)) continue;
    // Google returns a relative name for subdomains and omits it at the apex.
    records.push({ name: domain, type, value: rrdata });
  }
  return {
    name,
    project,
    location,
    domain,
    uid,
    routeName,
    records,
    ready: ready(mapping)?.status === "True",
  };
});

const polling = { times: 10, schedule: Schedule.spaced("3 seconds") };

const failed = (mapping: run.DomainMapping) => {
  const condition = ready(mapping);
  return (
    condition?.status === "False" &&
    condition.severity !== "Info" &&
    condition.severity !== "Warning"
  );
};

const waitForRemoval = Effect.fn(function* (name: string, uid: string) {
  const remaining = yield* get(name).pipe(
    Effect.repeat({ ...polling, until: (mapping) => mapping?.metadata?.uid !== uid }),
  );
  if (remaining?.metadata?.uid === uid) {
    return yield* new DomainMappingError({
      mappingName: name,
      message: "Timed out deleting Cloud Run domain mapping",
    });
  }
});

const remove = Effect.fn(function* ({
  name,
  uid,
}: Pick<DomainMapping["Attributes"], "name" | "uid">) {
  const current = yield* get(name);
  if (current?.metadata?.uid !== uid) return;
  if (!current.metadata.deletionTimestamp) {
    yield* run
      .deleteProjectsLocationsDomainmappings({ name })
      .pipe(Effect.catchTag("NotFound", () => Effect.void));
  }
  yield* waitForRemoval(name, uid);
});

export const DomainMappingProvider = () =>
  Provider.succeed(DomainMapping, {
    stables: ["name", "project", "domain", "location", "routeName"],
    diff: Effect.fn(function* ({ news, output }) {
      if (!output) return undefined;
      // Replacing the service hides its outputs during planning. Cloud Run
      // cannot patch a mapping, even when only the target service changes.
      if (!isResolved(news)) {
        return {
          action: "replace" as const,
          deleteFirst:
            !("domain" in news) ||
            typeof news.domain !== "string" ||
            normalizeDnsName(news.domain) === output.domain,
        };
      }
      const next = yield* identify(news);
      if (next.name !== output.name || news.routeName !== output.routeName) {
        return { action: "replace" as const, deleteFirst: next.domain === output.domain };
      }
      if (!output.records.length) return { action: "update" as const };
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      const identity = yield* identify(props);
      const mapping = yield* get(identity.name);
      if (mapping && !mapping.metadata?.deletionTimestamp) return yield* toAttrs(identity, mapping);
      return undefined;
    }, inLookupProject),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const identity = output ?? (yield* identify(olds));
      const mapping = yield* get(identity.name);
      if (!mapping || mapping.metadata?.deletionTimestamp) return undefined;
      const attrs = yield* toAttrs(identity, mapping);
      // The v1 API has no patch operation. Adopted mappings retain their labels.
      if (output) return output.uid === attrs.uid ? attrs : Unowned(attrs);
      if (previous?.uid === attrs.uid) return attrs;
      return (yield* hasAlchemyLabels(id, tagRecord(mapping.metadata?.labels)))
        ? attrs
        : Unowned(attrs);
    }),

    list: () =>
      Effect.gen(function* () {
        const { project } = yield* GcpEnvironment.current;
        const found: DomainMapping["Attributes"][] = [];
        let token: string | undefined;
        do {
          const page = yield* run.listProjectsLocationsDomainmappings({
            parent: `projects/${project}/locations/-`,
            labelSelector: alchemyLabelKeys.stack,
            continue: token,
          });
          for (const mapping of page.items ?? []) {
            const meta = mapping.metadata;
            const domain = meta?.name;
            const region = meta?.labels?.["cloud.googleapis.com/location"];
            if (
              domain &&
              region &&
              meta.uid &&
              !meta.deletionTimestamp &&
              mapping.spec?.routeName &&
              meta.labels?.[alchemyLabelKeys.stack]
            ) {
              found.push(yield* toAttrs(target(project, region, domain), mapping));
            }
          }
          token = page.metadata?.continue;
        } while (token);
        return found;
      }),

    reconcile: Effect.fn(function* ({ id, news, output, olds, protected: protectedMapping }) {
      const identity = yield* identify(news);
      const { name, parent, project, domain } = identity;
      const labels = yield* createInternalLabels(id);
      const ensure = Effect.fn(function* () {
        let current = yield* get(name);
        if (current?.metadata?.deletionTimestamp && current.metadata.uid) {
          yield* waitForRemoval(name, current.metadata.uid);
          current = yield* get(name);
        }
        if (current) {
          const observed = yield* toAttrs(identity, current);
          // Deferred adoption reaches reconcile without a plan-time diff.
          const adopting =
            !olds && output?.uid === observed.uid && observed.routeName !== news.routeName;
          // An interrupted delete-first replacement can leave a mapping for
          // the previous target without a checkpointed UID. Only recover
          // mappings belonging to this stack, stage and logical resource.
          const staleTarget = !output && observed.routeName !== news.routeName;
          const failedCreate = !observed.records.length && failed(current);
          const retry =
            (staleTarget || failedCreate) &&
            (yield* hasAlchemyLabels(id, tagRecord(current.metadata?.labels)));
          if (!adopting && !retry) return;
          if (protectedMapping)
            return yield* new DomainMappingError({
              mappingName: name,
              message: "Cannot replace a protected domain mapping",
            });
          yield* remove(observed);
        }
        yield* run
          .createProjectsLocationsDomainmappings({
            parent,
            apiVersion: "domains.cloudrun.com/v1",
            kind: "DomainMapping",
            metadata: { name: domain, namespace: project, labels },
            spec: { routeName: news.routeName, certificateMode: "AUTOMATIC" },
          })
          .pipe(
            Effect.catchTag("Conflict", (error) =>
              Effect.gen(function* () {
                const winner = yield* get(name);
                if (!winner || winner.metadata?.deletionTimestamp) return yield* error;
              }),
            ),
          );
      });
      yield* ensure().pipe(
        Effect.retry({
          while: (error) => error._tag === "Conflict",
          times: 2,
          schedule: Schedule.spaced("2 seconds"),
        }),
      );
      // DNS must be published before Google can issue the managed certificate.
      const attrs = yield* Effect.gen(function* () {
        const current = yield* get(name);
        if (!current || current.metadata?.deletionTimestamp) return undefined;
        const observed = yield* toAttrs(identity, current);
        if (
          observed.uid !== output?.uid &&
          !(yield* hasAlchemyLabels(id, tagRecord(current.metadata?.labels)))
        ) {
          return yield* new DomainMappingError({
            mappingName: name,
            message: "Another owner claimed this domain mapping",
          });
        }
        if (observed.routeName !== news.routeName) {
          return yield* new DomainMappingError({
            mappingName: name,
            message: "Domain mapping targets another service",
          });
        }
        if (observed.records.length) return observed;
        if (failed(current)) {
          const condition = ready(current);
          return yield* new DomainMappingError({
            mappingName: name,
            message: condition?.message ?? condition?.reason ?? "Domain mapping failed",
          });
        }
        return undefined;
      }).pipe(Effect.repeat({ ...polling, until: (value) => value !== undefined }));
      if (!attrs)
        return yield* new DomainMappingError({
          mappingName: name,
          message: "Timed out waiting for Cloud Run DNS records",
        });
      return attrs;
    }),

    delete: ({ output }) => remove(output),
  });
