import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "bunny",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.BunnyAuth,
  ),
});
