import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "auth0",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.Auth0Auth,
  ),
});
