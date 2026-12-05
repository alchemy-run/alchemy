import { resourceTypeUI, type ResourceCategory } from "../ResourceType/ResourceTypeUI.ts";
import { asRecord, list, readString, safeUrl, strings, type JsonRecord } from "./Json.ts";

/** A fact about a resource from its state row, for the details of a stack diagram box. */
export type ResourceFact = { label: string; value: string };

/** Where a row is reached: the host of a URL, or a route pattern, which has no URL of its own. */
export type DiagramAddress = { text: string; href: string | null };

/**
 * An item of a line of a box. `fqn` and `status` are those of the row that the item stands for; a
 * `status` is one that is not finished.
 */
export interface DiagramItem {
  name: string | null;
  note: string | null;
  href: string | null;
  fqn: string | null;
  status: string | null;
}

/** A line of what belongs to a box: a label and its items. */
export interface DiagramPart {
  label: string;
  items: DiagramItem[];
}

export const diagramItem = (fields: Partial<DiagramItem>): DiagramItem => ({
  name: null,
  note: null,
  href: null,
  fqn: null,
  status: null,
  ...fields,
});

type StateFields = { attr: JsonRecord; props: JsonRecord };

/** The string `key` of each object in the array `value`, such as the patterns of a Worker's routes. */
const fieldOfEach = (value: unknown, key: string) =>
  list(value)
    .map((item) => readString(asRecord(item), key))
    .filter((item) => item !== undefined);

/** The location hints of R2 buckets and D1 databases: `D1/Database.ts` of `@alchemy.run/cloudflare`. */
const LOCATIONS = new Map(
  Object.entries({
    wnam: "Western North America",
    enam: "Eastern North America",
    weur: "Western Europe",
    eeur: "Eastern Europe",
    apac: "Asia Pacific",
    oc: "Oceania",
  }),
);

const fact = (label: string, value: string | undefined): ResourceFact[] =>
  value ? [{ label, value }] : [];

const listFact = (label: string, values: string[]) => fact(label, values.join(", "));

const yesNo = (label: string, value: unknown) =>
  fact(label, typeof value === "boolean" ? (value ? "Yes" : "No") : undefined);

const locationOf = (location: string | undefined) =>
  location && (LOCATIONS.get(location) ?? location);

const locationPart = (location: string | undefined): DiagramPart[] =>
  location ? [{ label: "Location", items: [diagramItem({ note: location })] }] : [];

/** A jurisdiction other than `default`, which every bucket and database has unless set. */
const jurisdictionFact = (attr: JsonRecord) => {
  const jurisdiction = readString(attr, "jurisdiction");
  return fact("Jurisdiction", jurisdiction === "default" ? undefined : jurisdiction);
};

const pad = (value: number) => String(value).padStart(2, "0");
const whole = (field: string, below: number) =>
  /^\d{1,2}$/.test(field) && Number(field) < below ? Number(field) : undefined;
const step = (field: string) => /^\*\/(\d+)$/.exec(field)?.[1];

/**
 * A Cloudflare cron trigger in words, in UTC as Cloudflare runs them: `0 3 * * *` is "Daily at 03:00
 * UTC", `5 * * * *` "Hourly at :05", `17 *\/6 * * *` "Every 6 hours at :17", `*\/15 * * * *` "Every
 * 15 minutes", `2,7,22 * * * *` "3 times an hour". Any other cron stays as it is.
 */
export function cronInWords(cron: string) {
  const [minuteField, hourField, ...days] = cron.trim().split(/\s+/);
  if (
    minuteField === undefined ||
    hourField === undefined ||
    days.length !== 3 ||
    days.some((field) => field !== "*")
  ) {
    return cron;
  }
  const minute = whole(minuteField, 60);
  const hour = whole(hourField, 24);
  const hours = step(hourField);
  if (minute !== undefined && hour !== undefined) {
    return `Daily at ${pad(hour)}:${pad(minute)} UTC`;
  }
  if (minute !== undefined && hourField === "*") {
    return `Hourly at :${pad(minute)}`;
  }
  if (minute !== undefined && hours) {
    return `Every ${hours} hours at :${pad(minute)}`;
  }
  const minutes = new Set(minuteField.split(","));
  if (
    hourField === "*" &&
    minutes.size > 1 &&
    [...minutes].every((m) => whole(m, 60) !== undefined)
  ) {
    return `${minutes.size} times an hour`;
  }
  const every = step(minuteField);
  return every && hourField === "*" ? `Every ${every} minutes` : cron;
}

const dashboard = (...path: string[]) =>
  `https://dash.cloudflare.com/${path.map(encodeURIComponent).join("/")}`;

/** The address of an http or https URL without a user name, password, query or fragment. */
const urlAddress = (value: unknown): DiagramAddress[] => {
  const href = safeUrl(value);
  return href === null ? [] : [{ text: new URL(href).host, href }];
};

const NOT_FOUND = new Map([
  ["single-page-application", "single-page app"],
  ["404-page", "404 page"],
]);

/** The static assets of a Worker: how they answer a path without a file, or null when not set. */
const workerAssets = ({ attr, props }: StateFields) => {
  if (readString(asRecord(attr["hash"]), "assets") === undefined && props["assets"] === undefined) {
    return undefined;
  }
  const handling = readString(asRecord(props["assets"]), "notFoundHandling");
  return { handling: (handling && NOT_FOUND.get(handling)) ?? null };
};

const CONVEX_TYPES = new Map([
  ["prod", "production"],
  ["dev", "development"],
]);

const convexType = (attr: JsonRecord) => {
  const type = readString(attr, "type");
  if (type === "preview") {
    return ["preview", readString(attr, "previewName")].filter(Boolean).join(" ");
  }
  return type && CONVEX_TYPES.get(type);
};

/** `cloudflareAccountMember` is "cloudflare account member". */
const camelInWords = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();

/** Each Access policy as its decision and the kinds of its include rules, never a rule's value. */
const accessPolicies = (props: JsonRecord) =>
  list(props["policies"])
    .map(asRecord)
    .map((policy) =>
      [
        readString(policy, "decision"),
        list(policy["include"])
          .flatMap((rule) => Object.keys(asRecord(rule)))
          .map(camelInWords)
          .join(", "),
      ]
        .filter(Boolean)
        .join(" "),
    )
    .filter(Boolean)
    .join("; ");

const permissionGroups = (props: JsonRecord) =>
  [
    ...new Set(
      list(props["policies"]).flatMap((policy) => strings(asRecord(policy)["permissionGroups"])),
    ),
  ].join(", ");

/** A threshold trigger of a custom alert, such as `> 5 in 15m`. */
const alertTrigger = (props: JsonRecord) => {
  const trigger = asRecord(props["trigger"]);
  const operator = readString(trigger, "operator");
  const window = readString(trigger, "window");
  return operator !== undefined && typeof trigger["value"] === "number" && window !== undefined
    ? `${operator} ${trigger["value"]} in ${window}`
    : undefined;
};

const afterOccurrences = (attr: JsonRecord) => {
  const count = attr["afterOccurrences"];
  return typeof count === "number"
    ? `after ${count} ${count === 1 ? "occurrence" : "occurrences"}`
    : undefined;
};

const actionTypes = (attr: JsonRecord) => fieldOfEach(attr["actions"], "type").join(", ");

const gitHubComment = (props: JsonRecord) => {
  const owner = readString(props, "owner");
  const repository = readString(props, "repository");
  return owner !== undefined && repository !== undefined ? `${owner}/${repository}` : undefined;
};

/**
 * What the diagram knows about a resource type, each read field by field from the `attr` and `props`
 * of a state row. A type without an entry, or an entry without a field, shows through the rules that
 * hold for every type.
 */
interface ResourceSpec {
  /** The category of the type in the diagram, when it is not the one of `resourceTypeUI`. */
  category?: ResourceCategory;
  /** Rows of the type with the same identity are one box. */
  identity?: (row: StateFields) => string | undefined;
  /** Where the row is reached, first the address that stands for it. */
  addresses?: (row: StateFields) => DiagramAddress[];
  /** The URL that a box shows as its link. */
  link?: (row: StateFields) => string | undefined;
  /** The name at the provider, when no address holds it. */
  providerName?: (row: StateFields) => string | undefined;
  /** What follows the type name, such as `production`. */
  qualifier?: (row: StateFields) => string | undefined;
  /** What starts the row, in words. */
  schedules?: (row: StateFields) => string[];
  /** One short note for the row as an item of a box. */
  summary?: (row: StateFields) => string | undefined;
  /** The short facts that a box of the row shows. */
  parts?: (row: StateFields) => DiagramPart[];
  /** The facts for the details, without what a box already shows: name, type and link. */
  facts?: (row: StateFields) => ResourceFact[];
  /** The page of the resource at its provider. */
  dashboard?: (row: StateFields) => { href: string; label: string } | undefined;
}

const apiToken: ResourceSpec = {
  summary: ({ props }) => permissionGroups(props),
  facts: ({ attr, props }) => [
    ...fact("Token name", readString(attr, "name")),
    ...fact("Permission groups", permissionGroups(props)),
    ...fact("Token status", readString(attr, "status")),
  ],
};

/**
 * The fields are those that each resource writes, such as `Workers/Worker.ts` and `R2/Bucket.ts` of
 * `@alchemy.run/cloudflare`.
 */
const RESOURCES = new Map<string, ResourceSpec>([
  [
    "Cloudflare.Worker",
    {
      // A route has no URL when its host is a wildcard, and a route of a custom domain repeats it.
      addresses: ({ attr }) => {
        const urls = list(attr["urls"]);
        return [
          ...urls.flatMap(urlAddress),
          ...list(attr["routes"])
            .map(asRecord)
            .flatMap((route) => {
              const pattern = readString(route, "pattern");
              return pattern === undefined || urls.includes(route["url"])
                ? []
                : [{ text: pattern, href: safeUrl(route["url"]) }];
            }),
        ];
      },
      link: ({ attr }) => readString(attr, "url"),
      schedules: ({ attr }) => strings(attr["crons"]).map(cronInWords),
      parts: (row) => {
        const assets = workerAssets(row);
        return assets === undefined
          ? []
          : [
              {
                label: "Static assets",
                items: assets.handling === null ? [] : [diagramItem({ note: assets.handling })],
              },
            ];
      },
      facts: (row) => {
        const { attr, props } = row;
        const assets = workerAssets(row);
        const compatibility = asRecord(props["compatibility"]);
        const cpuMs = asRecord(props["limits"])["cpuMs"];
        return [
          ...listFact("Schedule", strings(attr["crons"]).map(cronInWords)),
          ...listFact("Routes", fieldOfEach(attr["routes"], "pattern")),
          ...fact("Compatibility date", readString(compatibility, "date")),
          ...listFact("Compatibility flags", strings(compatibility["flags"])),
          ...fact("Static assets", assets && (assets.handling ?? "Yes")),
          ...fact("CPU limit", typeof cpuMs === "number" ? `${cpuMs} ms` : undefined),
          ...fact(
            "Observability",
            asRecord(props["observability"])["enabled"] === true ? "On" : undefined,
          ),
        ];
      },
      dashboard: ({ attr }) => {
        const accountId = readString(attr, "accountId");
        const workerName = readString(attr, "workerName");
        return accountId && workerName
          ? {
              href: dashboard(accountId, "workers", "services", "view", workerName),
              label: workerName,
            }
          : undefined;
      },
    },
  ],
  [
    "Cloudflare.R2.Bucket",
    {
      // `publicDomain` is the r2.dev host, set only while public access is on.
      addresses: ({ attr }) =>
        [
          ...list(attr["domains"])
            .map(asRecord)
            .filter((domain) => domain["enabled"] === true)
            .map((domain) => readString(domain, "domain")),
          readString(attr, "publicDomain"),
        ].flatMap((host) => (host === undefined ? [] : urlAddress(`https://${host}`))),
      providerName: ({ attr }) => readString(attr, "bucketName"),
      parts: ({ attr }) => locationPart(locationOf(readString(attr, "location"))),
      facts: ({ attr, props }) => {
        const storageClass = readString(attr, "storageClass");
        return [
          ...fact("Location", locationOf(readString(attr, "location"))),
          ...jurisdictionFact(attr),
          ...fact("Storage class", storageClass === "Standard" ? undefined : storageClass),
          ...fact(
            "Public access",
            readString(attr, "publicDomain") ?? (props["publicAccess"] === true ? "On" : undefined),
          ),
          ...listFact("Custom domains", fieldOfEach(attr["domains"], "domain")),
        ];
      },
      dashboard: ({ attr }) => {
        const accountId = readString(attr, "accountId");
        const bucketName = readString(attr, "bucketName");
        const jurisdiction = readString(attr, "jurisdiction") ?? "default";
        return accountId && bucketName
          ? {
              href: dashboard(accountId, "r2", jurisdiction, "buckets", bucketName),
              label: bucketName,
            }
          : undefined;
      },
    },
  ],
  // A D1 database keeps its location hint only in its props. The Cloudflare dashboard has no
  // confirmed page address for one database, so a database links to the D1 list of its account.
  [
    "Cloudflare.D1Database",
    {
      providerName: ({ attr }) => readString(attr, "databaseName"),
      parts: ({ attr, props }) => {
        const migrations = Object.keys(asRecord(attr["migrationsHashes"])).length;
        return [
          ...locationPart(locationOf(readString(props, "primaryLocationHint"))),
          ...(migrations === 0
            ? []
            : [{ label: "Migrations", items: [diagramItem({ note: String(migrations) })] }]),
        ];
      },
      facts: ({ attr, props }) => [
        ...fact("Database name", readString(attr, "databaseName")),
        ...fact("Location", locationOf(readString(props, "primaryLocationHint"))),
        ...jurisdictionFact(attr),
        ...listFact("Migrations", Object.keys(asRecord(attr["migrationsHashes"])).sort()),
      ],
      dashboard: ({ attr }) => {
        const accountId = readString(attr, "accountId");
        return accountId
          ? { href: dashboard(accountId, "workers", "d1"), label: "D1 databases" }
          : undefined;
      },
    },
  ],
  [
    "Convex.Deployment",
    {
      category: "compute",
      // Rows with the same `.convex.cloud` URL are one deployment.
      identity: ({ attr }) => readString(attr, "url"),
      addresses: ({ attr }) => urlAddress(attr["siteUrl"]),
      link: ({ attr }) => readString(attr, "siteUrl"),
      qualifier: ({ attr }) => convexType(attr),
      facts: ({ attr }) => {
        const count = strings(attr["envNames"]).length;
        return [
          ...fact("Type", convexType(attr)),
          ...fact("Deployment name", readString(attr, "name")),
          ...fact("Reference", readString(attr, "reference")),
          ...fact("Environment variables", count === 0 ? undefined : String(count)),
        ];
      },
      dashboard: ({ attr }) => {
        const name = readString(attr, "name");
        return name
          ? { href: `https://dashboard.convex.dev/d/${encodeURIComponent(name)}`, label: name }
          : undefined;
      },
    },
  ],
  [
    "Convex.Project",
    {
      category: "config",
      summary: ({ attr }) => readString(attr, "slug"),
      facts: ({ attr }) => [
        ...fact("Project name", readString(attr, "name")),
        ...fact("Slug", readString(attr, "slug")),
      ],
    },
  ],
  ["Cloudflare.ApiToken.AccountApiToken", apiToken],
  ["Cloudflare.ApiToken.UserApiToken", apiToken],
  [
    "Cloudflare.Access.Application",
    {
      summary: ({ props }) => accessPolicies(props),
      facts: ({ attr, props }) => [
        ...fact("Application name", readString(attr, "name")),
        ...fact("Application type", readString(attr, "type")),
        ...fact("Policy", accessPolicies(props)),
      ],
    },
  ],
  [
    "Cloudflare.Alerting.CustomAlert",
    {
      summary: ({ props }) => alertTrigger(props),
      facts: ({ attr, props }) => [
        ...fact("Trigger", alertTrigger(props)),
        ...fact("Every", readString(props, "every")),
        ...yesNo("Enabled", attr["enabled"]),
      ],
    },
  ],
  [
    "Cloudflare.Workers.IssueAutomation",
    {
      summary: ({ attr }) => afterOccurrences(attr),
      facts: ({ attr }) => [
        ...fact("Service", readString(attr, "service")),
        ...fact("Trigger", afterOccurrences(attr)),
        ...yesNo("Enabled", attr["enabled"]),
      ],
    },
  ],
  [
    "Cloudflare.Alerting.NotificationPolicy",
    {
      facts: ({ attr }) => [
        ...fact("Alert type", readString(attr, "alertType")),
        ...yesNo("Enabled", attr["enabled"]),
      ],
    },
  ],
  [
    "Cloudflare.Email.Routing",
    {
      summary: ({ attr }) => readString(attr, "name"),
      facts: ({ attr }) => [
        ...fact("Domain", readString(attr, "name")),
        ...fact("Routing status", readString(attr, "status")),
        ...yesNo("Enabled", attr["enabled"]),
      ],
    },
  ],
  [
    "Cloudflare.Email.SendingSubdomain",
    {
      summary: ({ attr }) => readString(attr, "name"),
      facts: ({ attr }) => [
        ...fact("Domain", readString(attr, "name")),
        ...yesNo("Enabled", attr["enabled"]),
        ...fact("DKIM selector", readString(attr, "dkimSelector")),
        ...fact("Return path", readString(attr, "returnPathDomain")),
      ],
    },
  ],
  [
    "Cloudflare.Email.CatchAll",
    {
      summary: ({ attr }) => actionTypes(attr),
      facts: ({ attr }) => [
        ...yesNo("Enabled", attr["enabled"]),
        ...fact("Actions", actionTypes(attr)),
      ],
    },
  ],
  [
    "GitHub.Comment",
    {
      summary: ({ props }) => {
        const repository = gitHubComment(props);
        const issue = props["issueNumber"];
        return repository && typeof issue === "number" ? `${repository}#${issue}` : repository;
      },
      facts: ({ props }) => [
        ...fact("Repository", gitHubComment(props)),
        ...fact(
          "Issue number",
          typeof props["issueNumber"] === "number" ? String(props["issueNumber"]) : undefined,
        ),
      ],
    },
  ],
]);

/** The category of a resource type in the diagram. */
export const resourceCategory = (resourceType: string) =>
  RESOURCES.get(resourceType)?.category ?? resourceTypeUI(resourceType).category;

/** What a type without an entry, or an entry without a field, gives. */
const UNKNOWN = {
  identity: () => undefined,
  addresses: () => [],
  link: () => undefined,
  providerName: () => undefined,
  qualifier: () => undefined,
  schedules: () => [],
  summary: () => undefined,
  parts: () => [],
  facts: () => [],
  dashboard: () => undefined,
} satisfies ResourceSpec;

/** What `RESOURCES` gives of a row, with null where it gives nothing. */
export function readResource(resourceType: string, row: StateFields) {
  const spec = { ...UNKNOWN, ...RESOURCES.get(resourceType) };
  return {
    identity: spec.identity(row) ?? null,
    addresses: spec.addresses(row),
    link: spec.link(row) ?? null,
    providerName: spec.providerName(row) ?? null,
    qualifier: spec.qualifier(row) || null,
    schedules: spec.schedules(row),
    summary: spec.summary(row) || null,
    parts: spec.parts(row),
    facts: spec.facts(row),
    dashboard: spec.dashboard(row) ?? null,
  };
}
