import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/** Test-only password; the test writes it into {@link Password}. */
export const USER_PASSWORD = "Alchemy-bindings-test-1";

export const Db = Effect.gen(function* () {
  // Shared-core, zonal, no backups: the cheapest Cloud SQL there is.
  const instance = yield* GCP.SQL.Instance("BindingsDb", {
    databaseVersion: "POSTGRES_17",
    edition: "ENTERPRISE",
    tier: "db-f1-micro",
    availabilityType: "ZONAL",
    backup: { enabled: false },
    deletionProtectionEnabled: false,
    dataApiAccess: true,
  });
  const database = yield* GCP.SQL.Database("App", {
    instance: instance.instanceName,
  });
  const user = yield* GCP.SQL.User("AppUser", {
    instance: instance.instanceName,
    password: Redacted.make(USER_PASSWORD),
  });
  // The Data API only accepts regional secrets in the instance's region.
  const password = yield* GCP.SecretManager.LocationsSecret("AppPassword", {
    location: instance.region,
  });
  return { instance, database, user, password };
});
