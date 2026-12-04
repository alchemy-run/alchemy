import * as Redacted from "effect/Redacted";
import { expect, it } from "vitest";
import {
  accountsPreviewStage,
  accountsStage,
  FIXTURE_SECRETS,
  libraryStage,
  mailStage,
} from "../dev/Fixtures.ts";
import {
  boxSubtitle,
  stageDiagram,
  stageTree,
  type StageDiagram,
  type StageTreeNode,
} from "../src/internal/Stack/StackDiagram.ts";

const diagramOf = (rows: readonly { fqn: string }[]) =>
  stageDiagram(rows.map((row) => ({ fqn: row.fqn, state: row })));

/** A diagram as text: each box with its lines in the order it shows them, then each line. */
const textOf = ({ boxes, lines }: StageDiagram) => [
  ...boxes.flatMap((box) => [
    `[${box.name}] ${boxSubtitle(box)}`,
    ...box.addresses.map(({ text, href }) => `  at ${text}${href === null ? " (no link)" : ""}`),
    ...box.providerNames.map((name) => `  named ${name}`),
    ...box.parts.map(({ label, items }) =>
      [
        `  ${label}`,
        items
          .map(({ name, note, status }) => [name, note, status].filter(Boolean).join(" "))
          .join(", "),
      ]
        .filter(Boolean)
        .join(": "),
    ),
  ]),
  ...lines.map(
    ({ from, to, labels }) =>
      `${from.name} -> ${to.name}${labels.length > 0 ? ` (${labels.join(", ")})` : ""}`,
  ),
];

it("lists many bindings of one kind as a count, and the rows of a box by type with a name once", () => {
  const diagram = diagramOf(accountsStage());
  expect(textOf(diagram)).toEqual([
    "[Hub] Worker",
    "  at auth.acme.dev",
    "  Durable Object: Hub",
    "  Secrets Store: 11 bindings",
    "  Alchemy Random: HubDevelopmentKey, HubPreviewKey, HubProductionKey",
    "  Variables: 3 secret",
    "[Site] Convex Deployment, production",
    "  at calm-heron-512.convex.site",
    "  Account API Token: EmailToken Email Sending Write",
    "  Convex Project: acme-accounts",
    "  Variables: 6, 2 secret",
    "  Kept on destroy",
    "[Proxy] Worker",
    "  at e.example.com/*",
    "  Kept on destroy",
    "Site -> Hub (ISSUER_URL)",
  ]);
  expect(JSON.stringify(diagram.boxes)).not.toMatch(new RegExp(FIXTURE_SECRETS.join("|")));
});

it("draws a line for a binding, with its name unless the box says it, and none for a shared row", () => {
  const diagram = diagramOf(libraryStage());
  expect(textOf(diagram)).toEqual([
    "[Reader] Worker",
    "  at library.acme.dev",
    "  at www.library.acme.dev",
    "  Static assets: 404 page",
    "  Durable Object: PageStore SQLite",
    "  Custom Alert: ReaderFailures > 5 in 15m",
    "  Notification Policy: IssueEmail",
    "  Workers Issue Automation: ReaderIssues after 1 occurrence",
    "[Ingest] Worker, Every 6 hours at :17, 8 times an hour, Hourly at :47",
    "  Browser Rendering: BROWSER",
    "  Send Email: ALERTS",
    "  Custom Alert: IngestFailures > 5 in 15m",
    "  Notification Policy: IssueEmail",
    "  Workers Issue Automation: IngestIssues after 1 occurrence",
    "[Search] D1 Database",
    "  named acme-library-search",
    "  Location: Eastern Europe",
    "[SitePages] R2 Bucket",
    "  named acme-library-site",
    "  Location: Eastern Europe",
    "  Kept on destroy",
    "[FetchState] D1 Database",
    "  named acme-library-fetch",
    "  Location: Eastern Europe",
    "  Migrations: 5",
    "  Kept on destroy",
    "[RawPages] R2 Bucket",
    "  named acme-library-raw",
    "  Location: Eastern Europe",
    "  Kept on destroy",
    "Ingest -> Reader (SITE NewPages)",
    "Reader -> Search (SEARCH)",
    "Reader -> SitePages (SITE)",
    "Ingest -> FetchState",
    "Ingest -> RawPages",
  ]);
  const names = (nodes: StageTreeNode[]): unknown[] =>
    nodes.map((node) => [node.box.name, node.labels, node.repeated, names(node.children)]);
  expect(names(stageTree(diagram))).toEqual([
    [
      "Ingest",
      [],
      false,
      [
        [
          "Reader",
          ["SITE NewPages"],
          false,
          [
            ["Search", ["SEARCH"], false, []],
            ["SitePages", ["SITE"], false, []],
          ],
        ],
        ["FetchState", [], false, []],
        ["RawPages", [], false, []],
      ],
    ],
  ]);
});

it("draws a line each way for two boxes that hold each other's URL, and puts a row next to a row of a box in that box", () => {
  expect(textOf(diagramOf(mailStage()))).toEqual([
    "[Deployment] Convex Deployment, production",
    "  at brisk-otter-30.convex.site",
    "  Alchemy Random: BridgeSecret",
    "  Variables: 2, 1 secret",
    "  Kept on destroy",
    "[Inbox] Worker",
    "  at acme-mail-inbox.acme.workers.dev",
    "  Alchemy Random: BridgeSecret",
    "  Email Catch-All Rule: EmailCatchAll worker",
    "  Email Routing: EmailRouting acme.dev",
    "  Email Sending Subdomain: SendingDomain mail.acme.dev",
    "  Variables: 2, 1 secret",
    "Inbox -> Deployment (CONVEX_SITE_URL)",
    "Deployment -> Inbox (MAIL_WORKER_URL)",
  ]);
});

it("gives a row that connects to nothing a box of its own, and lists a URL variable of no box", () => {
  expect(textOf(diagramOf(accountsPreviewStage()))).toEqual([
    "[Site] Convex Deployment, preview pr-7",
    "  at quick-finch-88.convex.site",
    "  Account API Token: EmailToken Email Sending Write creating",
    "  Convex Project: acme-accounts",
    "  Variables: 4, 1 secret",
    "  URL variable: ISSUER_URL auth.acme.dev, WEBHOOK_URL hooks.acme.dev",
    "[Comment] GitHub Comment",
    "  Kept on destroy",
  ]);
});

it("names a resource type without an entry from its tag, alone and as a part of a box", () => {
  const row = (logicalId: string, resourceType: string, downstream: string[]) => ({
    fqn: logicalId,
    state: { logicalId, resourceType, status: "created", downstream },
  });
  expect(
    textOf(
      stageDiagram([
        row("Api", "Cloudflare.Worker", []),
        row("Gadget", "Acme.Shop.Gadget", ["Api"]),
        row("Alone", "Acme.Widget", []),
      ]),
    ),
  ).toEqual(["[Api] Worker", "  Shop Gadget: Gadget", "[Alone] Widget"]);
});

it("reads a secret value in each form a reader gives it", () => {
  const [box] = stageDiagram([
    {
      fqn: "Api",
      state: {
        logicalId: "Api",
        resourceType: "Cloudflare.Worker",
        status: "created",
        downstream: [],
        props: {
          env: {
            A: Redacted.make("https://a.example.com"),
            B: "__redacted__",
            C: { __redacted__: null },
            D: "https://d.example.com/path",
          },
        },
      },
    },
  ]).boxes;
  expect(box?.variables.map(({ name, secret }) => [name, secret])).toEqual([
    ["A", true],
    ["B", true],
    ["C", true],
    ["D", false],
  ]);
  expect(box?.urlVariables).toEqual([{ name: "D", origin: "https://d.example.com" }]);
});

it("links a binding only to a row of its target type, in the same R2 jurisdiction", () => {
  const row = (logicalId: string, resourceType: string, attr: object, bindings: object[] = []) => ({
    fqn: logicalId,
    state: { logicalId, resourceType, status: "created", attr, bindings, downstream: [] },
  });
  const binding = (data: object) => ({ sid: "B", data: { bindings: [data] } });
  const { boxes, lines } = stageDiagram([
    row("Client", "Cloudflare.Worker", { workerName: "client" }, [
      binding({
        type: "durable_object_namespace",
        name: "STORE",
        className: "Store",
        scriptName: "client",
      }),
      binding({ type: "r2_bucket", name: "UPLOADS", bucketName: "uploads", jurisdiction: "eu" }),
    ]),
    row("Named", "Cloudflare.R2.Bucket", { bucketName: "client", jurisdiction: "default" }),
    row("Default", "Cloudflare.R2.Bucket", { bucketName: "uploads", jurisdiction: "default" }),
    row("Eu", "Cloudflare.R2.Bucket", { bucketName: "uploads", jurisdiction: "eu" }),
  ]);

  expect(boxes[0]?.bindings.map((item) => [item.name, item.box?.name ?? null])).toEqual([
    ["STORE", null],
    ["UPLOADS", "Eu"],
  ]);
  expect(lines.map((line) => [line.from.name, line.to.name, line.labels])).toEqual([
    ["Client", "Eu", ["UPLOADS"]],
  ]);
});
