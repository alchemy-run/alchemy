import { describe } from "@alchemy.run/test";
import { conformance } from "../Workflows/conformance/conformance.ts";
import { makeHost } from "./fixtures/host.ts";

describe.each(["native", "durable-object"] as const)(
  "Workflows on the DBOS %s engine",
  (engine) => {
    const { test, url } = makeHost(`DBOSWorkflows-${engine}`, import.meta.url, "workflows.ts", {
      WORKFLOW_ENGINE: engine,
    });
    conformance({
      test,
      url,
      napsWithinMillis: 20_000,
      recoveryWithinMillis: 30_000,
      tags: ["provider:dbos", "provider:docker", "local"],
      timeout: 90_000,
      unsupported: {},
    });
  },
);
