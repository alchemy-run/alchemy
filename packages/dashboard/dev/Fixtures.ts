// Stacks in the shape of Alchemy's Cloudflare state, for the local dev server and the tests.
// Each row holds secrets the way real state does, so both run them through the real sanitizer.

/** Every secret value in the fixtures. No API answer may hold one. */
export const FIXTURE_SECRETS = [
  "sk_live_fixture_stripe_key",
  "random-fixture-shared-secret",
  "fixture-plain-text-api-key",
  "fixture-alchemy-secret-marker",
  "fixture-output-session-secret",
  "fixture-query-token",
  "fixture-env-group-key",
  "fixture-client-secret",
  "fixture-api-token-value",
  "alerts@fixture-secret.example",
  "fixture-alert-query-text",
  "fixture-url-path-token",
  "fixture-action-input",
  "fixture-action-output",
] as const;

const [
  stripeKey,
  sharedSecret,
  plainKey,
  markedSecret,
  outputSecret,
  queryToken,
  groupKey,
  clientSecret,
  tokenValue,
  alertEmail,
  alertQuery,
  pathToken,
  actionInput,
  actionOutput,
] = FIXTURE_SECRETS;

const ACCOUNT = "0123456789abcdef0123456789abcdef";

/** `{ "Id": id, "Parent": ... }` from the stack root down, as Alchemy writes a namespace. */
const namespace = (ids: readonly string[]): unknown =>
  ids.reduce<unknown>(
    (parent, id) => (parent === undefined ? { Id: id } : { Id: id, Parent: parent }),
    undefined,
  );

type Row = {
  fqn: string;
  logicalId: string;
  resourceType: string;
  status?: string;
  namespace?: readonly string[];
  downstream?: readonly string[];
  bindings?: readonly Record<string, unknown>[];
  /** A binding group that holds variables, as `Worker.env` groups do. */
  env?: Record<string, unknown>;
  removalPolicy?: "retain" | "destroy" | "protect";
  props?: Record<string, unknown>;
  attr?: Record<string, unknown>;
};

const row = ({
  fqn,
  status = "created",
  namespace: ids = [],
  downstream = [],
  removalPolicy = "destroy",
  env,
  ...rest
}: Row) => ({
  ...rest,
  fqn,
  instanceId: `instance-${fqn.replace(/[^A-Za-z0-9]/g, "-").toLowerCase()}`,
  status,
  providerVersion: 1,
  removalPolicy,
  namespace: namespace(ids),
  downstream,
  bindings: [
    ...(rest.bindings === undefined ? [] : [{ sid: "env", data: { bindings: rest.bindings } }]),
    ...(env === undefined ? [] : [{ sid: "keys", data: { env } }]),
  ],
});

/** An action's row, as in `alchemy/State/ActionState`: `ran` has an output, `running` has none. */
export const action = ({
  fqn,
  actionType,
  status,
  downstream,
}: {
  fqn: string;
  actionType: string;
  status: "running" | "ran";
  downstream: readonly string[];
}) => ({
  kind: "action",
  actionType,
  fqn,
  logicalId: fqn,
  status,
  downstream,
  inputHash: "0123abcd",
  input: { token: actionInput },
  ...(status === "ran" ? { output: { receipt: actionOutput } } : {}),
});

const worker = (name: string, extra: Record<string, unknown> = {}) => ({
  workerName: name,
  workerId: `id-${name}`,
  accountId: ACCOUNT,
  url: `https://${name}.acme.workers.dev`,
  urls: [`https://${name}.acme.workers.dev`],
  routes: [],
  crons: [],
  ...extra,
});

const apiStage = (stage: string) => {
  const name = `acme-api-${stage}`;
  return [
    row({
      fqn: "Api",
      logicalId: "Api",
      resourceType: "Cloudflare.Worker",
      props: {
        name,
        compatibility: { date: "2026-10-28" },
        env: { STRIPE_KEY: { __redacted__: stripeKey }, API_KEY: plainKey },
      },
      attr: worker(name, {
        url: stage === "prod" ? "https://api.acme.dev" : `https://${name}.acme.workers.dev`,
        urls: [
          ...(stage === "prod" ? ["https://api.acme.dev"] : []),
          `https://${name}.acme.workers.dev`,
        ],
        routes: [{ pattern: "acme.dev/api/*", url: "https://acme.dev" }],
      }),
      bindings: [
        { type: "r2_bucket", name: "UPLOADS", bucketName: `acme-uploads-${stage}` },
        { type: "d1", name: "DB", databaseId: `db-${stage}` },
        { type: "kv_namespace", name: "CACHE", namespaceId: `kv-${stage}` },
        { type: "durable_object_namespace", name: "ROOMS", className: "Room", scriptName: name },
        { type: "queue", name: "JOBS", queueName: `acme-jobs-${stage}` },
        { type: "secret_text", name: "STRIPE_KEY", text: { __redacted__: stripeKey } },
        { type: "plain_text", name: "API_KEY", text: plainKey },
        { type: "secrets_store_secret", name: "SIGNING", secretName: "SigningKey", storeId: "st" },
      ],
    }),
    row({
      fqn: "Uploads",
      logicalId: "Uploads",
      resourceType: "Cloudflare.R2.Bucket",
      downstream: ["Api"],
      attr: {
        bucketName: `acme-uploads-${stage}`,
        accountId: ACCOUNT,
        jurisdiction: "default",
        location: "weur",
        storageClass: "Standard",
      },
    }),
    row({
      fqn: "Db",
      logicalId: "Db",
      resourceType: "Cloudflare.D1Database",
      downstream: ["Api"],
      props: { primaryLocationHint: "enam" },
      attr: { databaseId: `db-${stage}`, databaseName: `acme-${stage}`, accountId: ACCOUNT },
    }),
    row({
      fqn: "Cache",
      logicalId: "Cache",
      resourceType: "Cloudflare.KV.Namespace",
      downstream: ["Api"],
      attr: { namespaceId: `kv-${stage}`, title: `acme-cache-${stage}` },
    }),
    row({
      fqn: "Session",
      logicalId: "Session",
      resourceType: "Alchemy.Random",
      downstream: ["Api", "Jobs/Worker"],
      attr: { text: { __redacted__: sharedSecret } },
    }),
    row({
      fqn: "Jobs/Queue 50%",
      logicalId: "Queue 50%",
      resourceType: "Cloudflare.Queues.Queue",
      namespace: ["Jobs"],
      downstream: ["Api", "Jobs/Worker"],
      attr: { queueName: `acme-jobs-${stage}`, queueId: `q-${stage}` },
    }),
    row({
      fqn: "Jobs/Worker",
      logicalId: "Worker",
      resourceType: "Cloudflare.Worker",
      namespace: ["Jobs"],
      status: stage === "prod" ? "created" : "updating",
      props: { compatibility: { date: "2026-10-28" } },
      attr: worker(`acme-jobs-${stage}`, {
        crons: ["*/15 * * * *"],
        secret: { "@alchemy/Secret": markedSecret },
      }),
      bindings: [{ type: "queue", name: "JOBS", queueName: `acme-jobs-${stage}` }],
    }),
  ];
};

const secret = (value: string) => ({ __redacted__: value });

const convex = (name: string, extra: Record<string, unknown>) => ({
  name,
  projectId: 4100,
  url: `https://${name}.convex.cloud`,
  siteUrl: `https://${name}.convex.site`,
  ...extra,
});

const random = (logicalId: string, downstream: readonly string[], ids: readonly string[] = []) =>
  row({
    fqn: [...ids, logicalId].join("/"),
    logicalId,
    resourceType: "Alchemy.Random",
    namespace: ids,
    downstream,
    attr: { text: secret(sharedSecret) },
  });

const convexProject = (slug: string, downstream: readonly string[]) =>
  row({
    fqn: "Project",
    logicalId: "Project",
    resourceType: "Convex.Project",
    removalPolicy: "retain",
    downstream,
    props: { slug },
    attr: { name: slug, slug, projectId: 4100, teamId: 77 },
  });

const HUB_URL = "https://auth.acme.dev";

const emailToken = (status: string) =>
  row({
    fqn: "EmailToken",
    logicalId: "EmailToken",
    resourceType: "Cloudflare.ApiToken.AccountApiToken",
    status,
    removalPolicy: "retain",
    downstream: ["Site"],
    props: {
      name: "acme accounts email sending",
      policies: [
        {
          effect: "allow",
          permissionGroups: ["Email Sending Write"],
          resources: { [`com.cloudflare.api.account.${ACCOUNT}`]: "*" },
        },
      ],
    },
    attr: {
      tokenId: "token-acme-accounts",
      name: "acme accounts email sending",
      status: "active",
      value: secret(tokenValue),
      accountId: ACCOUNT,
    },
  });

const HUB_STORE_SECRETS = [
  "HUB_CLOUDFLARE_CLIENT_ID",
  "HUB_CLOUDFLARE_CLIENT_SECRET",
  "HUB_CONVEX_CLIENT_ID",
  "HUB_CONVEX_CLIENT_SECRET",
  "HUB_GITHUB_APP_CLIENT_ID",
  "HUB_GITHUB_APP_CLIENT_SECRET",
  "HUB_GITHUB_CLIENT_ID",
  "HUB_GITHUB_CLIENT_SECRET",
  "HUB_GOOGLE_CLIENT_ID",
  "HUB_GOOGLE_CLIENT_SECRET",
  "HUB_SIGNING_KEYS",
];

const HUB_KEYS = ["HUB_DEVELOPMENT_KEY", "HUB_PREVIEW_KEY", "HUB_PRODUCTION_KEY"];

/**
 * A sign-in Worker and the Convex app that signs in with it: many Secrets Store bindings, three
 * random keys, and the rows of the app that are no box (a project, an API token).
 */
export const accountsStage = () => [
  row({
    fqn: "Hub",
    logicalId: "Hub",
    resourceType: "Cloudflare.Worker",
    props: {
      name: "acme-accounts-hub",
      compatibility: { date: "2026-10-28", flags: ["global_fetch_strictly_public"] },
      observability: { enabled: true },
      env: {},
    },
    attr: worker("acme-accounts-hub", { url: HUB_URL, urls: [HUB_URL], secretNames: HUB_KEYS }),
    bindings: [
      { type: "durable_object_namespace", name: "Hub", className: "Hub" },
      ...HUB_STORE_SECRETS.map((name) => ({
        type: "secrets_store_secret",
        name,
        secretName: name,
        storeId: "st",
      })),
    ],
    env: Object.fromEntries(HUB_KEYS.map((name) => [name, secret(groupKey)])),
  }),
  random("HubDevelopmentKey", ["Hub"]),
  random("HubPreviewKey", ["Hub"]),
  random("HubProductionKey", ["Hub"]),
  convexProject("acme-accounts", ["Site"]),
  emailToken("created"),
  row({
    fqn: "Site",
    logicalId: "Site",
    resourceType: "Convex.Deployment",
    status: "updated",
    removalPolicy: "retain",
    props: {
      env: {
        COMMIT: "8af3c5b7932c528939cbc7aa0597b1fc36c8dc83",
        ISSUER_URL: HUB_URL,
        CLIENT_ID: "client-acme-accounts",
        CLIENT_SECRET: secret(clientSecret),
        EMAIL_ACCOUNT_ID: ACCOUNT,
        EMAIL_API_TOKEN: secret(tokenValue),
      },
    },
    attr: convex("calm-heron-512", {
      type: "prod",
      envNames: [
        "CLIENT_ID",
        "CLIENT_SECRET",
        "COMMIT",
        "EMAIL_ACCOUNT_ID",
        "EMAIL_API_TOKEN",
        "ISSUER_URL",
      ],
    }),
  }),
  row({
    fqn: "Proxy",
    logicalId: "Proxy",
    resourceType: "Cloudflare.Worker",
    removalPolicy: "retain",
    attr: worker("acme-accounts-proxy", {
      url: undefined,
      urls: [],
      routes: [
        {
          id: "route-1",
          pattern: "e.example.com/*",
          zoneId: "zone-1",
          url: "https://e.example.com",
        },
      ],
    }),
  }),
];

/**
 * A preview of the app alone: its sign-in Worker is in no row of the stage, an API token is still
 * being created, and a comment row connects to nothing.
 */
export const accountsPreviewStage = () => [
  convexProject("acme-accounts", ["Site"]),
  emailToken("creating"),
  row({
    fqn: "Site",
    logicalId: "Site",
    resourceType: "Convex.Deployment",
    status: "updated",
    props: {
      env: {
        ISSUER_URL: HUB_URL,
        SITE_URL: "https://quick-finch-88.convex.site",
        WEBHOOK_URL: `https://hooks.acme.dev/in/${pathToken}`,
        CLIENT_SECRET: secret(clientSecret),
      },
    },
    attr: convex("quick-finch-88", {
      type: "preview",
      previewName: "pr-7",
      envNames: ["CLIENT_SECRET", "ISSUER_URL", "SITE_URL", "WEBHOOK_URL"],
    }),
  }),
  row({
    fqn: "Comment",
    logicalId: "Comment",
    resourceType: "GitHub.Comment",
    status: "creating",
    removalPolicy: "retain",
    props: { owner: "acme", repository: "accounts", issueNumber: 7 },
  }),
];

const d1 = (name: string, migrations: number) => ({
  databaseId: `db-${name}`,
  databaseName: name,
  accountId: ACCOUNT,
  jurisdiction: "default",
  migrationsHashes: Object.fromEntries(
    Array.from({ length: migrations }, (_, index) => [`000${index + 1}_step.sql`, `hash-${index}`]),
  ),
});

const r2 = (bucketName: string) => ({
  bucketName,
  accountId: ACCOUNT,
  jurisdiction: "default",
  location: "eeur",
  storageClass: "Standard",
  domains: [],
});

/** The alert rows of a Worker: a custom alert and an issue automation, both in its `downstream`. */
const workerAlerts = (logicalId: string, service: string) => [
  row({
    fqn: `${logicalId}Failures`,
    logicalId: `${logicalId}Failures`,
    resourceType: "Cloudflare.Alerting.CustomAlert",
    props: {
      every: "5m",
      query: alertQuery,
      trigger: { type: "threshold", operator: ">", value: 5, window: "15m" },
      mechanisms: { email: [{ id: alertEmail }] },
    },
    attr: { name: `${service}-failures`, enabled: true, policyId: "policy-1", accountId: ACCOUNT },
  }),
  row({
    fqn: `${logicalId}Issues`,
    logicalId: `${logicalId}Issues`,
    resourceType: "Cloudflare.Workers.IssueAutomation",
    props: { afterOccurrences: 1, policyId: "policy-2", service },
    attr: {
      name: `${service}-issues`,
      afterOccurrences: 1,
      enabled: true,
      service,
      triggerType: "new_issue",
      accountId: ACCOUNT,
    },
  }),
];

/**
 * Two Workers with their storage and alerts: one serves pages from a bucket, a database and a
 * Durable Object, the other runs on three schedules and calls an entrypoint of the first.
 */
export const libraryStage = () => [
  row({
    fqn: "Reader",
    logicalId: "Reader",
    resourceType: "Cloudflare.Worker",
    status: "updated",
    downstream: ["Ingest", "ReaderIssues", "ReaderFailures"],
    props: {
      name: "acme-library-reader",
      compatibility: { date: "2026-10-28" },
      assets: { directory: "dist", notFoundHandling: "404-page" },
      limits: { cpuMs: 300 },
    },
    attr: worker("acme-library-reader", {
      url: "https://library.acme.dev",
      urls: ["https://library.acme.dev", "https://www.library.acme.dev"],
      hash: { assets: "hash-assets", bundle: "hash-bundle" },
    }),
    bindings: [
      {
        type: "durable_object_namespace",
        name: "PAGES",
        className: "PageStore",
        scriptName: "acme-library-reader",
        storage: "sqlite",
      },
      { type: "d1", name: "SEARCH", databaseId: "db-acme-library-search" },
      { type: "r2_bucket", name: "SITE", bucketName: "acme-library-site" },
    ],
  }),
  row({
    fqn: "Ingest",
    logicalId: "Ingest",
    resourceType: "Cloudflare.Worker",
    status: "updated",
    downstream: ["IngestIssues", "IngestFailures"],
    props: { name: "acme-library-ingest", compatibility: { date: "2026-10-28" } },
    attr: worker("acme-library-ingest", {
      url: undefined,
      urls: [],
      crons: ["17 */6 * * *", "2,7,22,27,32,37,52,57 * * * *", "47 * * * *"],
    }),
    bindings: [
      { type: "send_email", name: "ALERTS", allowedSenderAddresses: [alertEmail] },
      { type: "browser", name: "BROWSER" },
      { type: "d1", name: "FetchState", databaseId: "db-acme-library-fetch" },
      { type: "r2_bucket", name: "RawPages", bucketName: "acme-library-raw" },
      { type: "service", name: "SITE", service: "acme-library-reader", entrypoint: "NewPages" },
    ],
  }),
  row({
    fqn: "Search",
    logicalId: "Search",
    resourceType: "Cloudflare.D1Database",
    downstream: ["Reader"],
    props: { primaryLocationHint: "eeur" },
    attr: d1("acme-library-search", 0),
  }),
  row({
    fqn: "SitePages",
    logicalId: "SitePages",
    resourceType: "Cloudflare.R2.Bucket",
    removalPolicy: "retain",
    downstream: ["Reader"],
    attr: r2("acme-library-site"),
  }),
  row({
    fqn: "FetchState",
    logicalId: "FetchState",
    resourceType: "Cloudflare.D1Database",
    status: "updated",
    removalPolicy: "retain",
    downstream: ["Ingest"],
    props: { primaryLocationHint: "eeur" },
    attr: d1("acme-library-fetch", 5),
  }),
  row({
    fqn: "RawPages",
    logicalId: "RawPages",
    resourceType: "Cloudflare.R2.Bucket",
    status: "updated",
    removalPolicy: "retain",
    downstream: ["Ingest"],
    attr: r2("acme-library-raw"),
  }),
  ...workerAlerts("Reader", "acme-library-reader"),
  ...workerAlerts("Ingest", "acme-library-ingest"),
  row({
    fqn: "IssueEmail",
    logicalId: "IssueEmail",
    resourceType: "Cloudflare.Alerting.NotificationPolicy",
    downstream: ["ReaderIssues", "IngestIssues"],
    props: {
      alertType: "workers_observability_real_time_issue",
      mechanisms: { email: [{ id: alertEmail }] },
    },
    attr: {
      name: "acme-library-issue-email",
      alertType: "workers_observability_real_time_issue",
      enabled: true,
      policyId: "policy-2",
      accountId: ACCOUNT,
    },
  }),
];

const MAIL_WORKER_URL = "https://acme-mail-inbox.acme.workers.dev";

/**
 * A Convex deployment and a mail Worker that call each other by URL, a secret that both hold, and
 * the Email rows of the Worker's domain.
 */
export const mailStage = () => [
  row({
    fqn: "Deployment",
    logicalId: "Deployment",
    resourceType: "Convex.Deployment",
    status: "updated",
    removalPolicy: "retain",
    props: { env: { MAIL_BRIDGE_SECRET: secret(sharedSecret), MAIL_WORKER_URL } },
    attr: convex("brisk-otter-30", {
      type: "prod",
      envNames: ["MAIL_BRIDGE_SECRET", "MAIL_WORKER_URL"],
    }),
  }),
  random("BridgeSecret", ["Mail/Inbox", "Deployment"], ["Mail"]),
  row({
    fqn: "Mail/Inbox",
    logicalId: "Inbox",
    resourceType: "Cloudflare.Worker",
    status: "updated",
    namespace: ["Mail"],
    downstream: ["Mail/Inbox/EmailCatchAll", "Deployment"],
    props: {
      env: {
        CONVEX_SITE_URL: "https://brisk-otter-30.convex.site",
        MAIL_BRIDGE_SECRET: secret(sharedSecret),
      },
    },
    attr: worker("acme-mail-inbox", { secretNames: ["MAIL_BRIDGE_SECRET"] }),
    bindings: [
      { type: "plain_text", name: "CONVEX_SITE_URL", text: "https://brisk-otter-30.convex.site" },
      { type: "secret_text", name: "MAIL_BRIDGE_SECRET", text: sharedSecret },
    ],
  }),
  row({
    fqn: "Mail/Inbox/EmailCatchAll",
    logicalId: "EmailCatchAll",
    resourceType: "Cloudflare.Email.CatchAll",
    status: "updated",
    removalPolicy: "retain",
    namespace: ["Mail", "Inbox"],
    attr: {
      name: "Inbox",
      enabled: true,
      actions: [{ type: "worker", value: ["acme-mail-inbox"] }],
      ruleId: "rule-1",
      zoneId: "zone-1",
    },
  }),
  row({
    fqn: "Mail/Inbox/EmailRouting",
    logicalId: "EmailRouting",
    resourceType: "Cloudflare.Email.Routing",
    status: "updated",
    removalPolicy: "retain",
    namespace: ["Mail", "Inbox"],
    downstream: ["Mail/Inbox/EmailCatchAll", "Mail/SendingDomain"],
    attr: { name: "acme.dev", enabled: true, status: "ready", routingId: "routing-1" },
  }),
  row({
    fqn: "Mail/SendingDomain",
    logicalId: "SendingDomain",
    resourceType: "Cloudflare.Email.SendingSubdomain",
    status: "updated",
    removalPolicy: "retain",
    namespace: ["Mail"],
    attr: {
      name: "mail.acme.dev",
      enabled: true,
      dkimSelector: "cf-bounce",
      returnPathDomain: "bounce.mail.acme.dev",
      subdomainId: "subdomain-1",
    },
  }),
];

/**
 * A stage of `1 + 2 * workers` rows, more than one request of the dashboard reads: a D1 database,
 * and Workers that each bind it and a KV namespace of their own.
 */
export const fleetStage = (workers: number) => {
  const ids = Array.from({ length: workers }, (_, index) => String(index).padStart(2, "0"));
  return [
    row({
      fqn: "Db",
      logicalId: "Db",
      resourceType: "Cloudflare.D1Database",
      downstream: ids.map((id) => `Worker ${id}`),
      attr: { databaseId: "db-fleet", databaseName: "fleet", accountId: ACCOUNT },
    }),
    ...ids.flatMap((id) => [
      row({
        fqn: `Worker ${id}`,
        logicalId: `Worker ${id}`,
        resourceType: "Cloudflare.Worker",
        attr: worker(`fleet-${id}`),
        bindings: [
          { type: "d1", name: "DB", databaseId: "db-fleet" },
          { type: "kv_namespace", name: "CACHE", namespaceId: `kv-${id}` },
        ],
      }),
      row({
        fqn: `Cache ${id}`,
        logicalId: `Cache ${id}`,
        resourceType: "Cloudflare.KV.Namespace",
        downstream: [`Worker ${id}`],
        attr: { namespaceId: `kv-${id}`, title: `fleet-cache-${id}` },
      }),
    ]),
  ];
};

export type FixtureStage = { rows: readonly { fqn: string }[]; output?: unknown };

/** A row of the replayed deploy: written at `from`, gone at `until`, and `busy` in between. */
type ReplayStep = {
  from: number;
  until?: number;
  busy?: readonly [start: number, end: number, status: string];
  done?: string;
  row: Omit<Row, "status">;
};

/** Seconds: a deploy takes about 20 of them, then the stage rests. */
const REPLAY_CYCLE = 30;

const REPLAY: readonly ReplayStep[] = [
  {
    from: 0,
    row: {
      fqn: "Cache",
      logicalId: "Cache",
      resourceType: "Cloudflare.KV.Namespace",
      attr: { namespaceId: "kv-replay", title: "replay-cache" },
    },
  },
  {
    from: 0,
    busy: [2, 6, "updating"],
    done: "updated",
    row: {
      fqn: "Db",
      logicalId: "Db",
      resourceType: "Cloudflare.D1Database",
      attr: { databaseId: "db-replay", databaseName: "replay", accountId: ACCOUNT },
    },
  },
  {
    from: 0,
    until: 12,
    busy: [9, 12, "deleting"],
    row: {
      fqn: "Legacy",
      logicalId: "Legacy",
      resourceType: "Cloudflare.Worker",
      attr: worker("replay-legacy"),
    },
  },
  {
    from: 1,
    busy: [1, 4, "creating"],
    row: {
      fqn: "Uploads",
      logicalId: "Uploads",
      resourceType: "Cloudflare.R2.Bucket",
      attr: { bucketName: "replay-uploads", accountId: ACCOUNT, jurisdiction: "default" },
    },
  },
  {
    from: 3,
    busy: [3, 7, "creating"],
    row: {
      fqn: "Jobs",
      logicalId: "Jobs",
      resourceType: "Cloudflare.Queues.Queue",
      attr: { queueName: "replay-jobs", queueId: "q-replay" },
    },
  },
  {
    from: 5,
    busy: [5, 20, "creating"],
    row: {
      fqn: "Api",
      logicalId: "Api",
      resourceType: "Cloudflare.Worker",
      attr: worker("replay-api"),
      bindings: [
        { type: "d1", name: "DB", databaseId: "db-replay" },
        { type: "kv_namespace", name: "CACHE", namespaceId: "kv-replay" },
        { type: "r2_bucket", name: "UPLOADS", bucketName: "replay-uploads" },
        { type: "queue", name: "JOBS", queueName: "replay-jobs" },
      ],
    },
  },
];

/**
 * A stage whose rows replay a deploy in a loop, by the clock: rows are written, move through the
 * statuses that Alchemy writes while it works, and one is deleted. For the live view of `pnpm dev`.
 */
export const replayStage = (): FixtureStage => ({
  get rows() {
    const second = (Date.now() / 1000) % REPLAY_CYCLE;
    return REPLAY.filter(({ from, until }) => second >= from && second < (until ?? Infinity)).map(
      ({ busy, done = "created", row: fields }) =>
        row({
          ...fields,
          status: busy && second >= busy[0] && second < busy[1] ? busy[2] : done,
        }),
    );
  },
});

/** The stacks of the mock store, by stack, then stage. */
export const FIXTURE_STACKS: Readonly<Record<string, Readonly<Record<string, FixtureStage>>>> = {
  "acme/platform/api": {
    prod: {
      rows: apiStage("prod"),
      output: {
        url: "https://api.acme.dev",
        session: { __redacted__: outputSecret },
        webhook: `https://hooks.acme.dev/in?token=${queryToken}`,
      },
    },
    "pr-12": {
      rows: apiStage("pr-12"),
      output: { url: "https://acme-api-pr-12.acme.workers.dev" },
    },
  },
  "acme/accounts": {
    prod: {
      rows: accountsStage(),
      output: { url: "https://calm-heron-512.convex.site" },
    },
    "pr-7": {
      rows: accountsPreviewStage(),
      output: { url: "https://quick-finch-88.convex.site" },
    },
  },
  "acme/library": {
    prod: { rows: libraryStage(), output: { url: "https://library.acme.dev" } },
  },
  "acme/mail": {
    prod: {
      rows: mailStage(),
      output: { url: "https://brisk-otter-30.convex.site", inbox: { workerUrl: MAIL_WORKER_URL } },
    },
  },
  "acme/web": {
    prod: {
      rows: [
        row({
          fqn: "Site",
          logicalId: "Site",
          resourceType: "Cloudflare.Worker",
          attr: worker("acme-web", {
            url: "https://acme.dev",
            urls: ["https://acme.dev", "https://acme-web.acme.workers.dev"],
          }),
          bindings: [
            { type: "assets", name: "ASSETS" },
            { type: "service", name: "API", service: "acme-api-prod" },
          ],
        }),
      ],
      output: { url: "https://acme.dev" },
    },
  },
  "acme/fleet": {
    prod: { rows: fleetStage(32), output: { url: "https://fleet-00.acme.workers.dev" } },
  },
  "tools/nightly": {
    dev: {
      rows: [
        row({
          fqn: "Nightly",
          logicalId: "Nightly",
          resourceType: "Cloudflare.Worker",
          attr: worker("acme-nightly", { crons: ["0 3 * * *"], url: undefined, urls: [] }),
        }),
        action({ fqn: "Migrate", actionType: "Migration", status: "ran", downstream: ["Nightly"] }),
      ],
    },
  },
  empty: { dev: { rows: [] } },
};
