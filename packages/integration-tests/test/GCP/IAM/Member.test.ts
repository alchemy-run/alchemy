import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as iap from "@distilled.cloud/gcp/iap_v1";
import * as storage from "@distilled.cloud/gcp/storage_v1";
import * as Output from "alchemy/Output";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: GCP.providers() });

const viewer = "roles/storage.objectViewer";
const creator = "roles/storage.objectCreator";

/** A bucket, an account, and the account's grants on the bucket. */
const program = (options: { prefix?: string; unconditional?: boolean }) =>
  Effect.gen(function* () {
    const bucket = yield* GCP.Storage.Bucket("Data", {
      forceDestroy: true,
      // IAM Conditions need uniform bucket-level access.
      uniformBucketLevelAccess: true,
    });
    const reader = yield* GCP.IAM.ServiceAccount("Reader", { displayName: "Reader" });
    const member = Output.interpolate`serviceAccount:${reader.email}`;
    if (options.prefix !== undefined) {
      yield* GCP.IAM.Member("Prefix", {
        kind: "storage.bucket",
        name: bucket.bucketName,
        role: viewer,
        member,
        condition: {
          title: "one prefix",
          description: "objects under one prefix",
          expression: Output.interpolate`resource.name.startsWith("projects/_/buckets/${bucket.bucketName}/objects/${options.prefix}/")`,
        },
      });
    }
    if (options.unconditional) {
      // The same member under a second role, with no condition.
      yield* GCP.IAM.Member("Writer", {
        kind: "storage.bucket",
        name: bucket.bucketName,
        role: creator,
        member,
      });
    }
    return { bucket: bucket.bucketName, member };
  });

/** The bucket's bindings that name the member, read at the version that carries conditions. */
const bindingsOf = (deployed: { bucket: string; member: string }) =>
  storage
    .getIamPolicyBuckets({ bucket: deployed.bucket, optionsRequestedPolicyVersion: 3 })
    .pipe(
      Effect.map((policy) =>
        (policy.bindings ?? []).filter((binding) =>
          (binding.members ?? []).includes(deployed.member),
        ),
      ),
    );

test.provider(
  "grants a role under a condition, replaces it when the condition changes, and revokes it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // An unconditional grant beside a conditional one: each is its own binding.
      const created = yield* stack.deploy(program({ prefix: "public", unconditional: true }));
      const first = yield* bindingsOf(created).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (bindings) => bindings.length === 2,
          times: 10,
        }),
      );
      const conditional = first.find((binding) => binding.role === viewer);
      expect(conditional?.condition?.title).toBe("one prefix");
      expect(conditional?.condition?.description).toBe("objects under one prefix");
      expect(conditional?.condition?.expression).toBe(
        `resource.name.startsWith("projects/_/buckets/${created.bucket}/objects/public/")`,
      );
      expect(first.find((binding) => binding.role === creator)?.condition).toBeUndefined();

      // Nothing to do on an unchanged redeploy: the conditional grant reads as present.
      const plan = yield* stack.plan(program({ prefix: "public", unconditional: true }));
      expect(plan.resources.Prefix?.action).toBe("noop");
      expect(plan.resources.Writer?.action).toBe("noop");

      // A new expression is a new grant: the old binding goes, the other role stays.
      const moved = yield* stack.deploy(program({ prefix: "private", unconditional: true }));
      const second = yield* bindingsOf(moved);
      expect(second.filter((binding) => binding.role === viewer)).toHaveLength(1);
      expect(second.find((binding) => binding.role === viewer)?.condition?.expression).toBe(
        `resource.name.startsWith("projects/_/buckets/${moved.bucket}/objects/private/")`,
      );
      expect(second.find((binding) => binding.role === creator)?.condition).toBeUndefined();

      // Dropping the conditional grant leaves the unconditional one alone.
      const dropped = yield* stack.deploy(program({ unconditional: true }));
      const third = yield* bindingsOf(dropped);
      expect(third.map((binding) => binding.role)).toEqual([creator]);

      yield* stack.destroy();
      const gone = yield* storage.getBuckets({ bucket: created.bucket }).pipe(
        Effect.as("found" as const),
        Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
      );
      expect(gone).toBe("gone");
    }),
  { tags: ["provider:gcp", "provider:gcp:iam", "live"], timeout: 240_000 },
);

/** A bucket, an account, its grant, and optionally a second declaration of the same grant. */
const duplicateProgram = (options: { duplicate: boolean }) =>
  Effect.gen(function* () {
    const bucket = yield* GCP.Storage.Bucket("Shared", {});
    const account = yield* GCP.IAM.ServiceAccount("Reader", {});
    const grant = {
      kind: "storage.bucket" as const,
      name: bucket.bucketName,
      role: viewer,
      member: Output.interpolate`serviceAccount:${account.email}`,
    };
    yield* GCP.IAM.Member("Original", grant);
    if (options.duplicate) {
      yield* GCP.IAM.Member("Duplicate", grant);
    }
    return {
      bucket: bucket.bucketName,
      member: Output.interpolate`serviceAccount:${account.email}`,
    };
  });

test.provider(
  "refuses to take over a grant it did not make, so removing it never revokes someone else's",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(duplicateProgram({ duplicate: false }));
      const granted = bindingsOf(deployed).pipe(
        Effect.map((bindings) => bindings.some((binding) => binding.role === viewer)),
      );
      expect(yield* granted).toBe(true);

      // A second declaration of a grant that already exists finds it held
      // by someone else. Adopting it would let its removal revoke the grant
      // the first declaration still needs.
      const duplicated = yield* stack.deploy(duplicateProgram({ duplicate: true })).pipe(
        Effect.as(undefined),
        Effect.catchCause((cause) =>
          Effect.succeed(
            cause.reasons
              .map((reason) =>
                Cause.isFailReason(reason)
                  ? reason.error
                  : Cause.isDieReason(reason)
                    ? reason.defect
                    : undefined,
              )
              .find(
                (error): error is { _tag: "OwnedBySomeoneElse" } =>
                  typeof error === "object" &&
                  error !== null &&
                  "_tag" in error &&
                  error._tag === "OwnedBySomeoneElse",
              ),
          ),
        ),
      );
      yield* stack.deploy(duplicateProgram({ duplicate: false }));
      expect(yield* granted).toBe(true);
      expect(duplicated?._tag).toBe("OwnedBySomeoneElse");

      yield* stack.destroy();
    }),
  { tags: ["provider:gcp", "provider:gcp:iam", "live"], timeout: 240_000 },
);

// Twelve grants on one bucket's policy. A deploy starts them together, so
// every one reads the same etag and all but one write on a stale one.
const ROLES = [
  "roles/storage.admin",
  "roles/storage.bucketViewer",
  "roles/storage.folderAdmin",
  "roles/storage.legacyBucketOwner",
  "roles/storage.legacyBucketReader",
  "roles/storage.legacyBucketWriter",
  "roles/storage.legacyObjectOwner",
  "roles/storage.legacyObjectReader",
  "roles/storage.objectAdmin",
  "roles/storage.objectCreator",
  "roles/storage.objectUser",
  "roles/storage.objectViewer",
] as const;

test.provider(
  "many grants on one policy in a single deploy all land",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* GCP.Storage.Bucket("Shared", {});
          const account = yield* GCP.IAM.ServiceAccount("Reader", {});
          yield* Effect.forEach(
            ROLES,
            (role, index) =>
              GCP.IAM.Member(`Grant${index}`, {
                kind: "storage.bucket",
                name: bucket.bucketName,
                role,
                member: Output.interpolate`serviceAccount:${account.email}`,
              }),
            { concurrency: "unbounded" },
          );
          return { bucket: bucket.bucketName, email: account.email };
        }),
      );

      const policy = yield* storage.getIamPolicyBuckets({ bucket: deployed.bucket });
      const member = `serviceAccount:${deployed.email}`;
      const granted = (policy.bindings ?? [])
        .filter((binding) => (binding.members ?? []).includes(member))
        .map((binding) => binding.role)
        .toSorted();
      expect(granted).toEqual([...ROLES]);

      yield* stack.destroy();
    }),
  { tags: ["provider:gcp", "provider:gcp:iam", "live"], timeout: 300_000 },
);

/** A backend service, an account, and (optionally) the account's IAP access to it and to the project's apps. */
const iapProgram = (options: { grant: boolean }) =>
  Effect.gen(function* () {
    const backend = yield* GCP.Compute.BackendService("AdminBackend", {
      protocol: "HTTPS",
      loadBalancingScheme: "EXTERNAL_MANAGED",
    });
    const accessor = yield* GCP.IAM.ServiceAccount("IapAccessor", {
      displayName: "IAP Accessor",
    });
    const member = Output.interpolate`serviceAccount:${accessor.email}`;
    if (options.grant) {
      yield* GCP.IAM.Member("AdminIapAccessor", {
        kind: "iap.webBackendService",
        // A BackendService self-link is translated to its IAP resource path.
        name: Output.interpolate`${backend.selfLink}`,
        role: "roles/iap.httpsResourceAccessor",
        member,
      });
      yield* GCP.IAM.Member("ProjectIapAccessor", {
        kind: "iap.web",
        // A project id is expanded to `projects/{project}/iap_web`.
        name: backend.project,
        role: "roles/iap.httpsResourceAccessor",
        member,
      });
    }
    return { project: backend.project, backendName: backend.name, member };
  });

/** Members holding `roles/iap.httpsResourceAccessor` on an IAP resource. */
const iapAccessorsOf = (resource: string) =>
  iap
    .getIamPolicyV1({
      resource,
      options: { requestedPolicyVersion: 3 },
    })
    .pipe(
      Effect.map((policy) =>
        (policy.bindings ?? [])
          .filter((binding) => binding.role === "roles/iap.httpsResourceAccessor")
          .flatMap((binding) => binding.members ?? []),
      ),
    );

test.provider(
  "grants and revokes IAP access on a backend service and on a project's apps",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(iapProgram({ grant: true }));
      const service = `projects/${created.project}/iap_web/compute/services/${created.backendName}`;
      const web = `projects/${created.project}/iap_web`;
      expect(yield* iapAccessorsOf(service)).toContain(created.member);
      expect(yield* iapAccessorsOf(web)).toContain(created.member);

      // The grant reads back as present on an unchanged redeploy.
      const plan = yield* stack.plan(iapProgram({ grant: true }));
      expect(plan.resources.AdminIapAccessor?.action).toBe("noop");
      expect(plan.resources.ProjectIapAccessor?.action).toBe("noop");

      // Dropping the grants revokes them while the backend service stays.
      yield* stack.deploy(iapProgram({ grant: false }));
      expect(yield* iapAccessorsOf(service)).not.toContain(created.member);
      expect(yield* iapAccessorsOf(web)).not.toContain(created.member);

      yield* stack.destroy();
    }),
  { tags: ["provider:gcp", "provider:gcp:iam", "live"], timeout: 240_000 },
);
