import * as Contributions from "alchemy/Contributions";
import * as Flag from "effect/cli/Flag";

export default Contributions.make({
  name: "yandex-cloud",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.YandexCloudAuth,
  ),
  stateStores: {
    "yandex-cloud": {
      description: "Object Storage state store in the profile's Yandex Cloud folder",
      flags: {
        name: Flag.String("name").pipe(
          Flag.withDescription("A store other than the folder's default, by name"),
        ),
      },
      load: Contributions.lazy(
        () => import("./StateStore/Lifecycle.ts"),
        (module) => module.stateStore,
      ),
    },
  },
});
