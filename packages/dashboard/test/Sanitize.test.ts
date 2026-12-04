import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { FIXTURE_SECRETS, FIXTURE_STACKS, type FixtureStage } from "../dev/Fixtures.ts";
import { MOCK_TOKEN, mockStateStore, serveDashboard, storeClient } from "../dev/MockStateStore.ts";
import { parseWithoutSecretValues, stageOutput } from "../src/internal/Sanitize.ts";
import { StageAnswer, type StagePayload } from "../src/internal/Schema.ts";
import { safeUrl } from "../src/internal/Stack/Json.ts";

const decodeStage = Schema.decodeUnknownSync(StageAnswer);

/** The text of `GET /api/stage` over `stacks`, as the browser receives it. */
async function stageText(
  stack: string,
  stage: string,
  stacks: Readonly<Record<string, Readonly<Record<string, FixtureStage>>>> = FIXTURE_STACKS,
) {
  const response = await serveDashboard(
    new Request(
      `https://dashboard.example/api/stage?stack=${encodeURIComponent(stack)}&stage=${encodeURIComponent(stage)}`,
    ),
    storeClient(mockStateStore(stacks)),
  );
  expect(response.status).toBe(200);
  return response.text();
}

/** The payload of a stage that fits in one request. */
async function payloadOf(stack: string, stage: string): Promise<StagePayload> {
  const answer = decodeStage(JSON.parse(await stageText(stack, stage)));
  if (!answer.complete) {
    throw new Error(`${stack} ${stage} needs more than one request`);
  }
  return answer;
}

describe("parseWithoutSecretValues", () => {
  it("replaces each marked secret value, also nested ones", () => {
    expect(
      parseWithoutSecretValues(
        JSON.stringify({
          a: { __redacted__: "one" },
          b: [{ "@alchemy/Secret": { inner: "two" } }],
          c: { d: { __redacted__: { __redacted__: "three" } } },
          sealed: { __sealed__: "four" },
          plain: "kept",
        }),
      ),
    ).toEqual({
      a: "__redacted__",
      b: ["__redacted__"],
      c: { d: "__redacted__" },
      sealed: "__redacted__",
      plain: "kept",
    });
  });
});

describe("safeUrl", () => {
  it("keeps an http or https URL without a query, fragment or credentials", () => {
    expect(safeUrl("https://api.acme.dev")).toBe("https://api.acme.dev");
    expect(safeUrl("https://api.acme.dev/v1/")).toBe("https://api.acme.dev/v1/");
    for (const value of [
      "https://hooks.acme.dev/in?token=abc",
      "https://app.example.com/a?token=secret",
      "https://app.example.com/a#token=secret",
      "https://app.example.com/a?",
      "https://app.example.com/a#",
      "https://user:pass@acme.dev/",
      "https://user@acme.dev/",
      "javascript:alert(1)",
      "ftp://acme.dev/file",
      "not a url",
      42,
      null,
    ]) {
      expect(safeUrl(value)).toBeNull();
    }
  });
});

describe("GET /api/stage", () => {
  it("holds no secret value, token, attr, props or raw output", async () => {
    for (const [stack, stage] of [
      ["acme/platform/api", "prod"],
      ["acme/platform/api", "pr-12"],
      ["acme/web", "prod"],
      ["acme/fleet", "prod"],
      ["acme/accounts", "prod"],
      ["acme/accounts", "pr-7"],
      ["acme/library", "prod"],
      ["acme/mail", "prod"],
    ] as const) {
      const text = await stageText(stack, stage);
      for (const secret of [...FIXTURE_SECRETS, MOCK_TOKEN, "__redacted__", "@alchemy/Secret"]) {
        expect(text).not.toContain(secret);
      }
      expect(text).not.toMatch(
        /"(attr|props|output|env|bindings":\[\{"sid)"|"type":"(plain|secret)_text"/,
      );
    }
  });

  it("gives only the origins of output URLs: no key, path, query or fragment", async () => {
    const output = {
      slackWebhookSecret: "https://hooks.slack.com/services/T00/B00/SECRET_PATH_TOKEN",
      nested: {
        list: ["https://app.example.com/a?token=secret", "https://app.example.com/a#token=secret"],
      },
      site: "https://app.example.com/dashboard/",
      again: "https://app.example.com",
    };
    const stacks = { web: { prod: { rows: [], output } } };
    const text = await stageText("web", "prod", stacks);
    for (const leak of [
      "SECRET_PATH_TOKEN",
      "/services/",
      "slackWebhookSecret",
      "token=secret",
      "/dashboard",
      "nested",
    ]) {
      expect(text).not.toContain(leak);
    }
    expect(decodeStage(JSON.parse(text))).toMatchObject({
      complete: true,
      outputUrls: ["https://app.example.com", "https://hooks.slack.com"],
    });
  });

  it("leaves out an output of only query and fragment URLs", async () => {
    const output = {
      a: "https://app.example.com/a?token=secret",
      b: "https://app.example.com/a#token=secret",
    };
    const text = await stageText("web", "prod", { web: { prod: { rows: [], output } } });
    expect(text).not.toContain("secret");
    expect(decodeStage(JSON.parse(text))).toMatchObject({ outputUrls: [] });
  });

  it("gives the diagram's boxes and lines by id", async () => {
    const payload = await payloadOf("acme/platform/api", "prod");
    expect(payload.resources).toHaveLength(7);
    expect(payload.diagram.boxes.map((box) => box.id).sort()).toEqual([
      "Api",
      "Cache",
      "Db",
      "Jobs/Queue 50%",
      "Jobs/Worker",
      "Uploads",
    ]);
    const api = payload.diagram.boxes.find((box) => box.id === "Api");
    expect(api?.link).toBe("https://api.acme.dev");
    expect(api?.bindings.find((binding) => binding.name === "UPLOADS")?.box).toBe("Uploads");
    // Value bindings, such as the plain text API_KEY, are variables of the box, by name only.
    expect(api?.bindings.map((binding) => binding.name)).not.toContain("API_KEY");
    expect(api?.variables).toEqual([
      { name: "API_KEY", secret: false },
      { name: "STRIPE_KEY", secret: true },
    ]);
    expect(payload.diagram.lines).toContainEqual({
      from: "Api",
      to: "Uploads",
      labels: ["UPLOADS"],
    });
    // The two Workers share the row `Session`: it belongs to both, and that makes no line.
    expect(payload.resources.find((resource) => resource.fqn === "Session")?.boxes).toEqual([
      "Api",
      "Jobs/Worker",
    ]);
    expect(payload.diagram.lines.filter((line) => line.to === "Jobs/Worker")).toEqual([]);
  });

  it("gives only the origin of a URL variable, and a status of a row that belongs to a box", async () => {
    const { diagram } = await payloadOf("acme/accounts", "pr-7");
    const site = diagram.boxes.find((box) => box.id === "Site");
    expect(site?.urlVariables).toEqual([
      { name: "ISSUER_URL", origin: "https://auth.acme.dev" },
      { name: "SITE_URL", origin: "https://quick-finch-88.convex.site" },
      { name: "WEBHOOK_URL", origin: "https://hooks.acme.dev" },
    ]);
    expect(site?.parts.find((part) => part.label === "Account API Token")?.items).toEqual([
      {
        name: "EmailToken",
        note: "Email Sending Write",
        href: null,
        fqn: "EmailToken",
        status: "creating",
      },
    ]);
  });

  it("gives an action as a row of its action type, settled when it ran, without its input or output", async () => {
    const text = await stageText("tools/nightly", "dev");
    for (const secret of FIXTURE_SECRETS) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toMatch(/"(input|inputHash|output)"/);
    const payload = await payloadOf("tools/nightly", "dev");
    expect(payload.resources.find((resource) => resource.fqn === "Migrate")).toMatchObject({
      type: "Migration",
      typeName: "Migration",
      status: "ran",
      downstream: ["Nightly"],
      boxes: ["Nightly"],
    });
    const nightly = payload.diagram.boxes.find((box) => box.id === "Nightly");
    expect(nightly?.parts.find((part) => part.label === "Migration")?.items).toEqual([
      { name: "Migrate", note: null, href: null, fqn: "Migrate", status: null },
    ]);
  });

  it("summarizes each row from its allowlisted fields", async () => {
    const payload = await payloadOf("acme/platform/api", "pr-12");
    const queue = payload.resources.find((resource) => resource.fqn === "Jobs/Queue 50%");
    expect(queue).toMatchObject({
      logicalId: "Queue 50%",
      type: "Cloudflare.Queues.Queue",
      namespace: ["Jobs"],
      downstream: ["Api", "Jobs/Worker"],
      boxes: ["Jobs/Queue 50%"],
      names: { queueName: "acme-jobs-pr-12" },
    });
    const worker = payload.resources.find((resource) => resource.fqn === "Jobs/Worker");
    expect(worker).toMatchObject({ status: "updating", upstream: ["Jobs/Queue 50%", "Session"] });
    expect(worker?.facts).toContainEqual({ label: "Schedule", value: "Every 15 minutes" });
  });

  it("gives the output origins", async () => {
    const payload = await payloadOf("acme/platform/api", "prod");
    // The webhook URL of the output has a query: it is left out.
    expect(payload.outputUrls).toEqual(["https://api.acme.dev"]);
  });
});
