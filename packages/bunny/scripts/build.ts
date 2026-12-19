import { build, typescript } from "../../../scripts/package-build.ts";

build(import.meta.dirname, {
  // Bootstraps are source inputs to the deployment bundler.
  exports: {
    generate: true,
    worker: true,
    sourceOnly: ["./Containers/Bootstrap", "./Scripting/Bootstrap"],
  },
  steps: [typescript("-b")],
});
