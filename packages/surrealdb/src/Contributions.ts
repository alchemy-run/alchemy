import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "surrealdb",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.SurrealdbAuth,
  ),
});
