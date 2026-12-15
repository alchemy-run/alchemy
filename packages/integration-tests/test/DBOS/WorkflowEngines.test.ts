import { describe } from "@alchemy.run/test";
import { conformance } from "../Workflows/conformance/conformance.ts";
import { makeHost } from "./fixtures/host.ts";

describe("Workflows on DBOS Durable Objects", () => {
  const { test, url } = makeHost("DBOSWorkflows", import.meta.url, "workflows.ts");
  conformance({
    test,
    url,
    napsWithinMillis: 20_000,
    recoveryWithinMillis: 30_000,
    tags: ["provider:dbos", "provider:docker", "local"],
    timeout: 90_000,
    unsupported: {},
  });
});
