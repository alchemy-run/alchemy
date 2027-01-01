import * as Contributions from "alchemy/Contributions";
import * as Flag from "effect/cli/Flag";

export default Contributions.make({
  name: "gcp",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.GcpAuth,
  ),
  stateStores: {
    gcp: {
      description: "Cloud Storage state store in the profile's GCP project",
      flags: {
        name: Flag.String("name").pipe(
          Flag.withDescription("A store other than the project's default, by name"),
        ),
        prefix: Flag.String("prefix").pipe(
          Flag.withDescription(
            "The key prefix the store keeps its state under, as GCP.state({ prefix }) sets it",
          ),
        ),
      },
      load: Contributions.lazy(
        () => import("./StateStore/Lifecycle.ts"),
        (module) => module.stateStore,
      ),
    },
  },
});
