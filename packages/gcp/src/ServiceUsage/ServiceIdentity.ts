import * as serviceusage from "@distilled.cloud/gcp/unstable/serviceusage_v1beta1";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { GcpEnvironment } from "../Environment.ts";
import { waitForOperation } from "../Operation.ts";
import type { Providers } from "../Providers.ts";

export type ServiceIdentityProps = {
  /**
   * Project the service agent belongs to. Defaults to the current GCP
   * project. Changing it replaces the resource.
   */
  project?: string;
  /**
   * Service whose agent to create, such as `iap.googleapis.com` or
   * `pubsub.googleapis.com`. Changing it replaces the resource.
   */
  service: string;
};

export type ServiceIdentity = Resource<
  "GCP.ServiceUsage.ServiceIdentity",
  ServiceIdentityProps,
  {
    /** Project the service agent belongs to. */
    project: string;
    /** Service identifier, such as `iap.googleapis.com`. */
    service: string;
    /**
     * The service agent's email, such as
     * `service-123456789@gcp-sa-iap.iam.gserviceaccount.com`.
     */
    email: string;
    /** The agent as an IAM member: `serviceAccount:{email}`. */
    member: string;
  },
  never,
  Providers
>;

/**
 * The service agent (service identity) a Google API acts as in a project,
 * such as Identity-Aware Proxy's `service-{number}@gcp-sa-iap.iam.gserviceaccount.com`.
 *
 * Google creates many agents lazily, the first time the service needs one,
 * so a grant to an agent that does not exist yet fails. This resource
 * creates it with `services.generateServiceIdentity` (the API behind
 * `gcloud beta services identity create`) and returns its email, which
 * other resources can grant roles to. Generating an existing agent returns
 * it unchanged, so an agent Google already made is adopted. Google offers no
 * way to delete a service agent: destroy only releases Alchemy state.
 *
 * ### Granting a role to a service agent
 * **Example:** Let Identity-Aware Proxy invoke a Cloud Run service
 * ```typescript
 * const iapAgent = yield* GCP.ServiceUsage.ServiceIdentity("IapAgent", {
 *   service: "iap.googleapis.com",
 * });
 * yield* GCP.IAM.Member("IapInvoker", {
 *   kind: "run.service",
 *   name: service.name,
 *   role: "roles/run.invoker",
 *   member: iapAgent.member,
 * });
 * ```
 *
 * @resource
 * @category Service Usage
 */
export const ServiceIdentity = Resource<ServiceIdentity>("GCP.ServiceUsage.ServiceIdentity");

/** The finished operation reported no service agent email. */
export class ServiceIdentityEmailMissing extends Data.TaggedError(
  "GCP.ServiceUsage.ServiceIdentityEmailMissing",
)<{
  project: string;
  service: string;
}> {}

const normalizeService = (service: string) =>
  service.replace(/^services\//, "").replace(/^\/+|\/+$/g, "");

const emailOf = (operation: serviceusage.Operation): string | undefined => {
  const email = operation.response?.email;
  return typeof email === "string" && email.length > 0 ? email : undefined;
};

const generate = (project: string, service: string) =>
  Effect.gen(function* () {
    const operation = yield* serviceusage.generateServiceIdentityServices({
      parent: `projects/${project}/services/${service}`,
    });
    const finished =
      operation.done === true || operation.name === undefined
        ? operation
        : yield* waitForOperation(operation, (name) => serviceusage.getOperations({ name }), {
            budget: "2 minutes",
            interval: "2 seconds",
          }).pipe(Effect.andThen(serviceusage.getOperations({ name: operation.name })));
    const email = emailOf(finished);
    if (email === undefined) {
      return yield* new ServiceIdentityEmailMissing({ project, service });
    }
    return email;
  });

const toAttrs = (
  project: string,
  service: string,
  email: string,
): ServiceIdentity["Attributes"] => ({
  project,
  service,
  email,
  member: `serviceAccount:${email}`,
});

export const ServiceIdentityProvider = () =>
  Provider.succeed(ServiceIdentity, {
    stables: ["project", "service", "email", "member"],

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return undefined;
      const previousProject = olds?.project ?? output?.project;
      const previousService = olds?.service ?? output?.service;
      if (
        (previousProject !== undefined &&
          news.project !== undefined &&
          news.project !== previousProject) ||
        (previousService !== undefined &&
          normalizeService(news.service) !== normalizeService(previousService))
      ) {
        return { action: "replace" as const, deleteFirst: false };
      }
      return undefined;
    }),

    // Service Usage has no read for a service agent; generating one is the
    // only way to learn its email, and it writes. The last known identity is
    // kept, and reconcile (idempotent) re-derives it.
    read: Effect.fn(function* ({ output }) {
      return output;
    }),

    reconcile: Effect.fn(function* ({ news, output }) {
      const env = yield* GcpEnvironment.current;
      const project = news.project ?? output?.project ?? env.project;
      const service = normalizeService(news.service);
      // Ensure: generating is idempotent and returns the existing agent.
      const email = yield* generate(project, service);
      return toAttrs(project, service, email);
    }),

    // A service agent cannot be deleted; it belongs to the service.
    delete: Effect.fn(function* () {}),
  });
