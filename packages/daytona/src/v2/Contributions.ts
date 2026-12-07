import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "daytona-v2",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.DaytonaV2Auth,
  ),
});
