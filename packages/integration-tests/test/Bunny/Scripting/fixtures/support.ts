import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

export const tags = ["provider:bunny", "provider:bunny:scripting", "live"];

export class NotServedYet extends Data.TaggedError("NotServedYet")<{
  readonly url: string;
  readonly status: number;
  readonly body: string;
}> {
  override get message() {
    return `${this.url} answered ${this.status}: ${this.body}`;
  }
}

/**
 * GET `url` as JSON until `accept` holds: a new release, variable or secret
 * takes a few seconds to reach every edge node.
 */
export const getJsonUntil = <A>(url: string, accept: (body: A) => boolean) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(url);
    const text = yield* response.text;
    if (response.status !== 200) {
      return yield* new NotServedYet({ url, status: response.status, body: text.slice(0, 200) });
    }
    const body = yield* Effect.try({
      try: () => JSON.parse(text) as A,
      catch: () => new NotServedYet({ url, status: response.status, body: text.slice(0, 200) }),
    });
    if (!accept(body)) {
      return yield* new NotServedYet({ url, status: response.status, body: text.slice(0, 200) });
    }
    return body;
  }).pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }));

/**
 * GET `url` until its response carries `header` with `value`: a new pull
 * zone, and a script attached to one, take a few seconds to reach the edge.
 */
export const getHeaderUntil = (url: string, header: string, value: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(url);
    const found = response.headers[header];
    if (found !== value) {
      return yield* new NotServedYet({
        url,
        status: response.status,
        body: `${header}: ${found ?? "(not set)"}`,
      });
    }
    return found;
  }).pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }));

export const sha256Hex = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((bytes) =>
      Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

export const scriptStatus = (id: number) =>
  scripting.getEdgeScript({ id }).pipe(
    Effect.map((script) => (script.Deleted === true ? ("gone" as const) : ("found" as const))),
    Effect.catchTag("EdgeScriptNotFound", () => Effect.succeed("gone" as const)),
  );

export const waitUntilScriptGone = (id: number) =>
  scriptStatus(id).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

// Echoes the variable and the digest of the secret the Variable and Secret
// suites set on it.
const PARENT_CODE = `
Bunny.v1.serve(async () => {
  const token = process.env.TOKEN;
  const bytes = token
    ? await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))
    : undefined;
  return Response.json(
    {
      greeting: process.env.GREETING ?? null,
      salutation: process.env.SALUTATION ?? null,
      tokenDigest: bytes
        ? Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")
        : null,
    },
    { headers: { "cache-control": "no-store" } },
  );
});
`;

export interface ParentScript {
  readonly scriptId: number;
  readonly url: string;
}

/**
 * A script no stack manages, for the suites of resources that attach to
 * one: created through the SDK under a fixed name per stage, and deleted
 * when the scope closes. A copy left by an interrupted run is removed first.
 */
export const parentScript = (name: string) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const leftovers = yield* scripting.listEdgeScripts
        .items({ search: name })
        .pipe(Stream.runCollect);
      for (const script of leftovers) {
        if (script.Name === name && script.Id !== undefined) {
          yield* scripting.deleteEdgeScript({ id: script.Id, deleteLinkedPullZones: true });
        }
      }
      const script = yield* scripting.addEdgeScript({
        Name: name,
        ScriptType: 1,
        CreateLinkedPullZone: true,
        Code: PARENT_CODE,
      });
      if (script.Id === undefined || !script.DefaultHostname) {
        return yield* Effect.die(new Error(`parent script "${name}" has no id or hostname`));
      }
      yield* scripting.publishEdgeScriptRelease({ id: script.Id });
      return { scriptId: script.Id, url: script.DefaultHostname } satisfies ParentScript;
    }),
    (parent) =>
      scripting
        .deleteEdgeScript({ id: parent.scriptId, deleteLinkedPullZones: true })
        .pipe(Effect.ignore),
  );

/**
 * Publish the parent's code again. A variable or secret set on a script
 * reaches its running copies within about a minute; a release applies it at
 * once, and the parent is the test's to release.
 */
export const releaseParent = (parent: ParentScript) =>
  scripting.publishEdgeScriptRelease({ id: parent.scriptId });

/** A script name for this test and stage: the same on every run. */
export const stageName = (stage: string, suffix: string) =>
  `alchemy-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${suffix}`;
