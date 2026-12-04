import { build, exec, typescript } from "../../../scripts/package-build.ts";

build(import.meta.dirname, {
  exports: { worker: true },
  thirdPartyLicenses: true,
  // The page goes to lib/ui, which `dashboardWorkerProps` serves.
  steps: [typescript("-b"), exec("vite", "build")],
});
