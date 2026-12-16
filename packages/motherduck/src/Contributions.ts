import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "motherduck",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.MotherDuckAuth,
  ),
});
