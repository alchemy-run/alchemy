import React, { useEffect, useState } from "react";
import * as K from "./code.ts";
import { Layers, type Slide } from "./slides-v2.tsx";
import { CLOUD, Diff, keep, LEGEND, NOTE, SWAP, WALL } from "./slides-v3.tsx";
import { Reveal, reveal, useSteps } from "./step.tsx";
import { brand, hand, mono, serif, tone, type Tone } from "./theme.ts";
import { C, Code, Col, type Mark, Statement, type Tint } from "./ui.tsx";

export type { Slide } from "./slides-v2.tsx";

/**
 * Deck v4: from a wall of sticky notes to a running system. It opens in the
 * room where the business and the engineers talk past each other, turns what
 * they say into a model, and only then goes down to the infrastructure under
 * it. AI is shown as the top of the stack, and left for another talk.
 * Slide bodies that didn't change come from slides-v2.tsx and slides-v3.tsx.
 */

const ROOM = "The room";
const DOMAIN = "Domain";
const INFRA = "Infrastructure";

/** One sticky note. */
const Sticky: React.FC<{
  kind: keyof typeof NOTE;
  children: React.ReactNode;
  w?: number;
  h?: number;
  size?: number;
  tilt?: number;
}> = ({ kind, children, w = 250, h = 210, size = 42, tilt = 0 }) => (
  <div
    style={{
      width: w,
      height: h,
      flexShrink: 0,
      boxSizing: "border-box",
      padding: 20,
      background: NOTE[kind],
      color: "#1c1814",
      fontFamily: hand,
      fontSize: size,
      lineHeight: 1.1,
      transform: `rotate(${tilt}deg)`,
      boxShadow: "0 10px 24px rgba(0,0,0,0.45)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      textAlign: "center",
    }}
  >
    {children}
  </div>
);

/** The code colour that goes with each kind of note. */
const INK: Record<keyof typeof NOTE, Tone> = {
  command: "runtime",
  aggregate: "construct",
  event: "domain",
  policy: "ai",
  view: "good",
  rejection: "bad",
};

type Pin = {
  /** The code the note belongs to. */
  find: string;
  kind: keyof typeof NOTE;
  /** What's written on the note. */
  text: string;
  /** A few words beside it. */
  say?: string;
};

/**
 * Code with the sticky notes it came from stuck onto its right edge, each beside
 * its line. The notes are the ones on the wall, so the colours carry over.
 */
const Noted: React.FC<{
  code: string;
  size: number;
  pins: Pin[];
  tints?: Tint[];
  marks?: Mark[];
  w?: number;
  h?: number;
  /** The step its first note is stuck on; the rest follow, one a step. */
  from?: number;
}> = ({ code, size, pins, tints, marks = [], w = 200, h = 150, from = 1 }) => {
  const step = useSteps(from + pins.length - 1);
  const lh = Math.round(size * 1.55);
  const lines = code.split("\n");
  const at = (find: string) => 25 + lh * lines.findIndex((l) => l.includes(find)) + lh / 2;
  const ys = pins.map((p) => at(p.find));
  // Each note sits on its line, pushed down when the one above is in the way.
  const tops: number[] = [];
  for (const y of ys) tops.push(Math.max(y - h / 2, (tops.at(-1) ?? -Infinity) + h + 12));
  // Then the stack is moved back up so it's centred on the lines it belongs to.
  const drift = tops.reduce((sum, t, i) => sum + (t + h / 2 - ys[i]!), 0) / tops.length;
  const placed = tops.map((t) => t - drift);
  const cw = size * 0.6;
  const codeW = Math.max(...lines.map((l) => l.length)) * cw + 64;
  // Stuck on by hand: no two at quite the same angle, or quite in line.
  const TILT = [-4, 3, -2, 5, -3];
  const NUDGE = [0, 14, -8, 10, -4];
  const lefts = pins.map((p, i) => {
    const text = lines.find((l) => l.includes(p.find))!;
    // Over the edge of the snippet, but never over the words on its own line.
    return Math.max(codeW - 64, 32 + text.length * cw + 28) + NUDGE[i % NUDGE.length]!;
  });
  const edge = Math.max(...lefts) + w;
  const room = 1728 - edge - 30;
  return (
    <div style={{ position: "relative", width: edge + Math.max(room, 0) + 30, flexShrink: 0 }}>
      <Code
        code={code}
        size={size}
        labelWidth={0}
        tints={tints}
        marks={[...pins.map((p, i) => ({ find: p.find, t: INK[p.kind], at: from + i })), ...marks]}
      />
      {pins.map((p, i) => (
        <React.Fragment key={p.find}>
          <div
            style={{
              position: "absolute",
              left: lefts[i],
              top: placed[i],
              ...reveal(step >= from + i, "slap"),
            }}
          >
            <Sticky
              kind={p.kind}
              w={w}
              h={h}
              size={p.text.length > 22 ? 28 : 34}
              tilt={TILT[i % TILT.length]}
            >
              {p.text}
            </Sticky>
          </div>
          {p.say && room >= 200 ? (
            <div
              style={{
                position: "absolute",
                left: edge + 30,
                top: placed[i]!,
                height: h,
                width: room,
                display: "flex",
                alignItems: "center",
                fontFamily: hand,
                fontSize: 36,
                lineHeight: 1.05,
                color: NOTE[p.kind],
                ...reveal(step >= from + i, "left"),
              }}
            >
              {p.say}
            </div>
          ) : null}
        </React.Fragment>
      ))}
    </div>
  );
};

/** What was said in the meeting, and by which side of the table. */
const SAID: { who: "business" | "engineers"; text: string }[] = [
  { who: "business", text: "When a customer takes out more than they have, refuse it." },
  { who: "engineers", text: "Is that a row lock, or optimistic concurrency?" },
  { who: "business", text: "…and tell them what their balance is." },
  { who: "engineers", text: "Which database are we even on? We'll need a queue for that." },
  { who: "business", text: "I just want it to work this way." },
];

/** Two sides of the table, and the workshop that sits between them. */
const SIDES: {
  who: string;
  hue: string;
  words: string[];
  mono?: boolean;
  /** A character for each side, drawn on Lucide's 24-unit grid. */
  icon: React.ReactNode;
}[] = [
  {
    who: "the business",
    hue: tone.domain,
    words: ["customers", "withdrawals", "fraud", "refunds"],
    icon: (
      <>
        {/* A person in a tie. */}
        <circle cx="12" cy="7" r="4" />
        <path d="M4 22v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" />
        <path d="M12 15l-1.4 2.2L12 22l1.4-4.8Z" />
      </>
    ),
  },
  {
    who: "the engineers",
    hue: tone.runtime,
    words: ["row locks", "queues", "databases", "retries"],
    mono: true,
    icon: (
      <>
        {/* A person in headphones. */}
        <circle cx="12" cy="8" r="4" />
        <path d="M6.5 9V8a5.5 5.5 0 0 1 11 0v1" />
        <rect x="5" y="8" width="2.6" height="4" rx="1.2" />
        <rect x="16.4" y="8" width="2.6" height="4" rx="1.2" />
        <path d="M4 22v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" />
      </>
    ),
  },
];
/** `alone`: the two sides only, one a step, before anything joins them. */
const Bridge: React.FC<{ alone?: boolean }> = ({ alone }) => {
  const step = useSteps(2);
  const side = (s: (typeof SIDES)[number]) => (
    <div
      style={{
        width: 440,
        // Both sides the same height, whatever their words.
        height: 360,
        position: "relative",
        padding: "30px 38px 36px",
        boxSizing: "border-box",
        borderRadius: 18,
        border: `2px solid ${s.hue}`,
        background: `color-mix(in srgb, ${s.hue} 10%, ${brand.bg})`,
      }}
    >
      <div
        style={{
          fontSize: 24,
          letterSpacing: 3,
          textTransform: "uppercase",
          fontWeight: 600,
          color: s.hue,
          marginBottom: 18,
        }}
      >
        {s.who}
      </div>
      {/* The character, large, in the box's free corner. */}
      <svg
        width={130}
        height={130}
        viewBox="0 0 24 24"
        fill="none"
        stroke={s.hue}
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ position: "absolute", right: 30, bottom: 34 }}
      >
        {s.icon}
      </svg>
      {s.words.map((w) => (
        <div
          key={w}
          style={{
            fontSize: s.mono ? 32 : 38,
            fontFamily: s.mono ? mono : undefined,
            lineHeight: 1.5,
            color: brand.fg,
          }}
        >
          {w}
        </div>
      ))}
    </div>
  );
  const MINI: [keyof typeof NOTE, number, number, number][] = [
    ["command", 0, 40, -3],
    ["aggregate", 112, 20, 2],
    ["event", 224, 44, -2],
    ["view", 336, 0, 3],
    ["policy", 336, 110, -2],
  ];
  // The line that doesn't get through: where Event Storming will go.
  const crossed = (on: boolean) => (
    <div style={{ position: "absolute", inset: 0, ...reveal(on, "fade") }}>
      <svg width={1640} height={560} style={{ position: "absolute", inset: 0 }}>
        <line
          x1={450}
          y1={290}
          x2={1190}
          y2={290}
          stroke={tone.bad}
          strokeWidth={4}
          strokeDasharray="14 12"
        />
        <circle cx={820} cy={290} r={62} fill={brand.bg} stroke={tone.bad} strokeWidth={5} />
        <path
          d="M 790 260 L 850 320 M 850 260 L 790 320"
          stroke={tone.bad}
          strokeWidth={10}
          strokeLinecap="round"
        />
      </svg>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 470,
          textAlign: "center",
          fontFamily: hand,
          fontSize: 50,
          color: tone.bad,
        }}
      >
        different concerns, different words
      </div>
    </div>
  );
  return (
    <div style={{ position: "relative", width: 1640, height: 560 }}>
      <div style={{ position: "absolute", left: 0, top: 70 }}>{side(SIDES[0]!)}</div>
      <div
        style={{
          position: "absolute",
          right: 0,
          top: 70,
          ...(alone ? reveal(step >= 1, "right") : {}),
        }}
      >
        {side(SIDES[1]!)}
      </div>
      {alone ? (
        crossed(step >= 2)
      ) : (
        <>
          {/* It starts where the slide before ended, then Event Storming takes the cross's place. */}
          {crossed(step < 1)}
          <svg
            width={1640}
            height={560}
            style={{ position: "absolute", inset: 0, ...reveal(step >= 1, "fade") }}
          >
            {[
              [450, 600, tone.domain],
              [1190, 1040, tone.runtime],
            ].map(([x1, x2, hue]) => (
              <line
                key={String(x1)}
                x1={x1}
                y1={290}
                x2={x2}
                y2={290}
                stroke={String(hue)}
                strokeWidth={4}
                strokeDasharray="12 10"
              />
            ))}
          </svg>
          <div
            style={{
              position: "absolute",
              left: 600,
              top: 150,
              width: 440,
              ...reveal(step >= 1, "rise"),
            }}
          >
            <div style={{ position: "relative", height: 230, marginLeft: 6 }}>
              {MINI.map(([kind, x, y, tilt]) => (
                <div key={kind} style={{ position: "absolute", left: x, top: y }}>
                  <Sticky kind={kind} w={92} h={92} tilt={tilt}>
                    {" "}
                  </Sticky>
                </div>
              ))}
            </div>
            <div
              style={{
                fontFamily: serif,
                fontSize: 50,
                fontWeight: 600,
                textAlign: "center",
                marginTop: 8,
              }}
            >
              Event Storming
            </div>
          </div>
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: 480,
              textAlign: "center",
              fontFamily: hand,
              fontSize: 50,
              color: tone.construct,
              ...reveal(step >= 2, "fade"),
            }}
          >
            one language both sides can speak
          </div>
        </>
      )}
    </div>
  );
};

const Bubble: React.FC<{ who: "business" | "engineers"; children: React.ReactNode }> = ({
  who,
  children,
}) => {
  const right = who === "engineers";
  const hue = right ? tone.runtime : tone.domain;
  return (
    <div style={{ display: "flex", justifyContent: right ? "flex-end" : "flex-start" }}>
      <div
        style={{
          maxWidth: 1060,
          padding: "20px 34px",
          fontSize: 38,
          lineHeight: 1.25,
          borderRadius: 28,
          borderBottomLeftRadius: right ? 28 : 4,
          borderBottomRightRadius: right ? 4 : 28,
          border: `2px solid ${hue}`,
          background: `color-mix(in srgb, ${hue} 14%, ${brand.bg})`,
          fontFamily: right ? mono : undefined,
          ...(right ? { fontSize: 31 } : {}),
        }}
      >
        {children}
      </div>
    </div>
  );
};

/** The sentence everyone in the room can say, and the note each part becomes. */
const SENTENCE: {
  word: string;
  rest: string;
  kind: keyof typeof NOTE;
  note: string;
  what: string;
}[] = [
  {
    word: "Given",
    rest: "an account with 50 in it,",
    kind: "aggregate",
    note: "Account",
    what: "the state it's in",
  },
  {
    word: "when",
    rest: "the customer withdraws 80,",
    kind: "command",
    note: "Withdraw money",
    what: "what is asked for",
  },
  {
    word: "then",
    rest: "it's refused: they only have 50.",
    kind: "rejection",
    note: "Insufficient funds",
    what: "what comes of it",
  },
];

/** A sentence the business says, a line at a time, each with the note it becomes. */
const Sentence: React.FC<{ rows: typeof SENTENCE }> = ({ rows }) => (
  <Col gap={34}>
    {rows.map((s, i) => (
      <div key={s.word} style={{ display: "flex", alignItems: "center", width: 1640 }}>
        <Reveal
          at={i}
          style={{
            flex: 1,
            fontFamily: serif,
            fontSize: 54,
            fontWeight: 600,
            whiteSpace: "nowrap",
          }}
        >
          <span style={{ color: NOTE[s.kind] }}>{s.word}</span> {s.rest}
        </Reveal>
        <Reveal at={i} how="fade">
          <svg width={110} height={20}>
            <line x1={0} y1={10} x2={110} y2={10} stroke={NOTE[s.kind]} strokeWidth={3} />
          </svg>
        </Reveal>
        <Reveal at={i} how="slap">
          <Sticky kind={s.kind} w={230} h={170} size={38} tilt={s.kind === "command" ? 1.5 : -1.5}>
            {s.note}
          </Sticky>
        </Reveal>
        <Reveal
          at={i}
          how="left"
          style={{ width: 250, marginLeft: 28, fontSize: 28, color: brand.fgMuted }}
        >
          {s.what}
        </Reveal>
      </div>
    ))}
  </Col>
);

/** The policy's sentence: something happened, so do something. */
const WHENEVER: typeof SENTENCE = [
  {
    word: "Whenever",
    rest: "daily outflow is exceeded,",
    kind: "event",
    note: "Daily outflow exceeded",
    what: "something happened",
  },
  {
    word: "then",
    rest: "review it for fraud,",
    kind: "policy",
    note: "Fraud review",
    what: "a policy reacts",
  },
  {
    word: "and",
    rest: "if it's risky, freeze the account.",
    kind: "command",
    note: "Freeze account",
    what: "by sending a command",
  },
];

/** Who says what should happen, and who builds it: before, and now. */
const Seat: React.FC<{ name: string; you?: boolean }> = ({ name, you }) => (
  <div
    style={{
      width: 520,
      height: 150,
      boxSizing: "border-box",
      borderRadius: 18,
      border: `3px solid ${you ? tone.construct : brand.border}`,
      background: you ? `color-mix(in srgb, ${tone.construct} 16%, ${brand.bg})` : brand.bgElevated,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      fontFamily: serif,
      fontSize: 60,
      fontWeight: 600,
      color: you ? tone.construct : brand.fgMuted,
    }}
  >
    {name}
  </div>
);
const Inverted: React.FC = () => {
  const COL = [260, 1000];
  const ROW = [90, 400];
  // Before; then you move down and across; then the agent takes your old seat.
  const step = useSteps(2);
  return (
    <div style={{ position: "relative", width: 1560, height: 590 }}>
      {["says what should happen", "builds it"].map((role, c) => (
        <div
          key={role}
          style={{
            position: "absolute",
            left: COL[c],
            top: 0,
            width: 520,
            textAlign: "center",
            fontSize: 26,
            letterSpacing: 3,
            textTransform: "uppercase",
            fontWeight: 600,
            color: brand.fgMuted,
          }}
        >
          {role}
        </div>
      ))}
      {["before", "now"].map((when, r) => (
        <div
          key={when}
          style={{
            position: "absolute",
            left: 0,
            top: ROW[r]! + 44,
            fontFamily: serif,
            fontSize: 50,
            fontWeight: 600,
            color: r ? brand.fg : brand.fgDim,
            ...reveal(step >= r, "fade"),
          }}
        >
          {when}
        </div>
      ))}
      <svg width={1560} height={590} style={{ position: "absolute", inset: 0 }}>
        <defs>
          <marker id="head" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto">
            <path d="M0,0 L10,5 L0,10 z" fill={tone.construct} />
          </marker>
          <marker id="dim" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto">
            <path d="M0,0 L10,5 L0,10 z" fill={brand.fgDim} />
          </marker>
        </defs>
        {ROW.map((y, r) => (
          <line
            key={y}
            style={reveal(step >= 2 * r, "fade")}
            x1={COL[0]! + 540}
            y1={y + 75}
            x2={COL[1]! - 22}
            y2={y + 75}
            stroke={brand.fgDim}
            strokeWidth={3}
            markerEnd="url(#dim)"
          />
        ))}
        {/* You change seats. */}
        <line
          style={reveal(step >= 1, "fade")}
          x1={COL[1]! + 150}
          y1={ROW[0]! + 160}
          x2={COL[0]! + 400}
          y2={ROW[1]! - 14}
          stroke={tone.construct}
          strokeWidth={4}
          strokeDasharray="12 10"
          markerEnd="url(#head)"
        />
      </svg>
      <div style={{ position: "absolute", left: COL[0], top: ROW[0] }}>
        <Seat name="The business" />
      </div>
      <div style={{ position: "absolute", left: COL[1], top: ROW[0] }}>
        <Seat name="You" you />
      </div>
      <div style={{ position: "absolute", left: COL[0], top: ROW[1], ...reveal(step >= 1) }}>
        <Seat name="You" you />
      </div>
      <div style={{ position: "absolute", left: COL[1], top: ROW[1], ...reveal(step >= 2) }}>
        <Seat name="An agent" />
      </div>
      <div
        style={{
          position: "absolute",
          left: COL[1]! - 40,
          top: ROW[0]! + 215,
          fontFamily: hand,
          fontSize: 46,
          color: tone.construct,
          ...reveal(step >= 1, "fade"),
        }}
      >
        you changed seats
      </div>
    </div>
  );
};

/** Where a Vault keeps each subject's key. Layers from domain/crypto-shredding.mdx. */
const KEYS: typeof SWAP = [
  ["", "const Sealing = Domain.VaultLive.pipe("],
  ["", "  Layer.provide(Layer.merge("],
  ["-", "    Domain.MemoryKeyStore, Domain.NoKeyWrap,", "in memory, for tests"],
  ["+", "    DomainAWS.DynamoKeyStore(Keys), DomainAWS.KmsKeyWrap(RootKey),", "DynamoDB and KMS"],
  [
    "+",
    "    DomainGCP.FirestoreKeyStore(Keys), DomainGCP.KmsKeyWrap(RootKey),",
    "Firestore and Cloud KMS",
  ],
  ["+", "    Domain.HostKeyStore, DomainCloudflare.SecretKeyWrap(RootKey),", "Cloudflare"],
  ["+", "    SqlKeyStore(), Domain.RootKeyWrap(rootKey),", "Postgres"],
  ["", "  )),"],
  ["", ");"],
];

/** The report, with what to notice written beside the two lines that matter. */
const BROKEN_NOTES: Record<number, [string, "bad" | "good"]> = {
  1: ["the shortest sequence that breaks it", "bad"],
  7: ["a regression test, written for you", "good"],
};
const Report: React.FC = () => {
  // What broke, a word about it, then the story it wrote, and a word about that.
  const step = useSteps(3);
  return (
    <div
      style={{
        fontFamily: mono,
        fontSize: 25,
        lineHeight: 1.62,
        padding: "30px 44px",
        width: 1640,
        boxSizing: "border-box",
        background: brand.bgElevated,
        border: `1px solid ${brand.border}`,
        borderRadius: 14,
        whiteSpace: "pre",
      }}
    >
      {K.BROKEN.map((line, i) => {
        const note = BROKEN_NOTES[i];
        return (
          <div
            key={i}
            style={{
              minHeight: "1.62em",
              color: i >= 7 ? tone.good : brand.fg,
              ...reveal(step >= (i >= 5 ? 2 : 0), "fade"),
            }}
          >
            {i === 0 ? <C t="bad">{line}</C> : i === 5 ? <C t="muted">{line}</C> : line}
            {note ? (
              <span
                style={{
                  fontFamily: hand,
                  fontSize: 40,
                  lineHeight: 1,
                  marginLeft: 32,
                  color: tone[note[1]],
                  display: "inline-block",
                  ...reveal(step >= (i >= 5 ? 3 : 1), "left"),
                }}
              >
                ← {note[0]}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

/** Code, and what the framework writes for you from it, joined to the lines it comes from. */
const Derived: React.FC<{
  code: string;
  size: number;
  cards: { find: string; also?: string; title: string; t: Tone; lines: [string, string][] }[];
  /** A remark under the cards, on its own step. */
  note?: string;
  /** How wide the cards are. */
  cardWidth?: number;
  /** A snippet kept above the code, where the slide before had it. */
  above?: string;
  tints?: Tint[];
}> = ({
  code,
  size,
  cards,
  note,
  above,
  cardWidth = 470,
  tints = [{ lines: [4, 8], t: "iac" }],
}) => {
  const lh = Math.round(size * 1.55);
  const rows = code.split("\n");
  // The snippet above takes its lines, its padding and border, and the gap under it.
  const down = above ? above.split("\n").length * lh + 50 + 22 : 0;
  const at = (find: string) => down + 25 + lh * rows.findIndex((l) => l.includes(find)) + lh / 2;
  const LEAD = 90;
  const CARD = 64 + 34;
  const tops: number[] = [];
  for (const c of cards) {
    const prev = tops.length
      ? tops.at(-1)! + CARD + cards[tops.length - 1]!.lines.length * 38
      : -Infinity;
    // With a snippet above there is less room below, so the cards sit a little higher than their lines.
    tops.push(Math.max(at(c.find) - 40 - (above ? 130 : 0), prev + 24));
  }
  const height = tops.at(-1)! + CARD + cards.at(-1)!.lines.length * 38 + (above ? 72 : 90);
  // One card a step, then the remark under them.
  const step = useSteps(cards.length + (note ? 1 : 0));
  return (
    <div style={{ display: "flex", alignItems: "flex-start" }}>
      <Col gap={22} align="flex-start">
        {above ? <Code code={above} size={size} labelWidth={0} /> : null}
        <Code
          code={code}
          size={size}
          labelWidth={0}
          tints={tints}
          marks={cards.flatMap((c, i) =>
            [c.find, ...(c.also ? [c.also] : [])].map((find) => ({ find, t: c.t, at: i + 1 })),
          )}
        />
      </Col>
      {/* No height of its own, so the code sits where the slide before had it. */}
      <div style={{ position: "relative", flex: 1, minWidth: cardWidth + 90, height: 0 }}>
        <svg width={LEAD} height={height} style={{ position: "absolute", left: 0, top: 0 }}>
          {cards.map((c, i) => (
            <g key={c.find} style={reveal(step >= i + 1, "fade")}>
              <line
                x1={4}
                y1={at(c.find)}
                x2={LEAD}
                y2={tops[i]! + 40}
                stroke={tone[c.t]}
                strokeWidth={3}
              />
              <circle cx={5} cy={at(c.find)} r={6} fill={tone[c.t]} />
              {c.also ? (
                <>
                  <line
                    x1={4}
                    y1={at(c.also)}
                    x2={LEAD}
                    y2={tops[i]! + 40}
                    stroke={tone[c.t]}
                    strokeWidth={3}
                  />
                  <circle cx={5} cy={at(c.also)} r={6} fill={tone[c.t]} />
                </>
              ) : null}
            </g>
          ))}
        </svg>
        {cards.map((c, i) => (
          <div
            key={c.find}
            style={{
              position: "absolute",
              left: LEAD,
              top: tops[i],
              width: cardWidth,
              boxSizing: "border-box",
              padding: "18px 26px 22px",
              borderRadius: 14,
              border: `2px solid ${tone[c.t]}`,
              background: brand.bgElevated,
              ...reveal(step >= i + 1, "right"),
            }}
          >
            <div
              style={{
                fontSize: 20,
                letterSpacing: 3,
                textTransform: "uppercase",
                fontWeight: 600,
                color: tone[c.t],
                marginBottom: 10,
              }}
            >
              {c.title}
            </div>
            <div style={{ fontFamily: mono, fontSize: 23, lineHeight: "38px", whiteSpace: "pre" }}>
              {c.lines.map(([key, value]) => (
                <div key={key + value}>
                  <span style={{ color: brand.fgMuted }}>{key}</span>
                  {value}
                </div>
              ))}
            </div>
          </div>
        ))}
        <div
          style={{
            position: "absolute",
            left: LEAD,
            top: height - 70,
            fontFamily: hand,
            fontSize: 46,
            color: tone.construct,
            ...reveal(step >= cards.length + 1, "fade"),
          }}
        >
          {note}
        </div>
      </div>
    </div>
  );
};

/** A terminal that fills in a step at a time. A row can be work that spins, then finishes. */
type Row = {
  at?: number;
  mark?: string;
  text: string;
  t?: Tone;
  /** Leave a blank line above. */
  gap?: boolean;
  /** Work that starts on a step, spins for a while, and finishes by itself. */
  work?: {
    at: number;
    for: number;
    doing: string;
    done: string;
    removes?: boolean;
    /** Count a percentage up while it spins. */
    progress?: boolean;
  };
};
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const Line: React.FC<{ row: Row; step: number; size: number }> = ({ row, step, size }) => {
  const work = row.work;
  const started = work !== undefined && step >= work.at;
  // Arriving on a step past the work (a still, or stepping back onto the slide) shows it finished.
  const [state, setState] = useState<{ done: boolean; frame: number }>({
    done: started,
    frame: 0,
  });
  useEffect(() => {
    if (!work) return;
    if (!started) return setState({ done: false, frame: 0 });
    if (state.done) return;
    const began = Date.now();
    const timer = setInterval(() => {
      const spent = Date.now() - began;
      setState({ done: spent >= work.for, frame: Math.floor(spent / 80) });
      if (spent >= work.for) clearInterval(timer);
    }, 80);
    return () => clearInterval(timer);
    // Only a change of step starts or resets the work.
  }, [started]);
  const spinning = started && !state.done;
  const finished = started && state.done;
  const settled = work?.removes ? "bad" : "good";
  const t = spinning ? "construct" : finished ? settled : row.t;
  const mark = spinning
    ? `${SPIN[state.frame % SPIN.length]} `
    : finished
      ? work?.removes
        ? "- "
        : "✓ "
      : (row.mark ?? "");
  return (
    <div
      style={{
        minHeight: "1.6em",
        marginTop: row.gap ? size * 0.9 : 0,
        display: "flex",
        ...reveal(step >= (row.at ?? 0), "fade"),
      }}
    >
      {/* A fixed width for work, so the text doesn't shift as the spinner's glyphs change. */}
      <span
        style={{
          color: t ? tone[t] : brand.fgDim,
          width: work ? "2ch" : undefined,
          overflow: work ? "hidden" : undefined,
        }}
      >
        {mark}
      </span>
      <span style={{ color: row.t === "muted" ? brand.fgMuted : brand.fg, flex: 1 }}>
        {row.text}
      </span>
      {started && work ? (
        <span style={{ color: tone[spinning ? "construct" : settled] }}>
          {spinning
            ? work.progress
              ? `${work.doing} ${Math.min(99, Math.floor((state.frame * 80 * 100) / work.for))}%`
              : work.doing
            : work.done}
        </span>
      ) : null}
    </div>
  );
};
const Run: React.FC<{ rows: Row[]; size?: number; width: number }> = ({
  rows,
  size = 24,
  width,
}) => {
  const step = useSteps(Math.max(0, ...rows.flatMap((r) => [r.at ?? 0, r.work?.at ?? 0])));
  return (
    <div
      style={{
        fontFamily: mono,
        fontSize: size,
        lineHeight: 1.6,
        padding: "26px 34px",
        width,
        flexShrink: 0,
        boxSizing: "border-box",
        background: brand.bgElevated,
        border: `1px solid ${brand.border}`,
        borderRadius: 14,
        whiteSpace: "pre",
      }}
    >
      {rows.map((row, i) => (
        <Line key={i} row={row} step={step} size={size} />
      ))}
    </div>
  );
};

/** The bank's resources as rows of work: each takes a little longer than the one before. */
const working = (at: number, shown: number, doing: string, done: string, mark = ""): Row[] =>
  BANK_RESOURCES.map((text, i) => ({
    at: shown,
    mark,
    t: "good",
    text,
    work: { at, for: 900 + i * 450, doing, done, removes: done === "deleted" },
  }));

/** What the bank's Stack creates. Illustrative: the names are the ones on the slides before. */
const BANK_RESOURCES = [
  "Ledger        AWS.DynamoDB.Table",
  "VaultKeys     AWS.DynamoDB.Table",
  "VaultRootKey  AWS.KMS.Key",
  "Bank          Cloudflare.Worker",
];

/** The slide before it, with its remarks swapped for the run: the code stays where it was. */
/** Where the solver is looking, a branch at a time: the branch, what it records, and the rule. */
const LOOK: { find: string; nth?: number; at: number }[] = [
  { find: 'account._tag !== "Open"', at: 1 },
  { find: "new NotOpen()", at: 1 },
  { find: "cmd.amount > account.balance", at: 2 },
  { find: "new InsufficientFunds({ … })", at: 2 },
  { find: "cmd.amount > account.balance", at: 3 },
  { find: "balanceAfter: account.balance - cmd.amount", at: 3 },
  { find: "account.balance >= 0", at: 3 },
];
const VERIFY_SIZE = 20;
/** The invariants slide and the solver slide share this code, so it doesn't move between them. */
const Rules: React.FC<{ labelled?: boolean; tints?: Tint[]; marks?: Mark[] }> = ({
  labelled,
  tints,
  marks,
}) => (
  <Col gap={28} align="flex-start">
    <Code
      code={K.INVARIANTS}
      size={VERIFY_SIZE}
      labelWidth={labelled ? 420 : 0}
      tints={tints}
      marks={
        labelled
          ? [
              { find: "NeverOverdrawn", t: "good", label: "about every state" },
              { find: "AClosedAccountStaysClosed", t: "good", label: "about every change" },
            ]
          : marks
      }
    />
    <Code code={K.VERIFY} size={VERIFY_SIZE} />
  </Col>
);
const Proving: React.FC = () => (
  <div style={{ display: "flex", alignItems: "flex-start", gap: 36 }}>
    <Rules
      tints={[
        { lines: [12, 13], t: "construct", at: 1, until: 3 },
        { lines: [12, 13], t: "good", at: 4 },
        { lines: [16, 17], t: "good", at: 5 },
      ]}
      marks={LOOK.map((l) => ({
        ...l,
        t: "construct" as const,
        kind: "box" as const,
        until: l.at,
      }))}
    />
    <Run
      width={620}
      size={21}
      rows={[
        { mark: "$ ", text: "pnpm test" },
        { at: 1, gap: true, text: "NeverOverdrawn, after WithdrawMoney", t: "muted" },
        { at: 1, mark: "  ✓ ", t: "good", text: "not open: refused" },
        { at: 2, mark: "  ✓ ", t: "good", text: "amount > balance: refused" },
        { at: 3, mark: "  ✓ ", t: "good", text: "otherwise: balance − amount ≥ 0" },
        { at: 4, gap: true, mark: "Proved: ", t: "good", text: "for every state and every input," },
        { at: 4, text: "        after any number of commands" },
        { at: 4, mark: "  ✓ ", t: "good", text: "Account.NeverOverdrawn" },
        { at: 5, mark: "  ✓ ", t: "good", text: "Account.AClosedAccountStaysClosed" },
        {
          at: 6,
          gap: true,
          mark: "Checked: ",
          t: "good",
          text: "every sequence of up to 2 commands",
        },
        { at: 6, mark: "  ✓ ", t: "good", text: "Bank.TransfersLoseNoMoney" },
        { at: 6, mark: "  ✓ ", t: "good", text: "Bank.NoTransferLeftPending" },
      ]}
    />
  </div>
);

/** Ask for the wrong access: the policy follows the code, and the code stops compiling. */
const Guarded: React.FC = () => {
  // The change and the policy that follows it are there from the start; one step brings the error.
  const step = useSteps(1);
  const card = (hue: string): React.CSSProperties => ({
    boxSizing: "border-box",
    padding: "18px 26px 22px",
    borderRadius: 14,
    border: `2px solid ${hue}`,
    background: brand.bgElevated,
  });
  const head = (hue: string): React.CSSProperties => ({
    fontSize: 20,
    letterSpacing: 3,
    textTransform: "uppercase",
    fontWeight: 600,
    color: hue,
    marginBottom: 10,
  });
  const yaml = (key: string, value: string, hue?: string, sign = " ") => (
    <div style={{ color: hue ?? brand.fg }}>
      <span style={{ color: hue ?? brand.fgMuted }}>
        {sign} {key}
      </span>
      {value}
    </div>
  );
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 28 }}>
      <Col gap={22} align="flex-start">
        <Code code={K.LEDGER_PORT} size={22} labelWidth={0} />
        <Code
          code={K.LEDGER_WRONG}
          size={22}
          labelWidth={0}
          tints={[{ lines: [4, 8], t: "iac" }]}
          marks={[
            { find: "PutItem", t: "bad", kind: "strike" },
            { find: "GetItem", t: "good" },
            { find: "put({ Item: toItem(row) })", t: "bad", at: 1 },
          ]}
        />
      </Col>
      <div
        style={{ display: "flex", flexDirection: "column", gap: 22, width: 540, marginTop: 208 }}
      >
        <div style={card(tone.construct)}>
          <div style={head(tone.construct)}>IAM policy</div>
          <div style={{ fontFamily: mono, fontSize: 22, lineHeight: "36px", whiteSpace: "pre" }}>
            {yaml("- Effect: ", "Allow")}
            {yaml("  Action:", "")}
            {yaml("    - ", "dynamodb:PutItem", tone.bad, "-")}
            {yaml("    - ", "dynamodb:GetItem", tone.good, "+")}
            {yaml("    - ", "dynamodb:Query")}
            {yaml("  Resource: ", "!GetAtt Ledger.Arn")}
          </div>
        </div>
        <div style={{ ...card(tone.bad), ...reveal(step >= 1, "rise") }}>
          <div style={head(tone.bad)}>type error</div>
          <div style={{ fontFamily: mono, fontSize: 22, lineHeight: 1.45 }}>
            {K.LEDGER_WRONG_ERROR}
          </div>
        </div>
        <div
          style={{
            fontFamily: hand,
            fontSize: 42,
            lineHeight: 1,
            color: tone.bad,
            ...reveal(step >= 1, "fade"),
          }}
        >
          the policy and the code can’t disagree
        </div>
      </div>
    </div>
  );
};

/** Command, aggregate, event, policy, and round again: the model runs itself. */
const LOOP: { kind: keyof typeof NOTE; text: string; angle: number; edge: string }[] = [
  { kind: "command", text: "Withdraw money", angle: -90, edge: "decided by" },
  { kind: "aggregate", text: "Account", angle: 0, edge: "records" },
  { kind: "event", text: "Daily outflow exceeded", angle: 90, edge: "triggers" },
  { kind: "policy", text: "Fraud review", angle: 180, edge: "sends" },
];
const Flywheel: React.FC = () => {
  const step = useSteps(5);
  const W = 1500;
  const H = 760;
  const cx = W / 2;
  const cy = H / 2;
  const rx = 430;
  const ry = 270;
  const at = (deg: number) => {
    const r = (deg * Math.PI) / 180;
    return { x: cx + rx * Math.cos(r), y: cy + ry * Math.sin(r) };
  };
  const arc = (from: number, i: number) => {
    const a = at(from + 30);
    const b = at(from + 60);
    const r = ((from + 60) * Math.PI) / 180;
    // The tangent at the end, for the arrowhead.
    const tx = -rx * Math.sin(r);
    const ty = ry * Math.cos(r);
    const len = Math.hypot(tx, ty);
    const ux = tx / len;
    const uy = ty / len;
    const head = `${b.x + ux * 4},${b.y + uy * 4} ${b.x - ux * 22 - uy * 12},${b.y - uy * 22 + ux * 12} ${b.x - ux * 22 + uy * 12},${b.y - uy * 22 - ux * 12}`;
    const hue = NOTE[LOOP[i]!.kind];
    const mid = at(from + 45);
    const out = { x: mid.x + (mid.x - cx) * 0.16, y: mid.y + (mid.y - cy) * 0.22 };
    return (
      <g key={from} style={reveal(step >= i + 1, "fade")}>
        <path
          d={`M ${a.x} ${a.y} A ${rx} ${ry} 0 0 1 ${b.x} ${b.y}`}
          fill="none"
          stroke={hue}
          strokeWidth={5}
        />
        <polygon points={head} fill={hue} />
        <text
          x={out.x}
          y={out.y}
          textAnchor="middle"
          dominantBaseline="middle"
          style={{ fontFamily: hand, fontSize: 40, fill: hue }}
        >
          {LOOP[i]!.edge}
        </text>
      </g>
    );
  };
  return (
    <div style={{ position: "relative", width: W, height: H }}>
      <svg width={W} height={H} style={{ position: "absolute", inset: 0, overflow: "visible" }}>
        {LOOP.map((n, i) => arc(n.angle, i))}
      </svg>
      {LOOP.map((n, i) => {
        const p = at(n.angle);
        return (
          <Reveal
            key={n.text}
            at={i}
            how="slap"
            style={{ position: "absolute", left: p.x - 115, top: p.y - 85 }}
          >
            <Sticky
              kind={n.kind}
              w={230}
              h={170}
              size={n.text.length > 16 ? 32 : 38}
              tilt={[-2, 2, -1.5, 2.5][i]}
            >
              {n.text}
            </Sticky>
          </Reveal>
        );
      })}
      {/* Round again: the policy's command lands where the first one was. */}
      <Reveal
        at={4}
        how="slap"
        style={{ position: "absolute", left: at(-90).x - 95, top: at(-90).y - 65 }}
      >
        <Sticky kind="command" w={230} h={170} size={38} tilt={4}>
          Freeze account
        </Sticky>
      </Reveal>
      <Reveal
        at={5}
        how="fade"
        style={{
          position: "absolute",
          left: cx - 330,
          top: cy - 60,
          width: 660,
          textAlign: "center",
        }}
      >
        <div style={{ fontFamily: serif, fontSize: 50, fontWeight: 600, lineHeight: 1.15 }}>
          an event-driven
          <br />
          state machine
        </div>
        <div style={{ fontSize: 30, color: brand.fgMuted, marginTop: 10 }}>
          and all you wrote were the sentences
        </div>
      </Reveal>
    </div>
  );
};

/** The transfer: a policy starts the saga, and the saga's steps are commands round the same loop. */
const STARTS: { kind: keyof typeof NOTE; text: string }[] = [
  { kind: "command", text: "Request transfer" },
  { kind: "aggregate", text: "Transfer" },
  { kind: "event", text: "Transfer requested" },
  { kind: "policy", text: "Execute it" },
];
const STEPS: { label: string; command: string; account: string; undo?: boolean }[] = [
  { label: "1 · debit", command: "Debit transfer", account: "Sam's account" },
  { label: "2 · credit", command: "Credit transfer", account: "Alex's account" },
  {
    label: "if 2 fails · undo 1",
    command: "Refund transfer",
    account: "Sam's account",
    undo: true,
  },
];
const SagaLoop: React.FC = () => {
  const step = useSteps(5);
  const NW = 250;
  const GAP = 120;
  const x = (i: number) => i * (NW + GAP);
  const arrow = (x1: number, y1: number, x2: number, y2: number, hue: string, dashed = false) => {
    const a = Math.atan2(y2 - y1, x2 - x1);
    const head = [0.5, -0.5].map(
      (d) => `${x2 - 18 * Math.cos(a + d)},${y2 - 18 * Math.sin(a + d)}`,
    );
    return (
      <>
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={hue}
          strokeWidth={4}
          strokeDasharray={dashed ? "12 9" : undefined}
        />
        <polygon points={`${x2},${y2} ${head[0]} ${head[1]}`} fill={hue} />
      </>
    );
  };
  const PANEL_TOP = 330;
  const COL = 535;
  return (
    <div style={{ position: "relative", width: 1640, height: 760 }}>
      <svg width={1640} height={760} style={{ position: "absolute", inset: 0 }}>
        {STARTS.slice(1).map((n, i) => (
          <g key={n.text}>{arrow(x(i) + NW + 10, 85, x(i + 1) - 12, 85, NOTE[n.kind])}</g>
        ))}
        <g style={reveal(step >= 1, "fade")}>
          {arrow(x(3) + NW / 2, 182, x(3) + NW / 2, PANEL_TOP - 6, NOTE.policy)}
        </g>
      </svg>
      {STARTS.map((n, i) => (
        <div key={n.text} style={{ position: "absolute", left: x(i), top: 0 }}>
          <Sticky kind={n.kind} w={NW} h={170} size={36} tilt={[-2, 1.5, -1, 2][i]}>
            {n.text}
          </Sticky>
        </div>
      ))}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: PANEL_TOP,
          height: 330,
          borderRadius: 18,
          border: `2px solid ${NOTE.policy}`,
          background: `color-mix(in srgb, ${NOTE.policy} 8%, ${brand.bg})`,
          ...reveal(step >= 1, "rise"),
        }}
      >
        <div
          style={{
            position: "absolute",
            left: 24,
            top: 14,
            fontSize: 22,
            letterSpacing: 3,
            textTransform: "uppercase",
            fontWeight: 600,
            color: NOTE.policy,
          }}
        >
          Execute transfer · a saga
        </div>
        {STEPS.map((s, i) => (
          <Reveal
            key={s.label}
            at={i + 2}
            how="slap"
            style={{ position: "absolute", left: i * COL + 40, top: 62 }}
          >
            <div
              style={{
                fontFamily: hand,
                fontSize: 36,
                color: s.undo ? tone.bad : brand.fg,
                marginBottom: 8,
                whiteSpace: "nowrap",
              }}
            >
              {s.label}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <div
                style={{
                  outline: s.undo ? `4px dashed ${tone.bad}` : undefined,
                  outlineOffset: 6,
                }}
              >
                <Sticky kind="command" w={220} h={150} size={34} tilt={[-2, 1.5, -1][i]}>
                  {s.command}
                </Sticky>
              </div>
              <svg width={56} height={20}>
                <line
                  x1={0}
                  y1={10}
                  x2={40}
                  y2={10}
                  stroke={s.undo ? tone.bad : NOTE.command}
                  strokeWidth={4}
                  strokeDasharray={s.undo ? "10 7" : undefined}
                />
                <polygon points="56,10 38,1 38,19" fill={s.undo ? tone.bad : NOTE.command} />
              </svg>
              <Sticky kind="aggregate" w={170} h={130} size={30} tilt={[2, -1.5, 2][i]}>
                {s.account}
              </Sticky>
            </div>
          </Reveal>
        ))}
      </div>
      <Reveal
        at={5}
        how="fade"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: PANEL_TOP + 350,
          textAlign: "center",
          fontFamily: hand,
          fontSize: 46,
          color: tone.construct,
        }}
      >
        each account still decides for itself, like before
      </Reveal>
    </div>
  );
};

/** One case a story checks, against every case a rule must hold in. */
const Cases: React.FC = () => {
  const step = useSteps(2);
  const COLS = 12;
  const ROWS = 7;
  const ONE = 2 * COLS + 4;
  const grid = (lit: (i: number) => boolean, hue: string, ripple: boolean) => (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(${COLS}, 34px)`,
        gap: 14,
        padding: 30,
        borderRadius: 18,
        border: `1px solid ${brand.border}`,
        background: brand.bgElevated,
      }}
    >
      {Array.from({ length: COLS * ROWS }, (_, i) => (
        <div
          key={i}
          style={{
            width: 34,
            height: 34,
            borderRadius: 17,
            background: lit(i) ? hue : brand.border,
            boxShadow: lit(i) ? `0 0 14px ${hue}` : undefined,
            transition: "background 200ms, box-shadow 200ms",
            // The rule lights the grid in a wave from the story's case outwards.
            transitionDelay: ripple
              ? `${(Math.abs((i % COLS) - (ONE % COLS)) + Math.abs(Math.floor(i / COLS) - 2)) * 45}ms`
              : undefined,
          }}
        />
      ))}
    </div>
  );
  const label = (head: string, text: string, hue: string) => (
    <div style={{ marginTop: 26, width: 622 }}>
      <div
        style={{
          fontSize: 22,
          letterSpacing: 3,
          textTransform: "uppercase",
          fontWeight: 600,
          color: hue,
        }}
      >
        {head}
      </div>
      <div style={{ fontFamily: serif, fontSize: 40, fontWeight: 600, marginTop: 8 }}>{text}</div>
    </div>
  );
  return (
    <Col gap={44} align="center">
      <div style={{ display: "flex", gap: 120 }}>
        <div>
          {grid((i) => i === ONE, NOTE.command, false)}
          {label("a story: one case", "Given 50, when Sam takes 80: refused", NOTE.command)}
        </div>
        <div>
          {grid((i) => step >= 1 || i === ONE, tone.good, step >= 1)}
          <div style={reveal(step >= 1, "fade")}>
            {label("a rule: every case", "“An account must never be overdrawn”", tone.good)}
          </div>
        </div>
      </div>
      <div
        style={{
          fontFamily: hand,
          fontSize: 50,
          color: tone.construct,
          ...reveal(step >= 2, "fade"),
        }}
      >
        you can’t test every case, so it has to be verified
      </div>
    </Col>
  );
};

/** Events flow out of the model, and a projection writes them wherever they're needed. */
/** Where a projection can write. Icons on Lucide's 24-unit grid: database, search, send. */
const OUT: { name: string; what: string; at: number; icon: React.ReactNode }[] = [
  {
    name: "A ledger table",
    what: "a database, for one query",
    at: 1,
    icon: (
      <>
        <ellipse cx="12" cy="5" rx="9" ry="3" />
        <path d="M3 5V19A9 3 0 0 0 21 19V5" />
        <path d="M3 12A9 3 0 0 0 21 12" />
      </>
    ),
  },
  {
    name: "A search index",
    what: "for support to find things",
    at: 2,
    icon: (
      <>
        <circle cx="11" cy="11" r="8" />
        <path d="m21 21-4.3-4.3" />
      </>
    ),
  },
  {
    name: "Another team",
    what: "a queue, a webhook, …",
    at: 2,
    icon: (
      <>
        <path d="m22 2-7 20-4-9-9-4Z" />
        <path d="M22 2 11 13" />
      </>
    ),
  },
];
const Outflow: React.FC = () => {
  const step = useSteps(3);
  const STREAM = ["Money deposited", "Money withdrawn", "Money withdrawn", "Money deposited"];
  const PX = 890;
  const DX = 1230;
  const dy = (i: number) => 30 + i * 215;
  const arrow = (x1: number, y1: number, x2: number, y2: number, hue: string, dashed: boolean) => {
    const a = Math.atan2(y2 - y1, x2 - x1);
    const head = [0.5, -0.5].map(
      (d) => `${x2 - 18 * Math.cos(a + d)},${y2 - 18 * Math.sin(a + d)}`,
    );
    return (
      <>
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={hue}
          strokeWidth={4}
          strokeDasharray={dashed ? "12 9" : undefined}
        />
        <polygon points={`${x2},${y2} ${head[0]} ${head[1]}`} fill={hue} />
      </>
    );
  };
  return (
    <div style={{ position: "relative", width: 1640, height: 760 }}>
      <svg width={1640} height={760} style={{ position: "absolute", inset: 0 }}>
        <g style={reveal(step >= 1, "fade")}>{arrow(845, 315, PX - 10, 315, NOTE.event, false)}</g>
        {OUT.map((o, i) => (
          <g key={o.name} style={reveal(step >= o.at, "fade")}>
            {arrow(PX + 240, 315, DX - 10, dy(i) + 60, NOTE.view, i > 0)}
          </g>
        ))}
      </svg>
      <div style={{ position: "absolute", left: 0, top: 230 }}>
        <Sticky kind="aggregate" w={230} h={170} size={40} tilt={-2}>
          Account
        </Sticky>
      </div>
      {STREAM.map((e, i) => (
        <div key={i} style={{ position: "absolute", left: 270 + i * 140, top: 255 + (i % 2) * 14 }}>
          <Sticky kind="event" w={150} h={115} size={26} tilt={[-3, 2, -1, 3][i]}>
            {e}
          </Sticky>
        </div>
      ))}
      <div
        style={{
          position: "absolute",
          left: 270,
          top: 420,
          fontFamily: hand,
          fontSize: 38,
          color: NOTE.event,
        }}
      >
        what the model records
      </div>
      <Reveal at={1} how="slap" style={{ position: "absolute", left: PX, top: 230 }}>
        <Sticky kind="view" w={230} h={170} size={40} tilt={2}>
          Ledger
        </Sticky>
        <div
          style={{
            fontFamily: hand,
            fontSize: 38,
            color: NOTE.view,
            textAlign: "center",
            marginTop: 18,
          }}
        >
          a projection
        </div>
      </Reveal>
      {OUT.map((o, i) => (
        <Reveal
          key={o.name}
          at={o.at}
          how="right"
          style={{
            position: "absolute",
            left: DX,
            top: dy(i),
            width: 410,
            boxSizing: "border-box",
            padding: "16px 22px",
            display: "flex",
            alignItems: "center",
            gap: 20,
            borderRadius: 14,
            border: `2px ${i > 0 ? "dashed" : "solid"} ${NOTE.view}`,
            background: brand.bgElevated,
          }}
        >
          <svg
            width={64}
            height={64}
            viewBox="0 0 24 24"
            fill="none"
            stroke={NOTE.view}
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ flexShrink: 0 }}
          >
            {o.icon}
          </svg>
          <div>
            <div style={{ fontFamily: serif, fontSize: 32, fontWeight: 600 }}>{o.name}</div>
            <div style={{ fontSize: 22, color: brand.fgMuted, marginTop: 4 }}>{o.what}</div>
          </div>
        </Reveal>
      ))}
      <Reveal
        at={3}
        how="fade"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 690,
          textAlign: "center",
          fontFamily: hand,
          fontSize: 46,
          color: tone.construct,
        }}
      >
        events in, anything out: the model never knows where they go
      </Reveal>
    </div>
  );
};

/** The read side: a projection fills a table, and a query reads it for whoever asks. */
const Asking: React.FC = () => {
  const step = useSteps(3);
  const ROWS: [string, string][] = [
    ["deposit", "+50"],
    ["withdraw", "−20"],
    ["withdraw", "−10"],
  ];
  const TX = 700;
  const TW = 380;
  const arrow = (x1: number, y1: number, x2: number, y2: number, hue: string, dashed = false) => {
    const a = Math.atan2(y2 - y1, x2 - x1);
    const head = [0.5, -0.5].map(
      (d) => `${x2 - 18 * Math.cos(a + d)},${y2 - 18 * Math.sin(a + d)}`,
    );
    return (
      <>
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={hue}
          strokeWidth={4}
          strokeDasharray={dashed ? "12 9" : undefined}
        />
        <polygon points={`${x2},${y2} ${head[0]} ${head[1]}`} fill={hue} />
      </>
    );
  };
  const rows = (size: number) =>
    ROWS.map(([k, v], i) => (
      <div
        key={i}
        style={{
          display: "flex",
          justifyContent: "space-between",
          fontFamily: mono,
          fontSize: size,
          lineHeight: 1.6,
          borderTop: i ? `1px solid ${brand.border}` : undefined,
        }}
      >
        <span>{k}</span>
        <span style={{ color: v.startsWith("+") ? tone.good : tone.bad }}>{v}</span>
      </div>
    ));
  const hand40 = (hue: string): React.CSSProperties => ({
    fontFamily: hand,
    fontSize: 38,
    color: hue,
  });
  return (
    <div style={{ position: "relative", width: 1640, height: 760 }}>
      <svg width={1640} height={760} style={{ position: "absolute", inset: 0 }}>
        {arrow(300, 115, 360, 115, NOTE.event)}
        {arrow(590, 115, TX - 12, 115, NOTE.view)}
        <g style={reveal(step >= 1, "fade")}>
          {arrow(1340, 500, 1030, 500, tone.domain)}
          {arrow(TX + TW / 2, 430, TX + TW / 2, 262, NOTE.view)}
        </g>
        <g style={reveal(step >= 2, "fade")}>{arrow(1030, 570, 1340, 680, NOTE.view, true)}</g>
      </svg>
      {/* The write side, from the slide before: events, the projection, its table. */}
      {["Money deposited", "Money withdrawn"].map((e, i) => (
        <div key={e} style={{ position: "absolute", left: i * 150, top: 50 + i * 12 }}>
          <Sticky kind="event" w={140} h={110} size={26} tilt={[-3, 2][i]}>
            {e}
          </Sticky>
        </div>
      ))}
      <div style={{ position: "absolute", left: 370, top: 30 }}>
        <Sticky kind="view" w={210} h={160} size={38} tilt={2}>
          Ledger
        </Sticky>
        <div style={{ ...hand40(NOTE.view), textAlign: "center", marginTop: 10 }}>a projection</div>
      </div>
      <div
        style={{
          position: "absolute",
          left: TX,
          top: 20,
          width: TW,
          boxSizing: "border-box",
          padding: "18px 26px 20px",
          borderRadius: 14,
          border: `2px solid ${NOTE.view}`,
          background: brand.bgElevated,
        }}
      >
        <div
          style={{
            fontSize: 20,
            letterSpacing: 3,
            textTransform: "uppercase",
            fontWeight: 600,
            color: NOTE.view,
            marginBottom: 8,
          }}
        >
          ledger table
        </div>
        {rows(26)}
      </div>
      {/* The read side. */}
      <Reveal at={1} how="slap" style={{ position: "absolute", left: TX + 70, top: 440 }}>
        <Sticky kind="view" w={240} h={160} size={36} tilt={-2}>
          Account ledger
        </Sticky>
        <div style={{ ...hand40(NOTE.view), textAlign: "center", marginTop: 10 }}>a query</div>
      </Reveal>
      <div
        style={{
          ...reveal(step >= 1, "fade"),
          position: "absolute",
          left: TX + TW / 2 + 16,
          top: 320,
        }}
      >
        <span style={hand40(NOTE.view)}>reads</span>
      </div>
      <Reveal at={1} how="right" style={{ position: "absolute", left: 1360, top: 300, width: 280 }}>
        <div
          style={{
            display: "inline-block",
            padding: "14px 24px",
            borderRadius: 24,
            borderBottomLeftRadius: 4,
            border: `2px solid ${tone.domain}`,
            background: `color-mix(in srgb, ${tone.domain} 12%, ${brand.bg})`,
            fontSize: 30,
            marginBottom: 16,
          }}
        >
          Show me my ledger
        </div>
        <svg
          width={110}
          height={110}
          viewBox="0 0 24 24"
          fill="none"
          stroke={tone.domain}
          strokeWidth={1.4}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ display: "block" }}
        >
          <circle cx="12" cy="7" r="4" />
          <path d="M4 22v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" />
        </svg>
        <div style={{ ...hand40(tone.domain), marginTop: 4 }}>a customer</div>
      </Reveal>
      <Reveal
        at={2}
        how="left"
        style={{
          position: "absolute",
          left: 1360,
          top: 615,
          width: 280,
          boxSizing: "border-box",
          padding: "12px 22px",
          borderRadius: 12,
          border: `2px dashed ${NOTE.view}`,
          background: brand.bgElevated,
        }}
      >
        {rows(20)}
      </Reveal>
      <Reveal at={3} how="fade" style={{ position: "absolute", left: 0, top: 380, width: 620 }}>
        <div style={{ fontFamily: hand, fontSize: 46, lineHeight: 1.15, color: tone.construct }}>
          it reads what the projection wrote, and waits until it has caught up
        </div>
      </Reveal>
    </div>
  );
};

/** Legal's sentence, and why it frightens the engineers: one fact, copied everywhere. */
const COPIES_OF: string[] = [
  "the account's state",
  "the search index",
  "the analytics warehouse",
  "last night's backup",
];
const Forget: React.FC = () => {
  const step = useSteps(2);
  const EX = 560;
  const CX = 1150;
  const cy = (i: number) => 20 + i * 180;
  const arrow = (x1: number, y1: number, x2: number, y2: number, hue: string) => {
    const a = Math.atan2(y2 - y1, x2 - x1);
    const head = [0.5, -0.5].map(
      (d) => `${x2 - 18 * Math.cos(a + d)},${y2 - 18 * Math.sin(a + d)}`,
    );
    return (
      <g key={`${y2}`}>
        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={hue} strokeWidth={4} />
        <polygon points={`${x2},${y2} ${head[0]} ${head[1]}`} fill={hue} />
      </g>
    );
  };
  return (
    <div style={{ position: "relative", width: 1640, height: 760 }}>
      <svg
        width={1640}
        height={760}
        style={{ position: "absolute", inset: 0, ...reveal(step >= 1, "fade") }}
      >
        {COPIES_OF.map((_, i) => arrow(EX + 290, 355, CX - 12, cy(i) + 62, NOTE.event))}
      </svg>
      {/* Legal, and what they said. */}
      <div style={{ position: "absolute", left: 0, top: 150, width: 470 }}>
        <div
          style={{
            padding: "22px 30px",
            borderRadius: 26,
            borderBottomLeftRadius: 4,
            border: `2px solid ${tone.domain}`,
            background: `color-mix(in srgb, ${tone.domain} 12%, ${brand.bg})`,
            fontFamily: serif,
            fontSize: 38,
            fontWeight: 600,
            lineHeight: 1.2,
          }}
        >
          “When a customer asks to be forgotten, forget them.”
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 18, marginTop: 18 }}>
          <svg
            width={96}
            height={96}
            viewBox="0 0 24 24"
            fill="none"
            stroke={tone.domain}
            strokeWidth={1.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {/* A person holding the scales of the law. */}
            <circle cx="9" cy="7" r="4" />
            <path d="M2 22v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1" />
            <path d="M19 9v9M16 11h6M16 11l-1.5 3.5h3ZM22 11l-1.5 3.5h3Z" />
          </svg>
          <div>
            <div style={{ fontFamily: hand, fontSize: 40, color: tone.domain }}>legal</div>
            <div style={{ fontSize: 24, color: brand.fgMuted }}>GDPR, CCPA, …</div>
          </div>
        </div>
      </div>
      {/* The fact, recorded once. */}
      <Reveal at={1} how="slap" style={{ position: "absolute", left: EX, top: 270 }}>
        <Sticky kind="event" w={280} h={170} size={34} tilt={-2}>
          <div>
            Address set
            <br />
            <span style={{ whiteSpace: "nowrap" }}>“1 Main St”</span>
          </div>
        </Sticky>
        <div
          style={{
            marginTop: 18,
            textAlign: "center",
            fontFamily: hand,
            fontSize: 36,
            color: step >= 2 ? tone.bad : NOTE.event,
            transition: "color 300ms",
          }}
        >
          {step >= 2 ? "an event: it never changes" : "recorded once"}
        </div>
      </Reveal>
      {COPIES_OF.map((where, i) => (
        <Reveal
          key={where}
          at={1}
          how="right"
          style={{
            position: "absolute",
            left: CX,
            top: cy(i),
            width: 440,
            boxSizing: "border-box",
            padding: "14px 24px",
            borderRadius: 14,
            border: `2px solid ${step >= 2 ? tone.bad : brand.border}`,
            background: brand.bgElevated,
            transition: "border-color 300ms",
          }}
        >
          <div style={{ fontSize: 22, color: brand.fgMuted }}>{where}</div>
          <div style={{ fontFamily: mono, fontSize: 30, marginTop: 4 }}>“1 Main St”</div>
        </Reveal>
      ))}
      <Reveal
        at={2}
        how="fade"
        style={{
          position: "absolute",
          left: 0,
          top: 600,
          width: 1000,
          fontFamily: hand,
          fontSize: 48,
          lineHeight: 1.15,
          color: tone.bad,
        }}
      >
        so how do you forget something you’re never allowed to change, and copied everywhere?
      </Reveal>
    </div>
  );
};

/** Everything that already happened, and the views a deploy builds from it. */
const History: React.FC = () => {
  const step = useSteps(3);
  const N = 14;
  const SQ = 66;
  const GAP = 20;
  const ROW = 300;
  const NOW = N * (SQ + GAP) + 10;
  const VX = NOW + 80;
  const arc = (d: string, hue: string, end: [number, number], from: [number, number]) => {
    const a = Math.atan2(end[1] - from[1], end[0] - from[0]);
    const head = [0.45, -0.45].map(
      (k) => `${end[0] - 22 * Math.cos(a + k)},${end[1] - 22 * Math.sin(a + k)}`,
    );
    return (
      <>
        <path d={d} fill="none" stroke={hue} strokeWidth={5} />
        <polygon points={`${end[0]},${end[1]} ${head[0]} ${head[1]}`} fill={hue} />
      </>
    );
  };
  return (
    <div style={{ position: "relative", width: 1640, height: 730 }}>
      <svg width={1640} height={730} style={{ position: "absolute", inset: 0 }}>
        <line
          x1={NOW}
          y1={220}
          x2={NOW}
          y2={460}
          stroke={brand.fgDim}
          strokeWidth={3}
          strokeDasharray="8 8"
        />
        <g style={reveal(step >= 1, "fade")}>
          {arc(
            `M 40 ${ROW - 10} C 320 110, 1000 100, ${VX - 14} 150`,
            NOTE.view,
            [VX - 14, 150],
            [VX - 120, 120],
          )}
        </g>
        <g style={reveal(step >= 2, "fade")}>
          {arc(
            `M 40 ${ROW + SQ + 10} C 320 560, 1000 570, ${VX - 14} 530`,
            NOTE.view,
            [VX - 14, 530],
            [VX - 120, 560],
          )}
        </g>
      </svg>
      {Array.from({ length: N }, (_, i) => (
        <div
          key={i}
          style={{
            position: "absolute",
            left: i * (SQ + GAP),
            top: ROW + (i % 3) * 5,
            width: SQ,
            height: SQ,
            background: NOTE.event,
            transform: `rotate(${[-3, 2, -1, 3, -2][i % 5]}deg)`,
            boxShadow: step >= 1 ? `0 0 18px ${NOTE.event}` : "0 6px 14px rgba(0,0,0,0.4)",
            opacity: step >= 1 ? 1 : 0.75,
            // The history is read in the order it was recorded: left to right.
            transition: "box-shadow 300ms, opacity 300ms",
            transitionDelay: step >= 1 ? `${i * 70}ms` : "0ms",
          }}
        />
      ))}
      <div
        style={{
          position: "absolute",
          left: 520,
          top: ROW + SQ + 26,
          fontFamily: hand,
          fontSize: 38,
          color: NOTE.event,
        }}
      >
        everything that already happened
      </div>
      <div
        style={{
          position: "absolute",
          left: NOW - 40,
          top: 462,
          width: 80,
          textAlign: "center",
          fontFamily: hand,
          fontSize: 36,
          color: brand.fgMuted,
        }}
      >
        now
      </div>
      <Reveal at={1} how="slap" style={{ position: "absolute", left: VX, top: 60 }}>
        <Sticky kind="view" w={230} h={160} size={36} tilt={2}>
          Timeline
        </Sticky>
        <div style={{ fontFamily: hand, fontSize: 34, color: NOTE.view, marginTop: 8 }}>
          a new view
        </div>
      </Reveal>
      <Reveal
        at={1}
        how="fade"
        style={{
          position: "absolute",
          left: 360,
          top: 30,
          fontFamily: hand,
          fontSize: 40,
          color: NOTE.view,
        }}
      >
        deploy fills it from every event, in order
      </Reveal>
      <Reveal at={2} how="slap" style={{ position: "absolute", left: VX, top: 440 }}>
        <Sticky kind="view" w={230} h={160} size={34} tilt={-2}>
          Account summary v2
        </Sticky>
      </Reveal>
      <Reveal
        at={2}
        how="fade"
        style={{
          position: "absolute",
          left: 360,
          top: 575,
          fontFamily: hand,
          fontSize: 40,
          color: NOTE.view,
        }}
      >
        change one, and it's computed again with the new code
      </Reveal>
      <Reveal
        at={3}
        how="fade"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 660,
          textAlign: "center",
          fontFamily: hand,
          fontSize: 46,
          color: tone.construct,
        }}
      >
        the model is in the plan, like any resource
      </Reveal>
    </div>
  );
};

/** The stack, with an arrow from the domain down into infrastructure. */
const Descent: React.FC = () => {
  const step = useSteps(1);
  return (
    <div style={{ position: "relative" }}>
      <Layers
        active={["domain", "infra"]}
        fading={step >= 1 ? ["domain"] : []}
        what={{
          ai: "another talk",
          domain: "what the business said",
          infra: "what it runs on, and what it talks to",
        }}
      />
      <svg
        width={1700}
        height={700}
        style={{ position: "absolute", inset: 0, ...reveal(step >= 1, "fade") }}
      >
        <path
          d="M 1560 330 C 1650 380, 1650 470, 1570 520"
          fill="none"
          stroke={tone.construct}
          strokeWidth={5}
          strokeDasharray="14 10"
        />
        <path d="M 1590 498 L 1556 530 L 1600 536 z" fill={tone.construct} />
      </svg>
      <div
        style={{
          position: "absolute",
          left: 1430,
          top: 400,
          width: 150,
          fontFamily: hand,
          fontSize: 44,
          lineHeight: 1,
          textAlign: "right",
          color: tone.construct,
          ...reveal(step >= 1, "fade"),
        }}
      >
        Layers
      </div>
    </div>
  );
};

/** A business process, the rules it acts through, and the rules that steer it back. */
const Reach: React.FC = () => {
  const W = 690;
  const BAND = 200;
  const GAP = 26;
  const bands: [string, string][] = [
    ["AI", tone.ai],
    ["Domain", tone.domain],
    ["Infrastructure", tone.iac],
  ];
  const top = (n: number) => n * (BAND + GAP);
  const H = top(2) + BAND;
  const box = (hue: string): React.CSSProperties => ({
    position: "absolute",
    boxSizing: "border-box",
    borderRadius: 12,
    border: `2px solid ${hue}`,
    background: brand.bg,
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    padding: "0 18px",
  });
  // Notes in the domain band, left to right: what the process reads, sends, and what comes back.
  const NOTES: [keyof typeof NOTE, string, number][] = [
    ["view", "Account summary", 16],
    ["command", "Freeze account", 164],
    ["event", "Outflow exceeded", 312],
    ["policy", "Investigate", 460],
  ];
  const NW = 132;
  const NY = top(1) + 54;
  // The process; what it reads; what it sends; its tool; what comes back; and the steer.
  const step = useSteps(5);
  const on = (n: number, how: "fade" | "rise" | "slap" = "fade") => reveal(step >= n, how);
  const edge = (x1: number, y1: number, x2: number, y2: number, hue: string, dashed = false) => {
    const a = Math.atan2(y2 - y1, x2 - x1);
    const head = [0.5, -0.5].map(
      (d) => `${x2 - 16 * Math.cos(a + d)},${y2 - 16 * Math.sin(a + d)}`,
    );
    return (
      <g key={`${x1}-${y1}-${x2}-${y2}`}>
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={hue}
          strokeWidth={dashed ? 4 : 3}
          strokeDasharray={dashed ? "10 8" : undefined}
        />
        <polygon points={`${x2},${y2} ${head[0]} ${head[1]}`} fill={hue} />
      </g>
    );
  };
  return (
    <div style={{ position: "relative", width: W, height: H, flexShrink: 0 }}>
      {bands.map(([name, hue], n) => (
        <div
          key={name}
          style={{
            position: "absolute",
            left: 0,
            top: top(n),
            width: W,
            height: BAND,
            boxSizing: "border-box",
            borderRadius: 18,
            border: `2px solid color-mix(in srgb, ${hue} 55%, transparent)`,
            background: `color-mix(in srgb, ${hue} 9%, ${brand.bg})`,
          }}
        >
          <div
            style={{
              position: "absolute",
              // Clear of the arrows that come down into the band.
              left: name === "Domain" ? 316 : 20,
              top: 10,
              fontSize: 18,
              letterSpacing: 3,
              textTransform: "uppercase",
              fontWeight: 600,
              color: hue,
            }}
          >
            {name}
          </div>
        </div>
      ))}
      <svg width={W} height={H} style={{ position: "absolute", inset: 0 }}>
        <g style={on(1)}>{edge(90, 150, 82, NY - 4, NOTE.view)}</g>
        <g style={on(2)}>{edge(210, 150, 230, NY - 4, NOTE.command)}</g>
        <g style={on(4)}>
          {edge(296, NY + 55, 312, NY + 55, NOTE.event)}
          {edge(444, NY + 55, 460, NY + 55, NOTE.policy)}
        </g>
        <g style={on(5)}>{edge(526, NY - 4, 400, 156, tone.construct, true)}</g>
        <g style={on(3)}>
          {edge(430, 104, 474, 104, tone.ai)}
          {edge(640, 150, 640, top(2) + 60, tone.ai)}
          {edge(270, top(1) + BAND, 270, top(2) + 60, tone.domain)}
        </g>
      </svg>
      <div style={{ ...box(tone.ai), left: 16, top: 58, width: 414, height: 92 }}>
        <div style={{ fontFamily: serif, fontSize: 31, fontWeight: 600, color: tone.ai }}>
          FraudInvestigation
        </div>
        <div style={{ fontSize: 21, color: brand.fgMuted }}>a business process: prose</div>
      </div>
      <div
        style={{ ...box(tone.ai), left: 478, top: 58, width: 196, height: 92, ...on(3, "rise") }}
      >
        <div style={{ fontFamily: serif, fontSize: 28, fontWeight: 600, color: tone.ai }}>
          SaveReport
        </div>
        <div style={{ fontSize: 21, color: brand.fgMuted }}>a tool</div>
      </div>
      {NOTES.map(([kind, text, x], n) => (
        <div
          key={text}
          style={{ position: "absolute", left: x, top: NY, ...on([1, 2, 4, 4][n]!, "slap") }}
        >
          <Sticky kind={kind} w={NW} h={110} size={26} tilt={[-3, 2, -2, 3][n]}>
            {text}
          </Sticky>
        </div>
      ))}
      <div
        style={{
          position: "absolute",
          left: 478,
          top: top(1) - 36,
          fontFamily: hand,
          fontSize: 38,
          lineHeight: 1,
          color: tone.construct,
          ...on(5),
        }}
      >
        steers
      </div>
      <div
        style={{
          ...box(tone.iac),
          left: 30,
          top: top(2) + 62,
          width: 300,
          height: 92,
          ...on(3, "rise"),
        }}
      >
        <div style={{ fontFamily: serif, fontSize: 30, fontWeight: 600, color: tone.iac }}>
          Durable Objects
        </div>
        <div style={{ fontSize: 21, color: brand.fgMuted }}>where the model lives</div>
      </div>
      <div
        style={{
          ...box(tone.iac),
          left: 434,
          top: top(2) + 62,
          width: 240,
          height: 92,
          ...on(3, "rise"),
        }}
      >
        <div style={{ fontFamily: serif, fontSize: 30, fontWeight: 600, color: tone.iac }}>
          Reports
        </div>
        <div style={{ fontSize: 21, color: brand.fgMuted }}>an S3 bucket</div>
      </div>
    </div>
  );
};

/** What the model needs from the world, and the part of the talk that gives it. */
const WORLD: { x: number; y: number; name: string; what: string; hue: string }[] = [
  {
    x: 0,
    y: 40,
    name: "An outside service",
    what: "fraud scoring, for a policy",
    hue: NOTE.policy,
  },
  { x: 0, y: 400, name: "Encryption keys", what: "to protect personal data", hue: tone.construct },
  { x: 1220, y: 40, name: "A store to write to", what: "a projection fills it", hue: NOTE.event },
  { x: 1220, y: 400, name: "People who ask", what: "a query answers them", hue: NOTE.view },
  { x: 610, y: 590, name: "Somewhere to run", what: "Cloudflare, AWS, GCP, …", hue: tone.runtime },
];
const Grounding: React.FC = () => {
  const BW = 420;
  const BH = 150;
  const M = { x: 560, y: 150, w: 520, h: 330 };
  const mid = { x: M.x + M.w / 2, y: M.y + M.h / 2 };
  // The model alone, then one need at a time, then what joins them.
  const step = useSteps(WORLD.length + 1);
  return (
    <div style={{ position: "relative", width: 1640, height: 750 }}>
      <svg width={1640} height={750} style={{ position: "absolute", inset: 0 }}>
        {WORLD.map((b, i) => {
          const below = b.y > M.y + M.h;
          const left = b.x < M.x;
          const [x1, y1] = below
            ? [mid.x, M.y + M.h]
            : [left ? M.x : M.x + M.w, mid.y + (b.y < mid.y ? -70 : 70)];
          const [x2, y2] = below ? [mid.x, b.y] : [left ? b.x + BW : b.x, b.y + BH / 2];
          return (
            <g key={b.name} style={reveal(step >= i + 1, "fade")}>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={b.hue}
                strokeWidth={3}
                strokeDasharray="10 10"
              />
              <circle cx={x2} cy={y2} r={7} fill={b.hue} />
            </g>
          );
        })}
      </svg>
      <div
        style={{
          position: "absolute",
          left: M.x,
          top: M.y,
          width: M.w,
          height: M.h,
          boxSizing: "border-box",
          borderRadius: 28,
          border: `3px solid ${tone.domain}`,
          background: `color-mix(in srgb, ${tone.domain} 10%, ${brand.bg})`,
          padding: "22px 28px",
        }}
      >
        <div style={{ fontFamily: serif, fontSize: 46, fontWeight: 600, color: tone.domain }}>
          The model
        </div>
        <div style={{ fontSize: 26, color: brand.fgMuted, marginTop: 2 }}>
          declared, verified, and running nowhere
        </div>
        <div style={{ display: "flex", gap: 16, marginTop: 26 }}>
          {(["command", "aggregate", "event", "policy"] as const).map((k, n) => (
            <Sticky key={k} kind={k} w={104} h={104} size={24} tilt={n % 2 ? 2 : -2}>
              {k}
            </Sticky>
          ))}
        </div>
      </div>
      {WORLD.map((b, i) => (
        <div
          key={b.name}
          style={{
            position: "absolute",
            left: b.x,
            top: b.y,
            width: BW,
            height: BH,
            boxSizing: "border-box",
            padding: "22px 28px",
            borderRadius: 16,
            border: `2px solid ${b.hue}`,
            background: brand.bgElevated,
            ...reveal(step >= i + 1),
          }}
        >
          <div style={{ fontFamily: serif, fontSize: 38, fontWeight: 600, color: b.hue }}>
            {b.name}
          </div>
          <div style={{ fontSize: 27, color: brand.fg, marginTop: 4 }}>{b.what}</div>
        </div>
      ))}
      <div
        style={{
          position: "absolute",
          left: 1100,
          top: 600,
          fontFamily: hand,
          fontSize: 46,
          lineHeight: 1.05,
          color: tone.construct,
          ...reveal(step >= WORLD.length + 1, "fade"),
        }}
      >
        every dashed line
        <br />
        is a Layer
      </div>
    </div>
  );
};

/** One subject's key, and the copies of what it sealed. */
const COPIES = ["in the event", "in the state", "in every backup"];
const Shredding: React.FC = () => {
  // Both keys open what they sealed. Then Sam's is deleted.
  const step = useSteps(1);
  const EASE = "all 450ms ease-out";
  return (
    <div style={{ width: 1640 }}>
      <div style={{ display: "flex", marginLeft: 470, marginBottom: 18 }}>
        {COPIES.map((c) => (
          <div
            key={c}
            style={{
              width: 390,
              fontSize: 24,
              letterSpacing: 3,
              textTransform: "uppercase",
              fontWeight: 600,
              color: brand.fgMuted,
            }}
          >
            {c}
          </div>
        ))}
      </div>
      {(
        [
          ["Sam's key", "1 Main St", true],
          ["Alex's key", "2 Side St", false],
        ] as const
      ).map(([key, value, shredded]) => {
        const gone = shredded && step >= 1;
        const sub = gone ? "deleted" : "one key per customer";
        const hue = gone ? tone.bad : tone.construct;
        return (
          <div key={key} style={{ display: "flex", alignItems: "center", marginBottom: 44 }}>
            <div
              style={{
                width: 330,
                boxSizing: "border-box",
                padding: "22px 28px",
                borderRadius: 16,
                border: `3px ${gone ? "dashed" : "solid"} ${hue}`,
                background: `color-mix(in srgb, ${hue} 12%, ${brand.bg})`,
                transition: EASE,
              }}
            >
              <div
                style={{
                  fontFamily: serif,
                  fontSize: 46,
                  fontWeight: 600,
                  color: hue,
                  transition: EASE,
                  textDecoration: gone ? "line-through" : undefined,
                }}
              >
                {key}
              </div>
              <div style={{ fontFamily: hand, fontSize: 38, lineHeight: 1, color: hue }}>{sub}</div>
            </div>
            <div
              style={{
                width: 140,
                height: 3,
                background: hue,
                opacity: gone ? 0.5 : 1,
                transition: EASE,
              }}
            />
            {COPIES.map((c) => (
              <div key={c} style={{ width: 390 }}>
                <div
                  style={{
                    width: 356,
                    boxSizing: "border-box",
                    padding: "18px 22px",
                    borderRadius: 12,
                    border: `2px solid ${gone ? brand.border : hue}`,
                    background: brand.bgElevated,
                    transition: EASE,
                  }}
                >
                  <div style={{ fontFamily: mono, fontSize: 22, color: brand.fgMuted }}>
                    AddressSet
                  </div>
                  <div
                    style={{
                      fontFamily: mono,
                      fontSize: 26,
                      marginTop: 6,
                      color: gone ? brand.fgDim : brand.fg,
                      transition: EASE,
                    }}
                  >
                    {gone ? "8f3a·c21e·70bd·…" : `"${value}"`}
                  </div>
                  <div
                    style={{
                      fontFamily: hand,
                      fontSize: 34,
                      lineHeight: 1.1,
                      marginTop: 4,
                      color: hue,
                    }}
                  >
                    {gone ? "can't be opened" : "opens"}
                  </div>
                </div>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
};

export const slides: Slide[] = [
  {
    id: "title",
    heading: "Declare it. Verify it. Deploy it.",
    notes:
      "Hi, I'm Sam, I created Alchemy. Today I want to talk about the vision behind Alchemy Domain, and how it fits with Alchemy's infrastructure so you can build production-ready systems very quickly. I was going to talk about the effectful constructor. Then I met a lot of you, went home last night, and reworked it. So let's see how this goes. I want to start with the boring part of software. Or what we used to call boring.",
    body: () => (
      // "Verify it." sits on the middle of the slide; the rest hangs below without moving it.
      <div style={{ textAlign: "center", position: "relative", top: 40 }}>
        <div style={{ fontFamily: serif, fontSize: 124, fontWeight: 600, lineHeight: 1.05 }}>
          Declare it.
          <br />
          <C t="good">Verify it.</C>
          <br />
          <C t="runtime">Deploy it.</C>
        </div>
        <div
          style={{
            position: "absolute",
            top: "100%",
            left: "50%",
            transform: "translateX(-50%)",
            whiteSpace: "nowrap",
          }}
        >
          <div style={{ fontSize: 38, color: brand.fgMuted, marginTop: 56 }}>
            from a wall of sticky notes to a running system
          </div>
          <div style={{ fontFamily: mono, fontSize: 26, color: brand.fgDim, marginTop: 84 }}>
            Sam Goodwin · Alchemy · Effect Days 2026
          </div>
        </div>
      </div>
    ),
  },

  // ── The room ───────────────────────────────────────────────────────────
  {
    id: "sides",
    center: true,
    act: ROOM,
    title: "Every business has two sides of the table",
    heading: "Every business has two sides of the table",
    notes:
      "First, some context, because this problem exists in pretty much every business. On one side of the table, the business: the people who know what the system should do. They talk about customers, withdrawals, fraud, refunds. On the other side, the engineers: the people who know how to build it. They talk about locks, queues, databases, retries. And they have to agree on what the system does, but they don't share the words for it. So there's friction right in the middle. Here's how that usually goes.",
    build: "The business first, then the engineers, then the line between them, crossed out.",
    body: () => <Bridge alone />,
  },
  {
    id: "room",
    center: true,
    act: ROOM,
    title: "A meeting you've sat through",
    heading: "A meeting you've sat through",
    notes:
      "So imagine the meeting. The manager says: when a customer takes out more than they have, refuse it. And an engineer says: is that a row lock or optimistic concurrency? The manager says: and tell them their balance. And the engineers are now arguing with each other about which database, and whether it needs a queue. The manager isn't in that conversation any more. They just want the system to work this way. Both sides are right, and they're talking past each other.",
    build: "Bubbles arrive one at a time. The engineers' ones overlap each other.",
    body: () => (
      <div style={{ width: 1640 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: 24,
            letterSpacing: 3,
            textTransform: "uppercase",
            fontWeight: 600,
            marginBottom: 22,
          }}
        >
          <span style={{ color: tone.domain }}>the business</span>
          <span style={{ color: tone.runtime }}>the engineers</span>
        </div>
        <Col gap={20}>
          {SAID.map((s, i) => (
            <Reveal key={s.text} at={i} how={s.who === "engineers" ? "right" : "left"}>
              <Bubble who={s.who}>{s.text}</Bubble>
            </Reveal>
          ))}
        </Col>
      </div>
    ),
  },
  {
    id: "bridge",
    center: true,
    act: ROOM,
    title: "So consultants sold a workshop: Event Storming",
    heading: "So consultants sold a workshop: Event Storming",
    notes:
      "Same two sides of the table: different concerns, different language. And out of the boring part of software, the consulting part, came a workshop for exactly this. It's called Event Storming, and consultants sold it. The whole point of it is a common language: one the business and the engineers can both speak.",
    build: "The two sides first. Then the workshop between them, then what it gives them.",
    body: () => <Bridge />,
  },
  {
    id: "storming",
    center: true,
    act: ROOM,
    title: "Everyone at one wall, saying what happens",
    heading: "Everyone at one wall, saying what happens",
    notes:
      "Here's how it works. You take the databases away. You put everyone in front of a wall with sticky notes, and you only talk about what happens in the business. Time runs left to right: what happens first is on the left. Orange is an event: something that happened, in the past tense. Money withdrawn. Blue is a command: something someone asks for. Yellow is the object it happens to, the account, and it's the one that decides. Green is what people look at. Purple is a policy: whenever this happens, do that. And it works, because both sides speak the language of the wall. The engineers can finally talk to the business.",
    build: "Stick the notes on one at a time, in the order a workshop would.",
    body: () => (
      <Col gap={28} align="center">
        <div style={{ position: "relative", width: 1440, height: 590 }}>
          {/* Left to right is time: the order things happen in. */}
          <svg width={1440} height={590} style={{ position: "absolute", inset: 0 }}>
            <line x1={0} y1={566} x2={1412} y2={566} stroke={brand.fgDim} strokeWidth={4} />
            <path d="M 1440 566 L 1408 550 L 1408 582 z" fill={brand.fgDim} />
          </svg>
          <div
            style={{
              position: "absolute",
              left: 0,
              top: 512,
              fontFamily: hand,
              fontSize: 38,
              color: brand.fgMuted,
            }}
          >
            time
          </div>
          {WALL.map((n, i) => (
            <Reveal
              key={n.text}
              at={i}
              how="slap"
              style={{ position: "absolute", left: n.x, top: n.y }}
            >
              <Sticky kind={n.kind} tilt={n.tilt} size={n.text.length > 24 ? 33 : 42}>
                {n.text}
              </Sticky>
            </Reveal>
          ))}
        </div>
        <div style={{ display: "flex", gap: 40, fontSize: 28 }}>
          {/* Each colour is explained when its first note goes up, in that order. */}
          {LEGEND.map(([kind, what]) => ({
            kind,
            what,
            at: WALL.findIndex((n) => n.kind === kind),
          }))
            .sort((a, b) => a.at - b.at)
            .map(({ kind, what, at }) => (
              <Reveal key={kind} at={at} how="fade" style={{ whiteSpace: "nowrap" }}>
                <span style={{ color: NOTE[kind] }}>■</span> {what}
              </Reveal>
            ))}
        </div>
      </Col>
    ),
  },
  {
    id: "given-when-then",
    center: true,
    act: ROOM,
    title: "It works because people already talk this way: given, when, then",
    heading: "It works because people already talk this way: given, when, then",
    notes:
      "And the reason it works is that it's how people already describe a system. Nobody says: update the balance column. They say: given an account with 50 in it, when the customer withdraws 80, then it's refused, because they only have 50. Given, when, then. The given is the state things are in: the account, with 50 in it. The when is what someone asks for: a command. The then is what comes of it: an event, or a refusal. Everything the business knows about how it works can be said in sentences of that shape.",
    build: "One line at a time, with the note it becomes.",
    body: () => <Sentence rows={SENTENCE} />,
  },
  {
    id: "twist",
    center: true,
    act: ROOM,
    title: "You used to be the engineer. Now you're the business",
    heading: "You used to be the engineer. Now you're the business",
    notes:
      "Now, this used to be a niche. It took a particular kind of consultant engineer to care about this stuff. But look at what's happened. Before, the business said what should happen, and you, the engineer, built it. Now you're the one saying what should happen, and an agent builds it. You changed seats. You're the manager now. So you sit there describing how the system should behave, and the agent tries to turn that into working software. And without something to hold on to, it trips over itself.",
    build: "The 2013 row first. Then it fades, and the seats are relabelled.",
    body: () => <Inverted />,
  },
  {
    id: "stack",
    center: true,
    title: "Alchemy: say what you want at every layer, and have it checked",
    heading: "Alchemy: say what you want at every layer, and have it checked",
    notes:
      "That's what Alchemy is for. It's a declarative programming framework for the whole stack. You declare what you want: the infrastructure at the bottom, the business domain in the middle, and AI on top. And because it's declared, something other than you can verify it. I'm not going to cover the AI layer today, there isn't time. We'll do the bottom two.",
    body: () => <Layers active={["domain", "infra"]} what={{ ai: "another talk" }} />,
  },

  // ── Domain ─────────────────────────────────────────────────────────────
  {
    id: "layer-domain",
    center: true,
    title: "We'll start in the middle, with the domain",
    heading: "We'll start in the middle, with the domain",
    notes:
      "And we'll start in the middle, with the domain, because that's where the sentences from the wall go. Infrastructure comes later, when the model needs it.",
    build: "The slide before, with only the domain lit.",
    body: () => <Layers active="domain" what={{ ai: "another talk" }} />,
  },
  {
    id: "wall-code",
    center: true,
    act: `${DOMAIN} · declare`,
    title: "Alchemy Domain: every note on the wall is a declaration",
    heading: "Alchemy Domain: every note on the wall is a declaration",
    notes:
      "So let's start with Alchemy Domain. Here's the wall from the workshop again, and under each note is what it is in code. The blue note is a Domain.Command. The yellow one is a Domain.Aggregate. Orange is a Domain.Event, green is a Domain.View, purple is a Domain.Policy. That's the whole idea: the way you'd map a system out on a wall maps directly onto code. Nobody translates it into something else. Let's go through them with the sentence we had.",
    build: "The wall first, as it was. Then the name appears under each note.",
    body: () => (
      <div style={{ position: "relative", width: 1440, height: 580 }}>
        {WALL.map((n, i) => (
          <div key={n.text} style={{ position: "absolute", left: n.x, top: n.y, width: 250 }}>
            <Sticky kind={n.kind} tilt={n.tilt} size={n.text.length > 24 ? 33 : 42}>
              {n.text}
            </Sticky>
            <Reveal
              at={i + 1}
              style={{
                marginTop: 18,
                textAlign: "center",
                fontFamily: mono,
                fontSize: 25,
                whiteSpace: "nowrap",
                color: NOTE[n.kind],
              }}
            >
              Domain.{n.kind[0]!.toUpperCase() + n.kind.slice(1)}
            </Reveal>
          </div>
        ))}
      </div>
    ),
  },
  {
    id: "command",
    act: `${DOMAIN} · declare`,
    title: '"When they withdraw…": a command, then an event or a refusal',
    heading: '"When they withdraw…": a command, then an event or a refusal',
    notes:
      "When the customer withdraws 80. In Alchemy that's just schemas. A command, WithdrawMoney: what it carries, which events it may record, how it can be refused. Then an event, MoneyWithdrawn, in the past tense, because it's a fact. And an error, which I call a rejection: InsufficientFunds, and it carries the evidence. These are the business's words. Read the names to the manager in that meeting and they'd say: yes, that's what happens.",
    body: () => (
      <Noted
        code={K.COMMAND}
        size={23}
        w={190}
        tints={[
          { lines: [1, 6], t: "runtime" },
          { lines: [8, 11], t: "domain" },
          { lines: [13, 16], t: "bad" },
        ]}
        pins={[
          {
            find: "Domain.Command(",
            kind: "command",
            text: "Withdraw money",
            say: "when: it can be refused",
          },
          {
            find: "Domain.Event(",
            kind: "event",
            text: "Money withdrawn",
            say: "then: a fact, past tense",
          },
          {
            find: "Domain.Rejection(",
            kind: "rejection",
            text: "Insufficient funds",
            say: "or: a refusal, with the evidence",
          },
        ]}
      />
    ),
  },
  keep("rules", {
    act: `${DOMAIN} · declare`,
    title: '"Given the account, when they withdraw, then refuse it or record it"',
    notes:
      "Then we take those and define an aggregate. Aggregate is a fancy word. Think of it as a domain object: one piece of state you can address by key, with a state machine over it, and a boundary inside which everything is consistent. And how it changes is a pure function. It takes the current state and a command, and returns either a rejection or the events. That's decide. And then evolve takes each event and moves the state on: money withdrawn, so the balance is what the event says it is. So the state is only ever what the events add up to. That's the given in our sentence: given the account, when a withdrawal, then refuse it or record it. And notice there's no yield anywhere. No database, no dependencies. Hold on to that.",
    body: () => (
      <Noted
        code={K.AGGREGATE}
        size={20}
        tints={[
          { lines: [5, 15], t: "domain" },
          { lines: [16, 21], t: "runtime" },
        ]}
        pins={[
          {
            find: "Domain.Aggregate(",
            kind: "aggregate",
            text: "Account",
            say: "the object that decides",
          },
          {
            find: "WithdrawMoney: (account, cmd)",
            kind: "command",
            text: "Withdraw money",
            say: "given the state, when this",
          },
          {
            find: "new InsufficientFunds",
            kind: "rejection",
            text: "Insufficient funds",
            say: "then refuse it",
          },
          {
            find: "new MoneyWithdrawn",
            kind: "event",
            text: "Money withdrawn",
            say: "or record it",
          },
          {
            find: "MoneyWithdrawn: (account, event)",
            kind: "aggregate",
            text: "Account",
            say: "and the event moves the state on. No yield: it\u2019s pure",
          },
        ]}
        w={180}
        h={96}
      />
    ),
  }),
  keep("story", {
    act: `${DOMAIN} · verify`,
    title: '"Given 50, when Sam withdraws 80, it\'s refused", as a test',
    notes:
      "Now, when I'm sitting there saying this to my agent, it turns into those definitions. But more interestingly, it turns directly into this. A story test. Given an account with 50 in it. When Sam withdraws 80. It's rejected: balance 50, requested 80. That's the sentence from the meeting, and it runs against the real model, in memory, with nothing deployed. Back in that meeting I could have handed this to the manager. And the manager is you now. So the agent hands you this, and you look at it and say: yes, that's what I meant. Agents are very good at writing these, and they're very easy for a human to review.",
    body: () => (
      <Noted
        code={K.STORY}
        size={24}
        pins={[
          { find: "Story.given", kind: "event", text: "Money deposited", say: "given" },
          { find: "Story.when", kind: "command", text: "Withdraw money", say: "when" },
          { find: "Story.rejected", kind: "rejection", text: "Insufficient funds", say: "then" },
        ]}
        w={170}
        h={92}
      />
    ),
  }),
  {
    id: "whenever",
    center: true,
    act: `${DOMAIN} · declare`,
    title: "Some rules start with something that happened: a policy",
    heading: "Some rules start with something that happened: a policy",
    notes:
      "So far, every sentence started with someone asking for something. But the business says another kind of sentence. Whenever daily outflow is exceeded, then review it for fraud, and if it's risky, freeze the account. Nobody asked for that. Something happened: that's an event. The business reacts to it: that's a policy, the purple note. And the way it reacts is by sending a command, just like a customer would. Whenever this happens, then do that.",
    build: "One line at a time, with the note it becomes.",
    body: () => <Sentence rows={WHENEVER} />,
  },
  {
    id: "flywheel",
    center: true,
    act: `${DOMAIN} · declare`,
    title: "Whenever something happens, a policy sends the next command",
    heading: "Whenever something happens, a policy sends the next command",
    notes:
      "And here's what that does to the model. Watch it go round. A command comes in: withdraw money. The account decides, and records an event: daily outflow exceeded. That event triggers the policy: fraud review. And the policy sends a command of its own: freeze account. Which goes back round to the account, which decides, and records another event. So it's a flywheel. Commands record events, events trigger policies, policies send commands. That's an event-driven state machine, and nobody wrote a state machine. All you wrote were the sentences.",
    build:
      "One note a step, each with the arrow into it. Then the policy's command lands on the first. Then the words in the middle.",
    body: () => <Flywheel />,
  },
  keep("policy", {
    act: `${DOMAIN} · declare`,
    title: '"Whenever daily outflow is exceeded, then review it for fraud"',
    notes:
      "Here's that policy in code. Whenever this event happens: daily outflow exceeded. Then do this: score it, and if it's risky, send a command, freeze the account. And notice where the outside world is. The sentence is the declaration. The fraud service is in a Layer.",
    body: () => (
      <Noted
        code={K.POLICY_LIVE}
        size={21}
        tints={[
          { lines: [1, 4], t: "ai" },
          { lines: [8, 9], t: "construct" },
        ]}
        marks={[{ find: "yield* FraudCheck", t: "construct" }]}
        pins={[
          {
            find: "Domain.Policy(",
            kind: "policy",
            text: "Whenever daily outflow is exceeded, review for fraud",
            say: "whenever…, then…",
          },
          {
            find: "on: [DailyOutflowExceeded]",
            kind: "event",
            text: "Daily outflow exceeded",
            say: "whenever this happens",
          },
          {
            find: "new FreezeAccount",
            kind: "command",
            text: "Freeze account",
            say: "then do this",
          },
        ]}
        h={140}
      />
    ),
  }),
  {
    id: "saga-loop",
    center: true,
    act: `${DOMAIN} · declare`,
    title: "A saga is a policy with steps, and its steps go round the same loop",
    heading: "A saga is a policy with steps, and its steps go round the same loop",
    notes:
      "And then the business says something with several steps in it. When money moves between two accounts: debit one, then credit the other. And if the credit fails, undo the debit. That's two accounts, so no one account can decide it. It's still the same loop. Someone requests a transfer: a command. The transfer records it: an event, transfer requested. A policy reacts: execute it. But this time the policy doesn't send one command, it starts a saga. And every step of the saga is just a command, round the same loop. Debit Sam's account. Credit Alex's account. And if the credit is refused, refund Sam. Each account decides for itself, exactly like before. A saga is a policy with steps.",
    build:
      "The loop's first four notes. Then the saga. Then each step, the refund last, dashed in red.",
    body: () => <SagaLoop />,
  },
  keep("saga", {
    act: `${DOMAIN} · declare`,
    title: '"When money moves: debit, then credit. If that fails, undo it"',
    notes:
      "Here's that saga in code. Read it like the sentence. When a transfer starts. Then debit the sender. And if anything after this fails, here's how to undo it: a refund. Then credit the receiver. You didn't write the error handling. You declared what undoing means, and it runs as an Effect workflow, so each step happens once, even if the process restarts.",
    body: () => (
      <Code
        code={K.SAGA}
        size={20}
        labelWidth={440}
        tints={[
          { lines: [6, 9], t: "runtime" },
          { lines: [10, 17], t: "bad" },
          { lines: [19, 22], t: "runtime" },
        ]}
        marks={[
          {
            find: "Effect.fn(function* ({ key, from, to, amount })",
            t: "construct",
            label: "when money moves",
          },
          { find: 'name: "debit"', t: "runtime", label: "then debit one account" },
          {
            find: "ExecuteTransfer.withCompensation(",
            t: "bad",
            label: "if a later step fails, undo it",
          },
          { find: 'name: "credit"', t: "runtime", label: "then credit the other" },
        ]}
      />
    ),
  }),
  {
    id: "every-case",
    center: true,
    act: `${DOMAIN} · verify`,
    title: "Some things the business says aren't examples. They're rules",
    heading: "Some things the business says aren't examples. They're rules",
    notes:
      "Here's where it gets interesting. Everything so far has been an example. A story checks one case: given 50, when Sam takes 80, it's refused. That's one dot. But then the business leader says: an account must never be overdrawn. Don't you dare. That's not an example. It's a promise about every case: every balance, every amount, every order of commands, including the ones nobody thought to write a story for. You can't test every case. So it has to be verified.",
    build:
      "The story's one case. Then the rule lights every case, rippling out from it. Then the line under them.",
    body: () => <Cases />,
  },
  keep("invariants", {
    act: `${DOMAIN} · verify`,
    title: '"An account must never be overdrawn", written down as an invariant',
    body: () => <Rules labelled />,
    notes:
      "So you write it down, as an invariant on the aggregate, next to the decision it's about. And you ask for it to be verified as part of your tests: one line.",
  }),
  {
    id: "proved",
    act: `${DOMAIN} · verify`,
    title: "Run it, and a solver reads the decision: every branch, every input",
    heading: "Run it, and a solver reads the decision: every branch, every input",
    notes:
      "And here's how it's checked. Remember the aggregate is a pure function, so a solver can read it. It takes the rule, never overdrawn, and walks the decision. First branch: the account isn't open. That's refused, nothing changes, the rule holds. Second branch: the amount is more than the balance. Refused again, nothing changes. Third branch: the amount is at most the balance, so the balance minus the amount can't go below zero. That's every branch, so the rule holds for every state and every input. Nobody picked an amount to withdraw. Then the other rules, and the ones that span accounts, which it checks by running every sequence of commands.",
    build: "The rule lights up and each branch of the decision is ticked. Then the report.",
    body: () => <Proving />,
  },
  {
    id: "broken",
    act: `${DOMAIN} · verify`,
    title: "And when you get it wrong, it finds the story that breaks the rule",
    heading: "And when you get it wrong, it finds the story that breaks the rule",
    notes:
      "And if you mess up, or your agent does, the invariant finds you. You don't just get a red cross. You get the shortest sequence of commands that breaks the rule. Here a shop says no order is ever held, and a policy holds one whenever the risk service says it's risky. And then it writes that sequence out as a story. Same given, when, then. So that goes straight back to your agent. It pastes the story in as a regression test, fixes the code, and runs it again. Everything started as a sentence someone said, and every step from there is checked.",
    body: () => <Report />,
  },

  {
    id: "grounding",
    center: true,
    act: `${DOMAIN} · deploy`,
    title: "So far it's only a model. Now it has to live in the world",
    heading: "So far it's only a model. Now it has to live in the world",
    notes:
      "OK, great. I've got this little domain model. It's declared, it's verified, and it's completely isolated. It isn't running anywhere, and it isn't connected to anything. Until it is, it's theoretical. So now I need to ground it in the world. It needs somewhere to run. It needs a store to write its events to, and a way for people to ask it questions. That policy needs a real fraud service. And those privacy rules need real keys. In Alchemy, every one of those connections is a Layer. Let's plug them in, one at a time.",
    build: "The model alone first. Then each box arrives, and its dashed line reaches in.",
    body: () => <Grounding />,
  },

  {
    id: "descent",
    center: true,
    act: `${DOMAIN} · deploy`,
    title: "Every one of those lines is a Layer, and a Layer reaches down",
    heading: "Every one of those lines is a Layer, and a Layer reaches down",
    notes:
      "And this is where the bottom of the stack comes in. Up here is what the business said. Down here is the real world: what it runs on, and what it talks to. The thing that joins them is a Layer. So for the rest of this talk we're going to walk downwards. Each time the model needs something real, we'll plug in a Layer, and each time we'll see a bit more infrastructure, until we're standing on the bottom layer.",
    body: () => <Descent />,
  },

  // ── The domain, on infrastructure ──────────────────────────────────────
  {
    id: "platforms",
    act: `${DOMAIN} · deploy`,
    title: "First, where does it live? An actor platform, and a cloud to host it",
    heading: "First, where does it live? An actor platform, and a cloud to host it",
    notes:
      "First: where is it going to live? What actually turns this model into a working system? Every account needs a home of its own: something single-threaded, with its own storage. That's an actor. So we need an actor framework, and that's one Layer. Cloudflare Durable Objects. Rivet. Effect Cluster. Or workerd, or memory for tests. And then those actors need a cloud to host them, and that's a Layer too. ECS on AWS, Compute Engine on GCP, Fly, Kubernetes, Hetzner. Swap a line and it lives somewhere else. The model, its stories and its proofs don't change.",
    body: () => (
      <Col gap={22} align="flex-start">
        <Diff lines={SWAP} size={25} width={1020} />
        <Diff lines={CLOUD} size={25} width={1020} from={5} />
      </Col>
    ),
  },
  {
    id: "outflow",
    center: true,
    act: `${DOMAIN} · deploy`,
    title: "Sooner or later, the events have to go somewhere else",
    heading: "Sooner or later, the events have to go somewhere else",
    notes:
      "Next: the model records events, and sooner or later they have to leave it. Some other system needs them. Say a ledger in a database, because that store is good at one particular query. That's a projection: it takes the events, and writes them somewhere. And it doesn't have to be one place. A search index, so support can find things. Another team's queue, a webhook, a data warehouse. Events in, anything out, and the model never knows where they go.",
    build:
      "The events. Then the projection and the ledger table. Then the other places, dashed. Then the line under them.",
    body: () => <Outflow />,
  },
  keep("projection", {
    act: `${DOMAIN} · deploy`,
    title: '"Whenever money moves, write it to the ledger"',
    notes:
      "Here's the ledger projection in code. You declare which events it takes. And you implement it as a Layer: grab your LedgerStore, take a batch of events, write them. That's it.",
  }),
  {
    id: "ledger-store",
    act: `${DOMAIN} · deploy`,
    title: "The ledger store is an interface, and a Layer puts it on DynamoDB",
    heading: "The ledger store is an interface, and a Layer puts it on DynamoDB",
    notes:
      "So what is that LedgerStore? In the domain it's just an interface: record some rows, read an account's page. The model doesn't know more than that. And here's a Layer that makes it real, on AWS. First real infrastructure of the talk. It declares a DynamoDB table. That's a resource. It asks for the right to put items in it, and the right to query it. Those are bindings. And it returns the two methods, closing over them. So the Layer carries its own infrastructure with it. Provide this Layer, and you get the table.",
    body: () => (
      <Col gap={22} align="flex-start">
        <Code
          code={K.LEDGER_PORT}
          size={22}
          labelWidth={400}
          marks={[
            { find: "Context.Service<LedgerStore", t: "domain", label: "all the model knows" },
          ]}
        />
        <Code
          code={K.LEDGER_DYNAMO}
          size={22}
          labelWidth={400}
          from={2}
          tints={[{ lines: [4, 8], t: "iac" }]}
          marks={[
            { find: "AWS.DynamoDB.Table(", t: "iac", label: "a resource: a real table" },
            {
              find: "AWS.DynamoDB.PutItem(table)",
              t: "construct",
              label: "a binding: the right to write to it",
            },
            {
              find: "AWS.DynamoDB.Query(table)",
              t: "construct",
              label: "a binding: the right to read from it",
            },
            { find: "record: (rows)", t: "runtime", label: "what runs, per batch" },
          ]}
        />
      </Col>
    ),
  },
  {
    id: "ledger-derived",
    act: `${INFRA} · declare`,
    title: "And the configuration comes from that code. Nobody writes it",
    heading: "And the configuration comes from that code. Nobody writes it",
    notes:
      "And here's what you get for declaring it that way. You've all written the YAML on the right by hand, and then kept it in step with the code. Here nobody writes it. The resource becomes a DynamoDB table with those keys. The two bindings become an IAM policy on whatever runs this Layer: allow PutItem and Query, on this one table, and nothing else. It comes from the code, so it can't drift from the code. And least privilege isn't something you review afterwards. It's what you get by default.",
    body: () => (
      <Derived
        above={K.LEDGER_PORT}
        code={K.LEDGER_DYNAMO}
        size={22}
        note="derived, so it can’t drift"
        cards={[
          {
            find: "AWS.DynamoDB.Table(",
            title: "resource",
            t: "iac",
            lines: [
              ["Ledger:", ""],
              ["  Type: ", "AWS::DynamoDB::Table"],
              ["  KeySchema: ", "account, seq"],
            ],
          },
          {
            find: "AWS.DynamoDB.PutItem(table)",
            also: "AWS.DynamoDB.Query(table)",
            title: "IAM policy",
            t: "construct",
            lines: [
              ["- Effect: ", "Allow"],
              ["  Action:", ""],
              ["    - ", "dynamodb:PutItem"],
              ["    - ", "dynamodb:Query"],
              ["  Resource: ", "!GetAtt Ledger.Arn"],
            ],
          },
        ]}
      />
    ),
  },
  {
    id: "ledger-typed",
    act: `${INFRA} · verify`,
    title: "The type checker verifies it: the wrong access won't compile",
    heading: "The type checker verifies it: the wrong access won't compile",
    notes:
      "And this is verified too, by the type checker. Say I get it wrong, or my agent does, and we ask for GetItem where we meant PutItem. Two things happen. The policy follows the code: PutItem is gone, GetItem is there. And the code stops compiling, because what GetItem hands back takes a key, not an item. So the policy and the code can't disagree, in either direction. Nothing can quietly use access it didn't ask for, and you find out in the editor, not in production with an access denied. Least privilege isn't reviewed afterwards. It's a type error.",
    build: "PutItem is already GetItem, and the policy has followed. One step brings the error.",
    body: () => <Guarded />,
  },
  {
    id: "ledger-s3",
    act: `${INFRA} · deploy`,
    title: "Swap the Layer, and the store moves, with its resources and its policy",
    heading: "Swap the Layer, and the store moves, with its resources and its policy",
    notes:
      "And because it's a Layer, it's swappable. Same LedgerStore interface, a different implementation: each row an object in S3. Provide this Layer instead, and the table is gone. You get a bucket. The policy changes with it: put an object, list the bucket. The model didn't change, the projection didn't change, the query didn't change. You swapped one Layer, and the infrastructure and its permissions came with it.",
    build: "The S3 Layer in place of the DynamoDB one. Then its bucket, then its policy.",
    body: () => (
      <Derived
        above={K.LEDGER_PORT}
        code={K.LEDGER_S3}
        size={22}
        tints={[{ lines: [4, 4], t: "iac" }]}
        cards={[
          {
            find: "AWS.S3.Bucket(",
            title: "resource",
            t: "iac",
            lines: [
              ["Ledger:", ""],
              ["  Type: ", "AWS::S3::Bucket"],
            ],
          },
          {
            find: "AWS.S3.PutObject(bucket)",
            also: "AWS.S3.ListObjectsV2(bucket)",
            title: "IAM policy",
            t: "construct",
            lines: [
              ["- Effect: ", "Allow"],
              ["  Action:", ""],
              ["    - ", "s3:PutObject"],
              ["    - ", "s3:ListBucket"],
              ["  Resource: ", "!GetAtt Ledger.Arn"],
            ],
          },
        ]}
      />
    ),
  },
  {
    id: "asking",
    center: true,
    act: `${DOMAIN} · deploy`,
    title: "And when someone asks, a query reads what the projection wrote",
    heading: "And when someone asks, a query reads what the projection wrote",
    notes:
      "And to go full circle, the read side. The projection has been filling that ledger table with every deposit and withdrawal. Now a customer opens the app and says: show me my ledger. That's a query. It doesn't touch the account at all. It reads the table the projection wrote, and hands back a page of rows. And because the projection runs a little behind, the query can wait until it has caught up, so you never see your own withdrawal missing.",
    build:
      "The write side from before. Then the customer asks and the query reads. Then the rows come back. Then the line on the left.",
    body: () => <Asking />,
  },
  {
    id: "query",
    act: `${DOMAIN} · deploy`,
    title: '"When a customer asks, show them their ledger"',
    heading: '"When a customer asks, show them their ledger"',
    notes:
      "Here's that query in code. You declare what it takes and what it returns, and the Layer reads through the very LedgerStore the projection writes to. waitsFor says: don't answer until the ledger has caught up. So that's a read-only interface someone can call, over a store you chose. And LedgerStore itself is just an interface. A Layer puts it on D1, or Postgres, or memory in a story.",
    body: () => (
      <Code
        code={K.QUERY}
        size={27}
        labelWidth={440}
        marks={[
          { find: "Domain.Query(", t: "domain", label: "what it takes, and what it returns" },
          { find: "waitsFor: [Ledger]", t: "domain", label: "after the projection has caught up" },
          {
            find: "yield* LedgerStore",
            t: "construct",
            label: "the store the projection writes to",
          },
        ]}
      />
    ),
  },
  {
    id: "forget",
    center: true,
    act: `${DOMAIN} · deploy`,
    title: '"When a customer asks to be forgotten, forget them"',
    heading: '"When a customer asks to be forgotten, forget them"',
    notes:
      "There are other things a business has to say about its system, and privacy is a big one. Say legal walks into the room: when a customer asks to be forgotten, forget them. That's GDPR, or CCPA. And the engineers panic. Sam set his address once, and it was recorded as an event. Events are facts: you never change them. And from that one event it's been copied everywhere: into the account's state, the search index, the warehouse, last night's backup. So how do you forget something you're not allowed to change, and that's copied everywhere?",
    build:
      "Legal's sentence. Then the event and its copies. Then the event turns out to be unchangeable, and the question.",
    body: () => <Forget />,
  },
  {
    id: "shredding",
    center: true,
    act: `${DOMAIN} · deploy`,
    title: "Every customer gets a key. Delete the key, and every copy is gone",
    heading: "Every customer gets a key. Delete the key, and every copy is gone",
    notes:
      "So here's the idea. Every customer, every subject, gets a key of their own. Everything personal about them is encrypted under it: in the event, in the state, in last night's backup. So to forget Sam, you don't go hunting for every copy. You delete one key. Every copy is still there, and none of them can be opened. Alex is untouched. That's called crypto-shredding, and it's a common way to meet a GDPR deletion request.",
    build: "Both rows open. Then Sam's key is struck out, and Sam's three copies go dark.",
    body: () => <Shredding />,
  },
  {
    id: "sealed",
    act: `${DOMAIN} · deploy`,
    title: "So anything personal is sealed under the customer's own key",
    heading: "So anything personal is sealed under the customer's own key",
    notes:
      "And here's how you declare it. An address is a Domain.Sealed. You put it in your schema like any other field. It's encrypted under the key that belongs to that one customer. The model stores it and carries it, and can't read it.",
    body: () => (
      <Noted
        code={K.SEALED}
        size={26}
        marks={[{ find: "Domain.Sealed(Schema.String)", t: "construct" }]}
        pins={[
          {
            find: "extends Domain.Event(",
            kind: "event",
            text: "Address set",
            say: "recorded sealed: the model can\u2019t read it",
          },
          { find: "extends Domain.Command(", kind: "command", text: "Set address" },
        ]}
        w={180}
        h={130}
      />
    ),
  },
  {
    id: "shred",
    act: `${DOMAIN} · deploy`,
    title: '"…then shred their key": one step of a saga',
    heading: '"…then shred their key": one step of a saga',
    notes:
      "So in code, forgetting a customer is one step of a saga, the workflow we saw before. It gets the Vault, which holds the keys, and the step shreds this customer's key. It's an Activity, so it's durable: it happens once, even if the process restarts.",
    body: () => (
      <Code
        code={K.SHRED}
        size={28}
        labelWidth={460}
        marks={[
          { find: "yield* Domain.Vault", t: "construct", label: "where the keys are: a Layer" },
          { find: "Activity.make", t: "runtime", label: "a durable step of an Effect workflow" },
          { find: "vault.shred(key)", t: "bad", label: "delete the customer's key" },
        ]}
      />
    ),
  },
  {
    id: "shred-story",
    act: `${DOMAIN} · verify`,
    title: '"Given an address, when the key is shredded, then nothing opens"',
    heading: '"Given an address, when the key is shredded, then nothing opens"',
    notes:
      "And you can say that as a story too. When Sam sets an address, the query returns it. When Sam's key is shredded, the query returns nothing. You could read that to the lawyer.",
    body: () => (
      <Code
        code={K.SHRED_STORY}
        size={24}
        labelWidth={330}
        marks={[
          { find: "Story.when", t: "runtime", label: "when Sam sets an address" },
          { find: '{ address: "1 Main St" }),', t: "good", label: "then it opens" },
          { find: "Story.shred(sam)", t: "bad", label: "when the key is shredded" },
          { find: "{ address: null }", t: "good", label: "then nothing opens" },
        ]}
      />
    ),
  },
  {
    id: "keys",
    act: `${DOMAIN} · deploy`,
    title: "Where the keys live is your choice: a Layer",
    heading: "Where the keys live is your choice: a Layer",
    notes:
      "And this is where infrastructure comes back in. Where do those keys live? You choose, and it's a Layer. In that story they were in memory. If you're smart, you store them in DynamoDB and have KMS make and wrap each customer's key. Or Firestore and Cloud KMS. Or Cloudflare, or Postgres. It's very declarative: you're just saying, I want Dynamo to store the keys and KMS to manage them. The sentence from legal didn't change, and neither did the model.",
    body: () => <Diff lines={KEYS} size={25} width={1160} />,
  },
  {
    id: "vault-aws",
    act: `${DOMAIN} · deploy`,
    title: "And on AWS, that Layer brings a table, a key, and five bindings",
    heading: "And on AWS, that Layer brings a table, a key, and five bindings",
    notes:
      "Here's the AWS one in full, and look what's in it. A DynamoDB table. A KMS key. Those are resources: real infrastructure, declared right here next to the Layer that uses them. And at the bottom, the access it needs: get, put and delete an item, generate a data key, decrypt. Those are bindings. Nobody wrote an IAM policy, and nobody wrote any YAML. So a privacy rule that started as a sentence from legal ends up as a KMS key with exactly the right permissions. To see how, we have to go down a layer.",
    body: () => (
      <Derived
        code={K.VAULT_AWS}
        size={20}
        cardWidth={640}
        tints={[
          { lines: [1, 5], t: "iac" },
          { lines: [16, 20], t: "construct" },
        ]}
        cards={[
          {
            find: "AWS.DynamoDB.Table(",
            also: "AWS.KMS.Key(",
            title: "resources",
            t: "iac",
            lines: [
              ["VaultKeys:", ""],
              ["  Type: ", "AWS::DynamoDB::Table"],
              ["VaultRootKey:", ""],
              ["  Type: ", "AWS::KMS::Key"],
            ],
          },
          {
            find: "AWS.DynamoDB.GetItemHttp",
            also: "AWS.KMS.DecryptHttp",
            title: "IAM policy",
            t: "construct",
            lines: [
              ["- Action: ", "dynamodb:GetItem"],
              ["          ", "dynamodb:PutItem"],
              ["          ", "dynamodb:DeleteItem"],
              ["  Resource: ", "!GetAtt VaultKeys.Arn"],
              ["- Action: ", "kms:GenerateDataKey"],
              ["          ", "kms:Decrypt"],
              ["  Resource: ", "!GetAtt VaultRootKey.Arn"],
            ],
          },
        ]}
      />
    ),
  },

  // ── Infrastructure ─────────────────────────────────────────────────────
  keep("layer-infra", {
    title: "And that's the bottom layer: infrastructure, declared like everything else",
    notes:
      "So we've landed on the bottom layer. Everything we just plugged in, the platform, the ledger's database, the keys, is infrastructure: resources, and the bindings between them. It's declared just like the domain is, and we've seen the type checker check it. So let's deploy it.",
  }),
  {
    id: "reconcile",
    act: `${INFRA} · deploy`,
    title: "One Stack holds all of it, and deploy makes the cloud match",
    heading: "One Stack holds all of it, and deploy makes the cloud match",
    notes:
      "The Stack is the top of the program. It yields the bank, and it lists the providers, the code that knows how to create each kind of resource. And then you deploy it. Alchemy compares the program with what's in the cloud and plans what has to change: the ledger's table, the vault's table, its key, the bank itself. Then it makes it so, and hands you a URL. Run it again and nothing happens, because the program describes the end state, not the steps. That's what declarative buys you here. It's always safe to run, by you or by an agent.",
    build: "The command, the plan, creating, created with the URL, then the second run.",
    body: () => (
      <div style={{ display: "flex", alignItems: "flex-start", gap: 36 }}>
        <Code code={K.STACK} size={25} labelWidth={0} />
        <Run
          width={920}
          rows={[
            { mark: "$ ", text: "alchemy deploy" },
            { at: 1, gap: true, text: "Plan: 4 to create", t: "muted" },
            ...working(2, 1, "creating", "created", "+ "),
            {
              at: 3,
              gap: true,
              mark: "url: ",
              t: "runtime",
              text: "https://bank.example.workers.dev",
            },
            { at: 4, gap: true, mark: "$ ", text: "alchemy deploy" },
            { at: 5, text: "No changes", t: "muted" },
          ]}
        />
      </div>
    ),
  },
  {
    id: "history",
    center: true,
    act: `${DOMAIN} · deploy`,
    title: "The model is part of the plan: new views fill themselves from history",
    heading: "The model is part of the plan: new views fill themselves from history",
    notes:
      "And this is the part that answers: why put the domain and the infrastructure in one program at all? It isn't only so the model can reach a database. The model itself is part of what gets reconciled. Here's everything the bank has already recorded. Now I add a view: a timeline. Nobody writes a migration script. The deploy sees a new view, and fills it from every event in the history, in the order they happened, as if it had been there from the start. And if I change a view, say the account summary now counts something new, I bump its version, and the deploy computes it again, with the new code, from the same history. A view is derived, so it can always be built again. The model is in the plan, like any resource.",
    build:
      "The history. Then a new view, filled from it, event by event. Then a changed view, recomputed. Then the line on the left.",
    body: () => <History />,
  },
  {
    id: "backfill",
    act: `${DOMAIN} · deploy`,
    title: "So deploy plans the model with the cloud, and waits for the history",
    heading: "So deploy plans the model with the cloud, and waits for the history",
    notes:
      "Here's what that looks like. One new view in the model, and one view's version bumped. Then deploy. The plan has them next to the Worker: create the timeline, update the summary. Then it reconciles. The Worker updates. The timeline backfills: it reads the history and the deploy waits for it, so when the deploy finishes, the view is complete. The account summary is keyed by one account, so it rebuilds in place: each account recomputes itself the next time it's read. Run it again, and nothing happens. Same as every other resource.",
    build:
      "The change. Then the plan. Then it runs: the Worker, the backfill counting up, the summary. Then the second run.",
    body: () => (
      <div style={{ display: "flex", alignItems: "flex-start", gap: 36 }}>
        <Code
          code={K.MODEL_CHANGE}
          size={20}
          labelWidth={0}
          marks={[
            { find: "Timeline", t: "good", kind: "box" },
            { find: "version: 2", t: "construct", kind: "box" },
          ]}
        />
        <Run
          width={780}
          size={21}
          rows={[
            { mark: "$ ", text: "alchemy deploy" },
            { at: 1, gap: true, text: "Plan: 1 to create, 2 to update", t: "muted" },
            { at: 1, mark: "+ ", t: "good", text: "view:Timeline         fill from history" },
            { at: 1, mark: "~ ", t: "construct", text: "view:AccountSummary   v1 → v2, recompute" },
            { at: 1, mark: "~ ", t: "construct", text: "Bank                  Cloudflare.Worker" },
            {
              at: 2,
              gap: true,
              text: "Bank",
              work: { at: 2, for: 900, doing: "updating", done: "updated" },
            },
            {
              at: 2,
              text: "view:Timeline",
              work: { at: 2, for: 4200, doing: "backfilling", done: "backfilled", progress: true },
            },
            {
              at: 2,
              text: "view:AccountSummary",
              work: { at: 2, for: 1300, doing: "rebuilding", done: "rebuilds in place" },
            },
            { at: 3, gap: true, mark: "$ ", text: "alchemy deploy" },
            { at: 3, text: "No changes", t: "muted" },
          ]}
        />
      </div>
    ),
  },
  {
    id: "deploy-test",
    act: `${INFRA} · verify`,
    title: "Verified by a test: deploy the Stack, use it, destroy it",
    heading: "Verified by a test: deploy the Stack, use it, destroy it",
    notes:
      "And for what types can't tell you: does it work. Because the whole stack is one value, a test can deploy it. deploy(Stack) stands up a copy in a stage of its own. You see the reconciler again, creating everything. Then the tests use it the way a customer would. An overdraft is refused. Tick. A transfer moves the money. Tick. A shredded address stops opening. Tick. And destroy takes it all down afterwards. Real cloud, real permissions, nothing shared and nothing left behind.",
    build: "The run starts, the stack is created, each test ticks, then it's destroyed.",
    body: () => (
      <div style={{ display: "flex", alignItems: "flex-start", gap: 36 }}>
        <Code
          code={K.BANK_TEST}
          size={23}
          labelWidth={0}
          marks={[
            { find: "beforeAll(deploy(Stack))", t: "iac", at: 1 },
            { find: 'customerClient(url, "sam")', t: "runtime", at: 2 },
            { find: "afterAll(destroy(Stack))", t: "bad", at: 5 },
          ]}
        />
        <Run
          width={860}
          size={21}
          rows={[
            { mark: "$ ", text: "pnpm test" },
            { at: 1, gap: true, text: "deploy Bank, stage test_sam", t: "muted" },
            ...working(1, 1, "creating", "created"),
            { at: 2, gap: true, mark: "✓ ", t: "good", text: "an overdraft is refused" },
            { at: 3, mark: "✓ ", t: "good", text: "a transfer moves the money" },
            { at: 4, mark: "✓ ", t: "good", text: "a shredded address stops opening" },
            { at: 5, gap: true, text: "destroy Bank, stage test_sam", t: "muted" },
            ...working(5, 5, "deleting", "deleted"),
            { at: 6, gap: true, mark: "✓ ", t: "good", text: "3 passed, nothing left behind" },
          ]}
        />
      </div>
    ),
  },

  // ── Close ──────────────────────────────────────────────────────────────
  {
    id: "verified",
    center: true,
    title: "You say it. It's declared. Something else checks it",
    heading: "You say it. It's declared. Something else checks it",
    notes:
      "So that's two layers. The domain: declared in the words the business uses, checked by stories and by a solver. Infrastructure: declared as resources and bindings, checked by the type checker and by tests that deploy it. And it's one program, so a sentence from legal can end up as a KMS key, and every step in between is checked.",
    body: () => (
      <Layers
        active={["domain", "infra"]}
        what={{ ai: "another talk" }}
        verified={{
          domain: "story tests · a solver",
          infra: "the type checker · tests that deploy it",
        }}
      />
    ),
  },
  {
    id: "layer-ai",
    center: true,
    title: "Which leaves the top layer: AI",
    heading: "Which leaves the top layer: AI",
    notes:
      "Which leaves the top layer. Everything underneath it is now declared and checked: the infrastructure, and the business rules on top of it. So this is what an agent gets to stand on. I said I'd leave it for another talk, and I will, mostly. Here's one slide of it.",
    build: "The slide before, with the top layer lit.",
    body: () => (
      <Layers
        active="all"
        verified={{
          domain: "story tests · a solver",
          infra: "the type checker · tests that deploy it",
        }}
      />
    ),
  },
  {
    id: "ai",
    act: "AI · next time",
    title: "And on top: agentic processes, steered by the business rules",
    heading: "And on top: agentic processes, steered by the business rules",
    notes:
      "This is an AI process. Notice it isn't an assistant, and it isn't a persona. It's a business process of the bank: a fraud investigation. It's written as prose, and spliced into the prose are the declarations we just wrote: a view of the bank, a command of the bank, and a tool. They're real references, so that list is everything it can reach, and it's type-checked. And then it comes back around. The process freezes an account. That's a command, so the business rules decide, and events are recorded. And a policy, the purple note again, reacts to those events and steers the process: here's what just changed. So the agent acts through your verified rules, and your verified rules steer the agent. Agentic processes, around a domain model, around infrastructure. It's one program.",
    build:
      "The prose first. Then each mention is drawn into the graph, then the policy closes the loop.",
    body: () => (
      <div style={{ display: "flex", alignItems: "center", gap: 36 }}>
        <Col gap={20} align="flex-start">
          <Code
            code={K.INVESTIGATION}
            size={19}
            labelWidth={0}
            tints={[{ lines: [9, 11], t: "ai" }]}
            marks={[
              { find: "Bank.AccountSummary", t: "good", at: 1 },
              { find: "Bank.FreezeAccount", t: "runtime", at: 2 },
              { find: "SaveReport", t: "ai", at: 3 },
            ]}
          />
          <Reveal at={4}>
            <Code
              code={K.INVESTIGATE_POLICY}
              size={19}
              labelWidth={0}
              marks={[
                { find: "yield* FraudInvestigation", t: "ai" },
                { find: ".steer(", t: "construct" },
              ]}
            />
          </Reveal>
        </Col>
        <Reach />
      </div>
    ),
  },
  {
    id: "close",
    heading: "Declare it. Verify it. Deploy it.",
    notes:
      "So you're the manager now. Say what you want, the way you'd say it in that room. Have it declared, in those words. Have something other than you verify it. And then deploy it, on whatever cloud you like. Thank you.",
    body: () => (
      <Statement sub={<span style={{ fontFamily: mono, fontSize: 32 }}>alchemy.run</span>}>
        <C t="construct">Declare it.</C>
        <br />
        <C t="good">Verify it.</C>
        <br />
        <C t="runtime">Deploy it.</C>
      </Statement>
    ),
  },
];
