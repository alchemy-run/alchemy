import { describe } from "@alchemy.run/test";
import { conformance, rebuild } from "../Domain/conformance/conformance.ts";
import { makeHost } from "./fixtures/host.ts";

describe(
  "Domain on DBOS",
  { tags: ["provider:dbos", "provider:dbos:domain", "provider:docker", "local"] },
  () => {
    const { test, url, deploy } = makeHost("DBOSDomain", import.meta.url, "domain.ts");
    conformance({ test, url, kind: "local" });
    rebuild({ test, url, kind: "local", deploy });
  },
);
