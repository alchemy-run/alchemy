import * as realtime from "@distilled.cloud/cloudflare/unstable/realtime";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type * as Redacted from "effect/Redacted";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import type { Providers } from "../Providers.ts";

const TypeId = "Cloudflare.RealtimeKit.Meeting" as const;
type TypeId = typeof TypeId;

export type MeetingProps = {
  /**
   * The RealtimeKit app the meeting belongs to. Changing the app triggers a
   * replacement.
   */
  appId: string;
  /**
   * Title of the meeting. Titles are not unique. If omitted, a unique title
   * is generated from the app, stage, and logical ID. A deploy reuses an
   * existing meeting with this exact title instead of creating another.
   * @default ${app}-${stage}-${id}
   */
  title?: string;
  /**
   * Let people join the meeting by phone (beta). RealtimeKit answers SIP
   * calls to the meeting's `sip.sipUri` and mixes the meeting's audio for
   * each caller. Callers can join an active session but can't start one.
   * Turning it off deletes the address and its credentials; turning it on
   * again creates new ones.
   * @default false
   */
  sip?: boolean;
  /**
   * Start recording as soon as someone joins the meeting.
   * @default false
   */
  recordOnStart?: boolean;
  /**
   * Start livestreaming when the meeting starts.
   * @default false
   */
  liveStreamOnStart?: boolean;
  /**
   * Keep the meeting's chat for a week.
   * @default false
   */
  persistChat?: boolean;
  /**
   * Generate a transcript when the meeting ends.
   * @default false
   */
  transcribeOnEnd?: boolean;
  /**
   * Generate a summary from the transcript when the meeting ends. Requires
   * `transcribeOnEnd`.
   * @default false
   */
  summarizeOnEnd?: boolean;
  /**
   * Seconds a session stays active after the last participant leaves. When
   * omitted, the meeting keeps the value it has.
   */
  sessionKeepAliveTimeInSecs?: number;
};

/**
 * Where a SIP provider dials to reach the meeting.
 */
export type MeetingSip = {
  /**
   * The address to give your SIP provider as the dial destination.
   */
  sipUri: string;
  /**
   * Username for SIP digest authentication.
   */
  username: string;
  /**
   * Password for SIP digest authentication.
   */
  password: Redacted.Redacted<string>;
};

export type MeetingAttributes = {
  /**
   * Server-generated meeting identifier. Clients join the meeting with a
   * participant token created for this id.
   */
  meetingId: string;
  /**
   * The Cloudflare account the meeting belongs to.
   */
  accountId: string;
  /**
   * The RealtimeKit app the meeting belongs to.
   */
  appId: string;
  /**
   * Title of the meeting.
   */
  title: string;
  /**
   * Whether people can join. A destroyed meeting is `INACTIVE`.
   */
  status: "ACTIVE" | "INACTIVE";
  /**
   * The meeting's SIP dial-in address and credentials, when `sip` is on.
   */
  sip: MeetingSip | undefined;
  /**
   * Whether recording starts as soon as someone joins.
   */
  recordOnStart: boolean;
  /**
   * Whether livestreaming starts when the meeting starts.
   */
  liveStreamOnStart: boolean;
  /**
   * Whether the meeting's chat is kept for a week.
   */
  persistChat: boolean;
  /**
   * Whether a transcript is generated when the meeting ends.
   */
  transcribeOnEnd: boolean;
  /**
   * Whether a summary is generated when the meeting ends.
   */
  summarizeOnEnd: boolean;
  /**
   * When the meeting was created.
   */
  createdAt: string;
  /**
   * When the meeting was last modified.
   */
  updatedAt: string;
};

export type Meeting = Resource<TypeId, MeetingProps, MeetingAttributes, never, Providers>;

/**
 * A Cloudflare RealtimeKit meeting: a room that participants join, again
 * and again, for live audio and video sessions.
 *
 * Every setting is mutable in place; only moving the meeting to another app
 * forces a replacement. RealtimeKit has no API to delete a meeting, so
 * destroying one makes it `INACTIVE` (nobody can join) and turns its phone
 * dial-in off; the closed meeting stays in the app. Give a meeting you
 * destroy and redeploy an explicit `title`: deploying that title again in
 * the same app reopens the closed meeting, where a generated title creates
 * a new one each time.
 *
 * ### Creating a Meeting
 * **Example:** Meeting with a generated title
 * ```typescript
 * const app = yield* Cloudflare.RealtimeKit.App("Meetings", {});
 *
 * const room = yield* Cloudflare.RealtimeKit.Meeting("SupportRoom", {
 *   appId: app.appId,
 * });
 * ```
 *
 * **Example:** Record and transcribe every session
 * ```typescript
 * const room = yield* Cloudflare.RealtimeKit.Meeting("Standup", {
 *   appId: app.appId,
 *   title: "Daily standup",
 *   recordOnStart: true,
 *   transcribeOnEnd: true,
 *   summarizeOnEnd: true,
 * });
 * ```
 *
 * ### Phone Dial-in
 * **Example:** Let people join by phone
 * ```typescript
 * const room = yield* Cloudflare.RealtimeKit.Meeting("SupportRoom", {
 *   appId: app.appId,
 *   sip: true,
 * });
 *
 * // Route a phone number from your SIP provider (Twilio, Telnyx) to
 * // `sipUri`, with `username` / `password` for SIP digest authentication.
 * const sipUri = room.sip.sipUri;
 * const username = room.sip.username;
 * const password = room.sip.password; // Redacted<string>
 * ```
 *
 * @see https://developers.cloudflare.com/realtime/realtimekit/sip-dial-in/
 *
 * @resource
 * @product Realtime Kit
 * @category Media
 */
export const Meeting = Resource<Meeting>(TypeId);

/**
 * Returns true if the given value is a Meeting resource.
 */
export const isMeeting = (value: unknown): value is Meeting =>
  Predicate.hasProperty(value, "Type") && value.Type === TypeId;

export const MeetingProvider = () =>
  Provider.succeed(Meeting, {
    stables: ["meetingId", "accountId", "appId", "createdAt"],
    diff: Effect.fn(function* ({ news, output }) {
      if (!isResolved(news)) return undefined;
      const { accountId } = yield* yield* CloudflareEnvironment;
      if ((output?.accountId ?? accountId) !== accountId) {
        return { action: "replace" } as const;
      }
      // The app is a path parameter: a meeting cannot move between apps.
      if (output !== undefined && output.appId !== news.appId) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),
    read: Effect.fn(function* ({ id, olds, output }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const acct = output?.accountId ?? accountId;
      const appId = output?.appId ?? olds?.appId;
      if (appId === undefined) return undefined;
      if (output?.meetingId) {
        const observed = yield* getMeeting(acct, appId, output.meetingId);
        return observed ? toAttributes(observed, acct, appId) : undefined;
      }
      // Cold read — recover from lost state by the deterministic title.
      // Meetings can't be deleted, so adopting beats piling up duplicates.
      const title = yield* createTitle(id, olds?.title);
      const match = yield* findByTitle(acct, appId, title);
      return match ? toAttributes(match, acct, appId) : undefined;
    }),
    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const appId = news.appId;
      const title = yield* createTitle(id, news.title);
      const desired = {
        title,
        enableSip: news.sip ?? false,
        recordOnStart: news.recordOnStart ?? false,
        liveStreamOnStart: news.liveStreamOnStart ?? false,
        persistChat: news.persistChat ?? false,
        transcribeOnEnd: news.transcribeOnEnd ?? false,
        summarizeOnEnd: news.summarizeOnEnd ?? false,
      };

      // Observe — the id cached on `output` is a hint. Without it, or when
      // it is gone, a meeting with our title is the one a destroy left
      // behind `INACTIVE`: reuse it.
      const observed =
        (output?.meetingId ? yield* getMeeting(accountId, appId, output.meetingId) : undefined) ??
        (yield* findByTitle(accountId, appId, title));

      if (!observed) {
        // Ensure — titles are not unique, so there is no AlreadyExists race.
        const created = yield* realtime.createKitMeeting({
          accountId,
          appId,
          ...desired,
          sessionKeepAliveTimeInSecs: news.sessionKeepAliveTimeInSecs,
        });
        if (!created.data) {
          return yield* Effect.die(new Error("RealtimeKit created a meeting without returning it"));
        }
        return toAttributes(created.data, accountId, appId);
      }

      // Sync — send only what differs from the observed meeting.
      const delta = {
        ...(observed.title !== title ? { title } : {}),
        ...(observed.status !== "ACTIVE" ? { status: "ACTIVE" as const } : {}),
        ...((observed.sip != null) !== desired.enableSip ? { enableSip: desired.enableSip } : {}),
        ...((observed.recordOnStart ?? false) !== desired.recordOnStart
          ? { recordOnStart: desired.recordOnStart }
          : {}),
        ...((observed.liveStreamOnStart ?? false) !== desired.liveStreamOnStart
          ? { liveStreamOnStart: desired.liveStreamOnStart }
          : {}),
        ...((observed.persistChat ?? false) !== desired.persistChat
          ? { persistChat: desired.persistChat }
          : {}),
        ...((observed.transcribeOnEnd ?? false) !== desired.transcribeOnEnd
          ? { transcribeOnEnd: desired.transcribeOnEnd }
          : {}),
        ...((observed.summarizeOnEnd ?? false) !== desired.summarizeOnEnd
          ? { summarizeOnEnd: desired.summarizeOnEnd }
          : {}),
        ...(news.sessionKeepAliveTimeInSecs !== undefined &&
        observed.sessionKeepAliveTimeInSecs !== news.sessionKeepAliveTimeInSecs
          ? { sessionKeepAliveTimeInSecs: news.sessionKeepAliveTimeInSecs }
          : {}),
      };
      if (Object.keys(delta).length === 0) return toAttributes(observed, accountId, appId);
      const updated = yield* realtime.editKitMeeting({
        accountId,
        appId,
        meetingId: observed.id,
        ...delta,
      });
      return toAttributes(updated.data ?? observed, accountId, appId);
    }),
    delete: Effect.fn(function* ({ output }) {
      // RealtimeKit has no API to delete a meeting. Close it instead: nobody
      // can join an INACTIVE meeting, and its SIP address is deleted.
      yield* realtime
        .editKitMeeting({
          accountId: output.accountId,
          appId: output.appId,
          meetingId: output.meetingId,
          status: "INACTIVE",
          enableSip: false,
        })
        .pipe(Effect.catchTag("RealtimeKitMeetingNotFound", () => Effect.void));
    }),
    // Meetings are keyed by app with no account-wide listing: enumerate the
    // apps, then each app's ACTIVE meetings. A destroyed meeting is INACTIVE
    // forever, so it is not listed. An account without RealtimeKit answers
    // `Forbidden` and has no meetings.
    list: Effect.fn(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const appIds = yield* realtime.listKitApps({ accountId }).pipe(
        Effect.map((apps) =>
          (apps.data ?? [])
            .map((app) => app?.id)
            .filter((id): id is string => typeof id === "string"),
        ),
        Effect.catchTag("Forbidden", () => Effect.succeed([] as string[])),
      );
      const perApp = yield* Effect.forEach(
        appIds,
        (appId) =>
          listMeetings(accountId, appId, { status: "ACTIVE" }).pipe(
            Effect.map((meetings) =>
              meetings.map((meeting) => toAttributes(meeting, accountId, appId)),
            ),
          ),
        { concurrency: 10 },
      );
      return perApp.flat();
    }),
  });

type ObservedMeeting =
  | realtime.GetKitMeetingResponseData
  | realtime.ListKitMeetingsResponse["data"][number];

const LIST_PER_PAGE = 100;

/** Every meeting of an app that matches the filter, across all pages. */
const listMeetings = (
  accountId: string,
  appId: string,
  filter: { search?: string; status?: "ACTIVE" | "INACTIVE" },
) =>
  Effect.gen(function* () {
    const page = (pageNo: number) =>
      realtime.listKitMeetings({ accountId, appId, pageNo, perPage: LIST_PER_PAGE, ...filter });
    const first = yield* page(1);
    const pages = Math.ceil((first.paging.totalCount ?? first.data.length) / LIST_PER_PAGE);
    if (pages <= 1) return [...first.data];
    const rest = yield* Effect.forEach(
      Array.from({ length: pages - 1 }, (_, i) => i + 2),
      (pageNo) => page(pageNo).pipe(Effect.map((res) => res.data)),
      { concurrency: 10 },
    );
    return [...first.data, ...rest.flat()];
  });

/** Read a meeting by id, mapping "gone" (`RealtimeKitMeetingNotFound`) to `undefined`. */
const getMeeting = (accountId: string, appId: string, meetingId: string) =>
  realtime.getKitMeeting({ accountId, appId, meetingId }).pipe(
    Effect.map((res) => res.data ?? undefined),
    Effect.catchTag("RealtimeKitMeetingNotFound", () => Effect.undefined),
  );

/**
 * Find a meeting by exact title: `search` matches substrings, so filter.
 * If several meetings carry the title, pick the oldest for determinism.
 */
const findByTitle = (accountId: string, appId: string, title: string) =>
  listMeetings(accountId, appId, { search: title }).pipe(
    Effect.map((meetings) =>
      meetings
        .filter((meeting) => meeting.title === title)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .at(0),
    ),
  );

const createTitle = (id: string, title: string | undefined) =>
  Effect.gen(function* () {
    return title ?? (yield* createPhysicalName({ id, lowercase: true }));
  });

const toAttributes = (
  meeting: ObservedMeeting,
  accountId: string,
  appId: string,
): MeetingAttributes => ({
  meetingId: meeting.id,
  accountId,
  appId,
  title: meeting.title ?? "",
  status: meeting.status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
  sip: meeting.sip
    ? {
        sipUri: meeting.sip.sipUri,
        username: meeting.sip.username,
        password: meeting.sip.password,
      }
    : undefined,
  recordOnStart: meeting.recordOnStart ?? false,
  liveStreamOnStart: meeting.liveStreamOnStart ?? false,
  persistChat: meeting.persistChat ?? false,
  transcribeOnEnd: meeting.transcribeOnEnd ?? false,
  summarizeOnEnd: meeting.summarizeOnEnd ?? false,
  createdAt: meeting.createdAt,
  updatedAt: meeting.updatedAt,
});
