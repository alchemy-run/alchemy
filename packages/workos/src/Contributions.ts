import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "workos",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.WorkOSAuth,
  ),
});
