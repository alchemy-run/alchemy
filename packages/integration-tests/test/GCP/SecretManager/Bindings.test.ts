import * as GCP from "@alchemy.run/gcp";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as secretmanager from "@distilled.cloud/gcp/secretmanager_v1";
import * as Effect from "effect/Effect";
import { expectAuditEntry } from "../auditLogs.ts";
import { expectProbe } from "../bindingHost.ts";
import SecretManagerBindingsHost, {
  AuditMarkers,
  GenRegionalSecret,
  GenSecret,
  MOUNT_PATH,
  MOUNTED_VALUE,
  MountedSecret,
  OpsSecret,
  ReadOnlySecret,
  ReadWriteOnlySecret,
  RegionalSecret,
  SEEDED,
  WriteOnlySecret,
} from "./fixtures/bindings-host.ts";

const testOptions = { providers: GCP.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "SecretManagerBindings");

let baseUrl: string;
let auditMarkers: string;
let hostAccount: string;
let secrets: {
  ops: string;
  regional: string;
  readOnly: string;
  writeOnly: string;
  readWrite: string;
  gen: string;
  genRegional: string;
  mounted: string;
};

const hostRoles = (policy: secretmanager.Policy) =>
  (policy.bindings ?? [])
    .filter((binding) => (binding.members ?? []).includes(`serviceAccount:${hostAccount}`))
    .map((binding) => binding.role)
    .sort();

/** Roles the host's service account holds on a global secret. */
const secretRoles = (name: string) =>
  secretmanager.getIamPolicyProjectsSecrets({ resource: name }).pipe(Effect.map(hostRoles));

/** Roles the host's service account holds on a regional secret. */
const regionalSecretRoles = (name: string) =>
  secretmanager
    .getIamPolicyProjectsLocationsSecrets({ resource: name })
    .pipe(Effect.map(hostRoles));

/** Every version of a secret with its state, read out of band. */
const versionStates = (parent: string) =>
  Effect.gen(function* () {
    const states: Record<string, string | undefined> = {};
    let pageToken: string | undefined;
    do {
      const page = yield* secretmanager.listProjectsSecretsVersions({
        parent,
        pageToken,
      });
      for (const version of page.versions ?? []) {
        if (version.name) states[version.name] = version.state;
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    return states;
  });

describe(
  "SecretManager Bindings",
  {
    tags: ["provider:gcp", "provider:gcp:secretmanager", "provider:gcp:run", "live"],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        const out = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const host = yield* SecretManagerBindingsHost;
            return {
              uri: host.uri,
              serviceAccount: host.serviceAccount,
              auditMarkers: (yield* AuditMarkers).bucketName,
              ops: (yield* OpsSecret).name,
              regional: (yield* RegionalSecret).name,
              readOnly: (yield* ReadOnlySecret).name,
              writeOnly: (yield* WriteOnlySecret).name,
              readWrite: (yield* ReadWriteOnlySecret).name,
              gen: (yield* GenSecret).name,
              genRegional: (yield* GenRegionalSecret).name,
              mounted: (yield* MountedSecret).name,
            };
          }),
        );
        baseUrl = out.uri!;
        auditMarkers = out.auditMarkers;
        hostAccount = out.serviceAccount!;
        secrets = {
          ops: out.ops,
          regional: out.regional,
          readOnly: out.readOnly,
          writeOnly: out.writeOnly,
          readWrite: out.readWrite,
          gen: out.gen,
          genRegional: out.genRegional,
          mounted: out.mounted,
        };
      }),
      { timeout: 900_000 },
    );

    afterAll(sharedStack.destroy(), { timeout: 600_000 });

    describe("MountSecret", () => {
      test.provider(
        "mounts the latest version as a file, granted secretAccessor on the secret only",
        (_stack) =>
          Effect.gen(function* () {
            const out = yield* expectProbe<{ file: string; text: string }>(baseUrl, "mountSecret");
            expect(out).toEqual({ file: `${MOUNT_PATH}/token`, text: MOUNTED_VALUE });
            expect(yield* secretRoles(secrets.mounted)).toEqual([
              "roles/secretmanager.secretAccessor",
            ]);
          }),
        {
          tags: ["provider:gcp", "provider:gcp:secretmanager", "live"],
          timeout: 600_000,
        },
      );
    });

    describe("AddSecretVersion / AccessSecretVersion", () => {
      test.provider(
        "round-trip a global secret as the host's service account, granted on the secret only",
        (_stack) =>
          Effect.gen(function* () {
            const out = yield* expectProbe<{
              version: string;
              accessedName: string;
              data: string;
              payload: string;
            }>(baseUrl, "ops");
            expect(out.version.startsWith(`${secrets.ops}/versions/`)).toBe(true);
            expect(out.accessedName).toEqual(out.version);
            expect(out.data).toEqual(out.payload);

            const states = yield* versionStates(secrets.ops);
            expect(states[out.version]).toEqual("ENABLED");

            expect(yield* secretRoles(secrets.ops)).toEqual([
              "roles/secretmanager.secretAccessor",
              "roles/secretmanager.secretVersionAdder",
            ]);
          }),
        {
          tags: ["provider:gcp", "provider:gcp:secretmanager", "live"],
          timeout: 600_000,
        },
      );

      test.provider(
        "round-trip a regional secret as the host's service account, granted on the secret only",
        (_stack) =>
          Effect.gen(function* () {
            const out = yield* expectProbe<{
              version: string;
              accessedName: string;
              data: string;
              payload: string;
            }>(baseUrl, "opsRegional");
            expect(out.version.startsWith(`${secrets.regional}/versions/`)).toBe(true);
            expect(out.version).toContain("/locations/us-central1/secrets/");
            expect(out.accessedName).toEqual(out.version);
            expect(out.data).toEqual(out.payload);

            expect(yield* regionalSecretRoles(secrets.regional)).toEqual([
              "roles/secretmanager.secretAccessor",
              "roles/secretmanager.secretVersionAdder",
            ]);
          }),
        {
          tags: ["provider:gcp", "provider:gcp:secretmanager", "live"],
          timeout: 600_000,
        },
      );
    });

    describe("ReadSecret", () => {
      test.provider(
        "reads a seeded version as the host's service account, granted secretAccessor on the secret only",
        (_stack) =>
          Effect.gen(function* () {
            yield* secretmanager.addVersionProjectsSecrets({
              payload: { data: btoa(SEEDED) },
              parent: secrets.readOnly,
            });
            const out = yield* expectProbe<{
              latest: string;
              bytes: string;
              missing: boolean;
            }>(baseUrl, "read");
            expect(out).toEqual({
              latest: SEEDED,
              bytes: SEEDED,
              missing: true,
            });

            expect(yield* secretRoles(secrets.readOnly)).toEqual([
              "roles/secretmanager.secretAccessor",
            ]);
          }),
        {
          tags: ["provider:gcp", "provider:gcp:secretmanager", "live"],
          timeout: 600_000,
        },
      );
    });

    describe("WriteSecret", () => {
      test.provider(
        "adds, disables and destroys versions as the host's service account, granted secretVersionManager on the secret only",
        (_stack) =>
          Effect.gen(function* () {
            const out = yield* expectProbe<{ v1: string; v2: string }>(baseUrl, "write");
            expect(out.v1.startsWith(`${secrets.writeOnly}/versions/`)).toBe(true);
            expect(out.v2.startsWith(`${secrets.writeOnly}/versions/`)).toBe(true);

            const states = yield* versionStates(secrets.writeOnly);
            expect(states[out.v1]).toEqual("DESTROYED");
            expect(states[out.v2]).toEqual("DISABLED");

            expect(yield* secretRoles(secrets.writeOnly)).toEqual([
              "roles/secretmanager.secretVersionManager",
            ]);
          }),
        {
          tags: ["provider:gcp", "provider:gcp:secretmanager", "live"],
          timeout: 600_000,
        },
      );
    });

    describe("ReadWriteSecret", () => {
      test.provider(
        "rotates and reads back as the host's service account, granted accessor + versionManager on the secret only",
        (_stack) =>
          Effect.gen(function* () {
            const out = yield* expectProbe<{
              v1: string;
              v2: string;
              latest: string;
              first: string;
              disabledReadsUndefined: boolean;
              destroyedReadsUndefined: boolean;
            }>(baseUrl, "readWrite");
            expect(out).toEqual({
              v1: expect.stringContaining(`${secrets.readWrite}/versions/`),
              v2: expect.stringContaining(`${secrets.readWrite}/versions/`),
              latest: "two",
              first: "one",
              disabledReadsUndefined: true,
              destroyedReadsUndefined: true,
            });

            const states = yield* versionStates(secrets.readWrite);
            expect(states[out.v1]).toEqual("DESTROYED");
            expect(states[out.v2]).toEqual("DISABLED");

            expect(yield* secretRoles(secrets.readWrite)).toEqual([
              "roles/secretmanager.secretAccessor",
              "roles/secretmanager.secretVersionManager",
            ]);
          }),
        {
          tags: ["provider:gcp", "provider:gcp:secretmanager", "live"],
          timeout: 600_000,
        },
      );
    });
    const live = {
      tags: ["provider:gcp", "provider:gcp:secretmanager", "live"],
      timeout: 600_000,
    };

    describe("GetSecret / ListSecretVersions / GetSecretVersion / EnableSecretVersion", () => {
      test.provider(
        "reads secrets and versions and re-enables a version, granted on each secret only",
        (_stack) =>
          Effect.gen(function* () {
            // Seed one version per secret and disable the global one, out of band.
            const version = yield* secretmanager.addVersionProjectsSecrets({
              parent: secrets.gen,
              payload: { data: btoa("generated") },
            });
            yield* secretmanager.addVersionProjectsLocationsSecrets({
              parent: secrets.genRegional,
              payload: { data: btoa("generated") },
            });
            yield* secretmanager.disableProjectsSecretsVersions({ name: version.name! });

            const got = yield* expectProbe<{
              global: { name?: string };
              regional: { name?: string };
            }>(baseUrl, "getSecret");
            expect(got.global.name).toEqual(secrets.gen);
            expect(got.regional.name).toEqual(secrets.genRegional);

            const listed = yield* expectProbe<{
              global: { versions?: { name?: string }[] };
              regional: { versions?: { name?: string }[] };
            }>(baseUrl, "listSecretVersions");
            expect(listed.global.versions?.map((v) => v.name)).toEqual([version.name]);
            expect(listed.regional.versions).toHaveLength(1);

            const one = yield* expectProbe<{ name?: string; state?: string }>(
              baseUrl,
              "getSecretVersion",
            );
            expect(one).toMatchObject({ name: version.name, state: "DISABLED" });

            const enabled = yield* expectProbe<{ state?: string }>(baseUrl, "enableSecretVersion");
            expect(enabled.state).toEqual("ENABLED");
            expect((yield* versionStates(secrets.gen))[version.name!]).toEqual("ENABLED");

            expect(yield* secretRoles(secrets.gen)).toEqual([
              "roles/secretmanager.editor",
              "roles/secretmanager.secretVersionAdder",
              "roles/secretmanager.secretVersionManager",
              "roles/secretmanager.viewer",
            ]);
            expect(yield* regionalSecretRoles(secrets.genRegional)).toEqual([
              "roles/secretmanager.viewer",
            ]);
          }),
        live,
      );
    });

    describe("RotateSecret / EnableSecretManagedRotation", () => {
      test.provider(
        "reach the API as the host and are refused on a secret without managed rotation",
        (_stack) =>
          Effect.gen(function* () {
            const out = yield* expectProbe<{ rotate: string; enable: string }>(
              baseUrl,
              "managedRotation",
            );
            expect(out).toEqual({ rotate: "BadRequest", enable: "BadRequest" });
          }),
        live,
      );
    });

    describe("consumeSecretAuditLogs / consumeLocationsSecretAuditLogs", () => {
      test.provider(
        "deliver each resource's audit log entries to the host",
        (_stack) =>
          Effect.gen(function* () {
            // Admin Activity calls that change nothing (or only a description).
            const cases = [
              {
                key: "secret",
                name: secrets.gen,
                method: "SetIamPolicy",
                trigger: secretmanager.getIamPolicyProjectsSecrets({ resource: secrets.gen }).pipe(
                  Effect.flatMap((policy) =>
                    secretmanager.setIamPolicyProjectsSecrets({
                      resource: secrets.gen,
                      policy,
                    }),
                  ),
                ),
              },
              {
                key: "locationsSecret",
                name: secrets.genRegional,
                method: "SetIamPolicy",
                trigger: secretmanager
                  .getIamPolicyProjectsLocationsSecrets({ resource: secrets.genRegional })
                  .pipe(
                    Effect.flatMap((policy) =>
                      secretmanager.setIamPolicyProjectsLocationsSecrets({
                        resource: secrets.genRegional,
                        policy,
                      }),
                    ),
                  ),
              },
            ];
            for (const { key, name, method, trigger } of cases) {
              const entry = yield* expectAuditEntry({ bucket: auditMarkers, key, method, trigger });
              expect(entry.serviceName).toEqual("secretmanager.googleapis.com");
              // Audit logs may name the project by number.
              const path = (value: string) => value.replace(/^projects\/[^/]+/, "");
              expect(path(entry.resourceName)).toContain(path(name));
            }
          }),
        { tags: ["provider:gcp", "live"], timeout: 900_000 },
      );
    });

    describe("ListSecrets", () => {
      test.provider(
        "lists the project's secrets and a location's, granted viewer on the project",
        (_stack) =>
          Effect.gen(function* () {
            const out = yield* expectProbe<{ global: string[]; regional: string[] }>(
              baseUrl,
              "listSecrets",
            );
            // Listed names may carry the project number.
            const ids = (names: string[]) => names.map((name) => name.split("/").at(-1));
            expect(ids(out.global)).toContain(secrets.gen.split("/").at(-1));
            expect(ids(out.regional)).toContain(secrets.genRegional.split("/").at(-1));
          }),
        { tags: ["provider:gcp", "provider:gcp:secretmanager", "live"], timeout: 600_000 },
      );
    });
  },
);
