import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as realtime from "@distilled.cloud/cloudflare/unstable/realtime";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { testName } from "../../names.ts";

const { test } = Test.make({ providers: Cloudflare.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const tags = ["provider:cloudflare", "provider:cloudflare:realtimekit", "live"];

// RealtimeKit is beta / entitlement-gated — unentitled accounts get the
// typed `Forbidden` (403) on every call. Probe and no-op when unentitled;
// the App suite pins the typed tag.
const probeEntitlement = Effect.gen(function* () {
  const { accountId } = yield* yield* CloudflareEnvironment;
  return yield* realtime.listKitApps({ accountId }).pipe(
    Effect.as(true),
    Effect.catchTag("Forbidden", () => Effect.succeed(false)),
  );
});

const getMeeting = ({
  accountId,
  appId,
  meetingId,
}: {
  accountId: string;
  appId: string;
  meetingId: string;
}) =>
  realtime.getKitMeeting({ accountId, appId, meetingId }).pipe(
    Effect.retry({
      while: (e) => e._tag === "Forbidden",
      schedule: Schedule.exponential("500 millis"),
      times: 8,
    }),
    Effect.map((res) => res.data!),
  );

// Apps cannot be deleted, so every run adopts the same app. Meetings cannot
// be deleted either, only closed: each test names its meeting, the same on
// every run, so a rerun reopens the meeting its last destroy closed instead
// of leaving another behind.
const APP_NAME = "alchemy-rtk-test-app";
const LIFECYCLE_TITLE = testName("alchemy-rtk-test-meeting-lifecycle");
const SIP_TITLE = testName("alchemy-rtk-test-meeting-sip");
const LIST_TITLE = testName("alchemy-rtk-test-meeting-list");

const deployMeeting = (
  stack: Test.ScratchStack,
  id: string,
  props: Omit<Cloudflare.RealtimeKit.MeetingProps, "appId"> & { title: string },
) =>
  stack.deploy(
    Effect.gen(function* () {
      const app = yield* Cloudflare.RealtimeKit.App("App", { name: APP_NAME });
      return yield* Cloudflare.RealtimeKit.Meeting(id, { appId: app.appId, ...props });
    }),
  );

test.provider(
  "create, update in place, close on destroy, and reuse on redeploy",
  (stack) =>
    Effect.gen(function* () {
      if (!(yield* probeEntitlement)) {
        yield* Effect.logInfo("account is not RealtimeKit-entitled; skipping lifecycle");
        return;
      }
      const { accountId } = yield* yield* CloudflareEnvironment;
      yield* stack.destroy();

      const v1 = yield* deployMeeting(stack, "Room", { title: LIFECYCLE_TITLE });
      expect(v1.meetingId).toBeTruthy();
      expect(v1.accountId).toEqual(accountId);
      expect(v1.title).toEqual(LIFECYCLE_TITLE);
      expect(v1.status).toEqual("ACTIVE");
      expect(v1.sip).toBeUndefined();
      expect(v1.recordOnStart).toBe(false);

      const live = yield* getMeeting(v1);
      expect(live.title).toEqual(v1.title);
      expect(live.status).toEqual("ACTIVE");

      // Unchanged props change nothing on the meeting.
      const noop = yield* deployMeeting(stack, "Room", { title: LIFECYCLE_TITLE });
      expect(noop.updatedAt).toEqual((yield* getMeeting(v1)).updatedAt);

      // In place: settings change, a neighbouring one stays.
      const v2 = yield* deployMeeting(stack, "Room", {
        title: LIFECYCLE_TITLE,
        persistChat: true,
        transcribeOnEnd: true,
        sessionKeepAliveTimeInSecs: 120,
      });
      expect(v2.meetingId).toEqual(v1.meetingId);
      expect(v2.persistChat).toBe(true);
      const updated = yield* getMeeting(v1);
      expect(updated.persistChat).toBe(true);
      expect(updated.transcribeOnEnd).toBe(true);
      expect(updated.sessionKeepAliveTimeInSecs).toEqual(120);
      expect(updated.recordOnStart).toBe(false);
      expect(updated.title).toEqual(v1.title);

      const v3 = yield* deployMeeting(stack, "Room", {
        title: LIFECYCLE_TITLE,
        persistChat: true,
      });
      expect(v3.meetingId).toEqual(v1.meetingId);
      const partial = yield* getMeeting(v1);
      expect(partial.transcribeOnEnd).toBe(false);
      expect(partial.persistChat).toBe(true);
      // Left out, the keep-alive stays what it was.
      expect(partial.sessionKeepAliveTimeInSecs).toEqual(120);

      // No delete API: destroy closes the meeting.
      yield* stack.destroy();
      const closed = yield* getMeeting(v1);
      expect(closed.status).toEqual("INACTIVE");

      // The same declaration reopens it instead of creating another.
      const reopened = yield* deployMeeting(stack, "Room", { title: LIFECYCLE_TITLE });
      expect(reopened.meetingId).toEqual(v1.meetingId);
      expect(reopened.status).toEqual("ACTIVE");
      expect(reopened.persistChat).toBe(false);
      expect((yield* getMeeting(v1)).status).toEqual("ACTIVE");

      yield* stack.destroy();
      expect((yield* getMeeting(v1)).status).toEqual("INACTIVE");
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "phone dial-in turns on and off in place",
  (stack) =>
    Effect.gen(function* () {
      if (!(yield* probeEntitlement)) {
        yield* Effect.logInfo("account is not RealtimeKit-entitled; skipping SIP dial-in");
        return;
      }
      yield* stack.destroy();

      const on = yield* deployMeeting(stack, "PhoneRoom", { title: SIP_TITLE, sip: true });
      expect(on.sip).toBeDefined();
      expect(on.sip!.sipUri).toEqual(`sips:${on.sip!.username}@sip.rtc.live.cloudflare.com`);
      expect(Redacted.value(on.sip!.password)).toBeTruthy();
      const live = yield* getMeeting(on);
      expect(live.sip?.sipUri).toEqual(on.sip!.sipUri);

      // Another change leaves the address and its credentials alone.
      const kept = yield* deployMeeting(stack, "PhoneRoom", {
        title: SIP_TITLE,
        sip: true,
        persistChat: true,
      });
      expect(kept.meetingId).toEqual(on.meetingId);
      expect(kept.sip!.sipUri).toEqual(on.sip!.sipUri);
      expect(Redacted.value(kept.sip!.password)).toEqual(Redacted.value(on.sip!.password));
      expect((yield* getMeeting(on)).persistChat).toBe(true);

      const off = yield* deployMeeting(stack, "PhoneRoom", { title: SIP_TITLE, persistChat: true });
      expect(off.meetingId).toEqual(on.meetingId);
      expect(off.sip).toBeUndefined();
      const without = yield* getMeeting(on);
      expect(without.sip ?? null).toBeNull();
      expect(without.persistChat).toBe(true);

      // Destroy turns dial-in off along with closing the meeting.
      yield* deployMeeting(stack, "PhoneRoom", { title: SIP_TITLE, sip: true });
      yield* stack.destroy();
      const closed = yield* getMeeting(on);
      expect(closed.status).toEqual("INACTIVE");
      expect(closed.sip ?? null).toBeNull();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "list enumerates open meetings only",
  (stack) =>
    Effect.gen(function* () {
      if (!(yield* probeEntitlement)) {
        yield* Effect.logInfo("account is not RealtimeKit-entitled; skipping list");
        return;
      }
      yield* stack.destroy();

      const meeting = yield* deployMeeting(stack, "ListedRoom", { title: LIST_TITLE });
      const provider = yield* Provider.findProvider(Cloudflare.RealtimeKit.Meeting);
      const open = yield* provider.list();
      const found = open.find((m) => m.meetingId === meeting.meetingId);
      expect(found?.title).toEqual(meeting.title);
      expect(found?.appId).toEqual(meeting.appId);

      yield* stack.destroy();
      const after = yield* provider.list();
      expect(after.find((m) => m.meetingId === meeting.meetingId)).toBeUndefined();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider(
  "a missing meeting is the typed RealtimeKitMeetingNotFound",
  () =>
    Effect.gen(function* () {
      if (!(yield* probeEntitlement)) return;
      const { accountId } = yield* yield* CloudflareEnvironment;
      const apps = yield* realtime.listKitApps({ accountId });
      const appId = (apps.data ?? []).find((app) => app?.id)?.id;
      if (!appId) return;
      const missing = { accountId, appId, meetingId: "00000000-0000-4000-8000-000000000000" };
      expect((yield* realtime.getKitMeeting(missing).pipe(Effect.flip))._tag).toEqual(
        "RealtimeKitMeetingNotFound",
      );
      expect(
        (yield* realtime.editKitMeeting({ ...missing, title: "x" }).pipe(Effect.flip))._tag,
      ).toEqual("RealtimeKitMeetingNotFound");
    }).pipe(logLevel),
  { tags, timeout: 60_000 },
);
