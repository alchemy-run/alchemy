import React from "react";
import * as K from "./code.ts";
import { DomainGraph } from "./domain.tsx";
import { brand, hand, mono, serif, tone, type Tone } from "./theme.ts";
import { C, Code, Col, Diagram, Statement, type Tint } from "./ui.tsx";

/**
 * Deck v2: one effectful constructor per slide, across three layers. Kept for its
 * slide bodies, which slides.tsx reuses; the live deck is slides.tsx.
 */
export type Slide = {
  id: string;
  act?: string;
  title?: React.ReactNode;
  /** The plain-text title used in TALK.md. */
  heading: string;
  /** What to say. */
  notes: string;
  /** Plan for what this slide becomes when it's animated. Not said aloud. */
  build?: string;
  /** Centre the body: for diagrams. Code starts at the left margin. */
  center?: boolean;
  body: () => React.ReactNode;
};

const STEPS: { what: string; how: string; t: Tone }[] = [
  { what: "Deploy", how: "the resource graph, and each grant it asked for", t: "iac" },
  { what: "Runtime", how: "the real clients", t: "runtime" },
  { what: "Gateway", how: "credentials a sandbox never sees", t: "construct" },
  { what: "Test", how: "swap the Layers, keep the graph", t: "domain" },
  { what: "Verify", how: "rules checked for every state and input", t: "good" },
];

const PLACES: { where: string; what: string; t: Tone }[] = [
  { where: "At deploy", what: "the GitHub token goes to the gateway", t: "iac" },
  { where: "In the gateway", what: "builds the real client, and keeps the token", t: "construct" },
  { where: "In the sandbox", what: "a stand-in that calls the gateway", t: "bad" },
];

const DERIVED: { title: string; line: number; top: number; t: Tone; yaml: [string, string][] }[] = [
  {
    title: "resource",
    line: 2,
    top: 10,
    t: "iac",
    yaml: [
      ["Jobs:", ""],
      ["  Type: ", "AWS::SQS::Queue"],
      ["  VisibilityTimeout: ", "30"],
    ],
  },
  {
    title: "IAM policy",
    line: 4,
    top: 237,
    t: "construct",
    yaml: [
      ["- Effect: ", "Allow"],
      ["  Action: ", "sqs:SendMessage"],
      ["  Resource: ", "!GetAtt Jobs.Arn"],
    ],
  },
  {
    title: "event source",
    line: 7,
    top: 464,
    t: "construct",
    yaml: [
      ["Type: ", "AWS::Lambda::EventSourceMapping"],
      ["EventSourceArn: ", "!GetAtt Jobs.Arn"],
      ["BatchSize: ", "10"],
    ],
  },
];

/** The plan format follows the docs; the names match the Api stack on the slides before it. */
export const TERMINAL: [string, string, Tone?][] = [
  ["$ ", "alchemy deploy"],
  ["", ""],
  ["", "Plan: 2 to create", "muted"],
  ["", ""],
  ["+ ", "Uploads (Cloudflare.R2.Bucket)", "good"],
  ["+ ", "Api (Cloudflare.Worker)", "good"],
  ["", ""],
  ["✓ ", "Uploads (Cloudflare.R2.Bucket)", "good"],
  ["✓ ", "Api (Cloudflare.Worker)", "good"],
  ["", ""],
  ["", "url: https://api.example.workers.dev", "runtime"],
];

type LayerId = "infra" | "domain" | "ai";
const LAYERS: { id: LayerId; name: string; what: string; t: Tone }[] = [
  { id: "ai", name: "AI", what: "agentic processes, tools, sandboxes", t: "ai" },
  {
    id: "domain",
    name: "Domain",
    what: "business rules and behaviour, cloud agnostic",
    t: "domain",
  },
  { id: "infra", name: "Infrastructure", what: "resources and bindings, on any cloud", t: "iac" },
];

/** Three platforms, one on top of the other. The talk climbs them from the bottom. */
export const Layers: React.FC<{
  active: LayerId | "all" | LayerId[];
  /** What verifies each layer, shown under it. */
  verified?: Partial<Record<LayerId, string>>;
  /** Words that replace a layer's description. */
  what?: Partial<Record<LayerId, string>>;
  /** Lit layers we're moving away from: faded and dashed, not dark. */
  fading?: LayerId[];
}> = ({ active, verified, what, fading = [] }) => {
  const lit = (id: LayerId) =>
    active === "all" || active === id || (Array.isArray(active) && active.includes(id));
  const W = 860;
  const H = 250;
  const T = 46;
  const STEP = 196;
  const cx = 480;
  return (
    <div style={{ position: "relative", width: 1700, height: 2 * STEP + H + T + 10 }}>
      <svg width={1700} height={2 * STEP + H + T + 10} style={{ position: "absolute", inset: 0 }}>
        {[...LAYERS].reverse().map((layer) => {
          const y = LAYERS.indexOf(layer) * STEP + 4;
          const on = lit(layer.id);
          const fade = on && fading.includes(layer.id);
          const hue = tone[layer.t];
          // A fading layer keeps its colour, thinned, with a dashed edge.
          const ease = { transition: "fill 500ms ease-out, stroke 500ms ease-out" };
          const dash = fade ? "12 9" : undefined;
          const top = `${cx},${y} ${cx + W / 2},${y + H / 2} ${cx},${y + H} ${cx - W / 2},${y + H / 2}`;
          const left = `${cx - W / 2},${y + H / 2} ${cx},${y + H} ${cx},${y + H + T} ${cx - W / 2},${y + H / 2 + T}`;
          const right = `${cx + W / 2},${y + H / 2} ${cx},${y + H} ${cx},${y + H + T} ${cx + W / 2},${y + H / 2 + T}`;
          const stroke = on ? hue : brand.border;
          return (
            <g key={layer.id}>
              <polygon
                points={left}
                style={{
                  ...ease,
                  fill: fade
                    ? `color-mix(in srgb, ${hue} 16%, ${brand.bg})`
                    : on
                      ? `color-mix(in srgb, ${hue} 55%, black)`
                      : brand.bgElevated,
                }}
                strokeDasharray={dash}
                stroke={stroke}
                strokeWidth={3}
                strokeLinejoin="round"
              />
              <polygon
                points={right}
                style={{
                  ...ease,
                  fill: fade
                    ? `color-mix(in srgb, ${hue} 10%, ${brand.bg})`
                    : on
                      ? `color-mix(in srgb, ${hue} 38%, black)`
                      : brand.bg,
                }}
                strokeDasharray={dash}
                stroke={stroke}
                strokeWidth={3}
                strokeLinejoin="round"
              />
              <polygon
                points={top}
                style={{
                  ...ease,
                  fill: fade
                    ? `color-mix(in srgb, ${hue} 24%, ${brand.bg})`
                    : on
                      ? hue
                      : brand.panel,
                }}
                strokeDasharray={dash}
                stroke={stroke}
                strokeWidth={3}
                strokeLinejoin="round"
              />
              <line
                x1={cx + W / 2 + 12}
                y1={y + H / 2 + T / 2}
                x2={1010}
                y2={y + H / 2 + T / 2}
                stroke={stroke}
                strokeWidth={3}
                strokeDasharray={on && !fade ? undefined : "4 8"}
              />
            </g>
          );
        })}
      </svg>
      {LAYERS.map((layer, i) => {
        const on = lit(layer.id);
        return (
          <div
            key={layer.id}
            style={{
              position: "absolute",
              left: 1034,
              top: i * STEP + 4 + H / 2 + T / 2 - (verified ? 80 : 58),
              width: 660,
            }}
          >
            <div
              style={{
                fontFamily: serif,
                fontSize: 68,
                fontWeight: 600,
                lineHeight: 1.05,
                color: on ? tone[layer.t] : brand.fgDim,
                opacity: on && fading.includes(layer.id) ? 0.55 : 1,
                transition: "opacity 500ms ease-out",
              }}
            >
              {layer.name}
            </div>
            <div
              style={{
                fontSize: 30,
                marginTop: 6,
                color: on && !fading.includes(layer.id) ? brand.fg : brand.fgDim,
                transition: "color 500ms ease-out",
              }}
            >
              {what?.[layer.id] ?? layer.what}
            </div>
            {verified?.[layer.id] ? (
              <div style={{ fontSize: 27, marginTop: 8, color: tone.good, whiteSpace: "nowrap" }}>
                ✓ {verified[layer.id]}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

export const slides: Slide[] = [
  {
    id: "title",
    heading: "The Effectful Constructor",
    notes:
      "Hi, I'm Sam, I build Alchemy. This talk is about my favourite pattern in Effect, the effectful constructor, and how we use that one pattern in Alchemy to build a whole service: its infrastructure, its business domain, and its AI.",
    body: () => (
      <div style={{ textAlign: "center" }}>
        <div style={{ fontFamily: serif, fontSize: 140, fontWeight: 600, lineHeight: 1.05 }}>
          The Effectful
          <br />
          Constructor
        </div>
        <div style={{ fontSize: 38, color: brand.fgMuted, marginTop: 48 }}>
          one pattern for infrastructure, domain and AI
        </div>
        <div style={{ fontFamily: mono, fontSize: 26, color: brand.fgDim, marginTop: 72 }}>
          Sam Goodwin · Alchemy · Effect Days 2026
        </div>
      </div>
    ),
  },
  {
    id: "layers",
    center: true,
    title: "A service, in three layers",
    heading: "A service, in three layers",
    notes:
      "Here's what we're going to build. A whole service, in three layers. Infrastructure at the bottom: resources and the bindings between them, on any cloud. The domain in the middle: the rules and behaviour of the business, which doesn't know what cloud it's on. And AI on top: agentic processes that work across both. Three layers, and one pattern builds all of them. So first, the pattern.",
    build: "Stack the platforms from the bottom up.",
    body: () => <Layers active="all" />,
  },
  {
    id: "class",
    act: "The pattern",
    title: "An effectful constructor is a class, written as an Effect",
    heading: "An effectful constructor is a class, written as an Effect",
    notes:
      "Let's start somewhere familiar: a class, on the left. The constructor takes what the object needs, here a database, and it runs once. The methods use what the constructor took, and they run every time someone calls them. On the right is an effectful constructor, and it's the same thing written as an Effect. The body is the constructor: it takes the database and runs once. What it returns is the methods, closing over what the body took. Line for line, the same shape. One difference: the class takes arguments, which somebody has to pass in. The Effect takes dependencies. It asks for them with a yield, and something else provides them.",
    build:
      "Show the class first, then slide the Effect in beside it and light up the matching rows.",
    body: () => {
      const tints: Tint[] = [
        { lines: [2, 2], t: "construct" },
        { lines: [4, 6], t: "runtime" },
      ];
      const note = (text: string) => (
        <div
          style={{
            fontFamily: hand,
            fontSize: 40,
            color: tone.construct,
            textAlign: "center",
            marginTop: 14,
          }}
        >
          {text}
        </div>
      );
      return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 44 }}>
          <div style={{ display: "flex", gap: 56, alignItems: "flex-start" }}>
            <div>
              <Code
                code={K.STORAGE_CLASS}
                size={30}
                file="a class"
                tints={tints}
                marks={[{ find: "private db: Database", t: "construct" }]}
              />
              {note("takes arguments")}
            </div>
            <div>
              <Code
                code={K.CONSTRUCTOR}
                size={30}
                file="an effectful constructor"
                tints={tints}
                marks={[{ find: "yield* Database", t: "construct" }]}
              />
              {note("takes dependencies")}
            </div>
          </div>
          <div style={{ display: "flex", gap: 56, fontSize: 30 }}>
            <span>
              <C t="construct">■</C> runs once: takes what it needs
            </span>
            <span>
              <C t="runtime">■</C> runs per call: methods that close over it
            </span>
          </div>
        </div>
      );
    },
  },
  {
    id: "pair",
    act: "The pattern",
    title: "It typically comes in a pair, like an interface and its class",
    heading: "It typically comes in a pair, like an interface and its class",
    notes:
      "On its own it's just a closure. What you want is to abstract over it, and you already know how that goes in TypeScript: you write an interface, and a class that implements it. Callers use the interface. Effect gives you the same pair. Context.Service is the interface: a tag, with what it promises. It's static, and it names no database. Layer is the class that implements it, and its body is that effectful constructor. It doesn't have to come as a pair, but it typically does, and you've all written this one.",
    build:
      "Show the interface and class first, then the service and Layer beside them, lighting up matching rows.",
    body: () => {
      const tints: Tint[] = [
        { lines: [1, 3], t: "good" },
        { lines: [6, 6], t: "construct" },
        { lines: [8, 10], t: "runtime" },
      ];
      const note = (text: string) => (
        <div
          style={{
            fontFamily: hand,
            fontSize: 38,
            color: tone.good,
            textAlign: "center",
            marginTop: 12,
          }}
        >
          {text}
        </div>
      );
      return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 30 }}>
          <div style={{ display: "flex", gap: 48, alignItems: "flex-start" }}>
            <div>
              <Code code={K.INTERFACE_AND_CLASS} size={24} file="TypeScript" tints={tints} />
              {note("an interface, and a class")}
            </div>
            <div>
              <Code code={K.SERVICE_AND_LAYER} size={24} file="Effect" tints={tints} />
              {note("a service, and a Layer")}
            </div>
          </div>
          <div style={{ display: "flex", gap: 48, fontSize: 28 }}>
            <span>
              <C t="good">■</C> the declaration
            </span>
            <span>
              <C t="construct">■</C> takes what it needs, once
            </span>
            <span>
              <C t="runtime">■</C> methods that close over it
            </span>
          </div>
        </div>
      );
    },
  },
  {
    id: "encapsulation",
    act: "The pattern",
    title: "Programs depend on the interface, never on what's behind it",
    heading: "Programs depend on the interface, never on what's behind it",
    notes:
      "And the point of the pair is the same as in any language: you program against the interface. Here's a program that uses Storage. Its type says it needs Storage, and nothing else. It has no idea there's a database. Then somebody provides the Layer, and look at the type: Storage is satisfied, and what the Layer needed, the Database, takes its place. The requirement moved up to whoever provides next. Remember that, because it's how everything in this talk fits together.",
    body: () => (
      <Code
        code={K.CONSUMER}
        size={32}
        labelWidth={460}
        marks={[
          { find: "yield* Storage", t: "good", label: "asks for the interface" },
          {
            find: "Effect<File, NotFound, Storage>",
            t: "good",
            kind: "box",
            label: "needs Storage: no Database",
          },
          { find: "Effect.provide(StorageLive)", t: "construct", label: "plug in the Layer" },
          {
            find: "Effect<File, NotFound, Database>",
            t: "construct",
            kind: "box",
            label: "now it needs what the Layer needs",
          },
        ]}
      />
    ),
  },
  {
    id: "layer-infra",
    center: true,
    title: "The bottom layer: infrastructure",
    heading: "The bottom layer: infrastructure",
    notes:
      "So that's the pattern, as Effect gives it to you. Now let's build that service with it, from the bottom up. I've been saying Layer with a capital L, and here's the other kind. The bottom layer is infrastructure: resources, and the bindings between them.",
    build: "Raise and light the active platform; the others stay dim.",
    body: () => <Layers active="infra" />,
  },
  {
    id: "extend",
    act: "Infrastructure",
    title: "Alchemy extends this to arbitrary graph building",
    heading: "Alchemy extends this to arbitrary graph building",
    notes:
      "Everything so far is the dependency injection we all know and love. For infrastructure, Alchemy takes the pattern a step further, and uses it to build a graph. Nodes and edges get properties. What you yield can be a resource: an SQS queue, declared right here with its settings. That's a node. And you can yield a binding, which is an edge to that node. This one says I may send to the queue. This one says I consume from it, ten messages at a time, so the edge has properties too. And it's still an effectful constructor: it returns an interface, enqueue, that closes over send. So the code on the left is the graph on the right. And it type-checks: you can't write enqueue without the send binding in scope.",
    build:
      "Reveal the graph one element at a time as each line is highlighted: queue node, write edge, consume edge, interface node.",
    body: () => {
      // Line centres of the code block at size 26: 45 + 40 * (0-based line).
      const y = (line: number) => 45 + 40 * line;
      const lead = (line: number, to: number, color: string) => (
        <line
          x1={0}
          y1={y(line)}
          x2={to}
          y2={y(line)}
          stroke={color}
          strokeWidth={2}
          strokeDasharray="4 7"
          opacity={0.7}
        />
      );
      const box = (top: number, color: string, name: string, sub: string) => (
        <div
          style={{
            position: "absolute",
            left: 200,
            top,
            width: 420,
            height: 100,
            boxSizing: "border-box",
            border: `3px solid ${color}`,
            borderRadius: 14,
            background: brand.panel,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div style={{ fontSize: 32, fontWeight: 600 }}>{name}</div>
          <div style={{ fontFamily: mono, fontSize: 21, color, whiteSpace: "nowrap" }}>{sub}</div>
        </div>
      );
      return (
        <div style={{ display: "flex", alignItems: "flex-start" }}>
          <Code
            code={K.EXTEND}
            size={26}
            labelWidth={0}
            marks={[
              { find: 'AWS.SQS.Queue("Jobs", {', t: "iac" },
              { find: "AWS.SQS.SendMessage(jobs)", t: "construct" },
              { find: "AWS.SQS.consumeQueueMessages(", t: "construct" },
              { find: "{ batchSize: 10 }", t: "construct" },
              { find: "enqueue: (job: Job) => send(", t: "runtime" },
            ]}
          />
          <div style={{ position: "relative", width: 640, height: 650, flexShrink: 0 }}>
            <svg width={640} height={650} style={{ position: "absolute", inset: 0 }}>
              <defs>
                <marker
                  id="tip"
                  markerUnits="userSpaceOnUse"
                  markerWidth="18"
                  markerHeight="18"
                  refX="15"
                  refY="9"
                  orient="auto"
                >
                  <path d="M0,0 L18,9 L0,18 z" fill={tone.construct} />
                </marker>
              </defs>
              {lead(2, 200, tone.iac)}
              {lead(4, 260, tone.construct)}
              {lead(7, 560, tone.construct)}
              {lead(12, 200, tone.runtime)}
              <line
                x1={260}
                y1={475}
                x2={260}
                y2={180}
                stroke={tone.construct}
                strokeWidth={4}
                markerEnd="url(#tip)"
              />
              <line
                x1={560}
                y1={175}
                x2={560}
                y2={470}
                stroke={tone.construct}
                strokeWidth={4}
                markerEnd="url(#tip)"
              />
            </svg>
            {box(75, tone.iac, "Jobs", "SQS · visibilityTimeout: 30s")}
            {box(475, tone.runtime, "enqueue", "the returned interface")}
            <div
              style={{
                position: "absolute",
                left: 278,
                top: y(4) - 8,
                fontFamily: hand,
                fontSize: 36,
                color: tone.construct,
                whiteSpace: "nowrap",
              }}
            >
              sqs:SendMessage
            </div>
            <div
              style={{
                position: "absolute",
                left: 278,
                top: y(7) + 6,
                fontFamily: hand,
                fontSize: 36,
                color: tone.construct,
                whiteSpace: "nowrap",
              }}
            >
              batchSize: 10
            </div>
          </div>
        </div>
      );
    },
  },
  {
    id: "infra",
    act: "Infrastructure",
    title: "The configuration is derived from the code",
    heading: "The configuration is derived from the code",
    notes:
      "And this graph isn't a picture, it's what gets deployed. You've all written the YAML on the right by hand. Here nobody writes it. The resource becomes an SQS queue with that timeout. The send binding becomes an IAM statement on whatever hosts this code: allow SendMessage, on this queue and nothing else. The consumer becomes an event source mapping with that batch size. Each binding asks for exactly the access it uses, so least privilege is the default. And the policy can't drift from the code, because it's derived from the code.",
    build: "Highlight each line in turn and draw its connector and YAML block.",
    body: () => {
      // Line centres of the code block at size 26: 45 + 40 * (0-based line).
      const y = (line: number) => 45 + 40 * line;
      const GAP = 110;
      return (
        <div style={{ display: "flex", alignItems: "flex-start" }}>
          <Code
            code={K.EXTEND}
            size={26}
            labelWidth={0}
            marks={[
              { find: 'AWS.SQS.Queue("Jobs", {', t: "iac" },
              { find: "AWS.SQS.SendMessage(jobs)", t: "construct" },
              { find: "AWS.SQS.consumeQueueMessages(", t: "construct" },
              { find: "{ batchSize: 10 }", t: "construct" },
            ]}
          />
          <div style={{ position: "relative", width: GAP + 800, height: 650, flexShrink: 0 }}>
            <svg width={GAP} height={650} style={{ position: "absolute", left: 0, top: 0 }}>
              {DERIVED.map((d) => (
                <path
                  key={d.title}
                  d={`M0,${y(d.line)} C${GAP * 0.55},${y(d.line)} ${GAP * 0.45},${d.top + 88} ${GAP},${d.top + 88}`}
                  fill="none"
                  stroke={tone[d.t]}
                  strokeWidth={3}
                />
              ))}
            </svg>
            {DERIVED.map((d) => (
              <div
                key={d.title}
                style={{
                  position: "absolute",
                  left: GAP,
                  top: d.top,
                  width: 800,
                  height: 176,
                  boxSizing: "border-box",
                  padding: "14px 28px",
                  background: brand.bgElevated,
                  border: `1px solid ${brand.border}`,
                  borderLeft: `6px solid ${tone[d.t]}`,
                  borderRadius: 10,
                  fontFamily: mono,
                }}
              >
                <div
                  style={{
                    fontSize: 19,
                    letterSpacing: 2,
                    textTransform: "uppercase",
                    color: tone[d.t],
                    marginBottom: 4,
                  }}
                >
                  {d.title}
                </div>
                {d.yaml.map(([key, value]) => (
                  <div key={key} style={{ fontSize: 28, lineHeight: 1.4, whiteSpace: "pre" }}>
                    <span style={{ color: brand.fgMuted }}>{key}</span>
                    {value}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      );
    },
  },
  {
    id: "phases",
    act: "Infrastructure",
    title: "The constructor runs in two phases",
    heading: "The constructor runs in two phases",
    notes:
      "So when does this code run? Twice. The body of the constructor, the gold part, runs at deploy. Nothing is live yet. Each yield just records a node or an edge, and that's where the configuration on the last slide came from. Then the same body runs again when the deployed function starts. This time each yield hands back something real: the queue, a client that can send to it. The blue part, the methods, only ever runs in the deployed function, once per request. One piece of code, two phases. That's how the infrastructure and the code that uses it can never disagree: they're the same lines.",
    build: "Light up the gold block twice, once per phase, then the blue block.",
    body: () => {
      // Line centres of the code block at size 26: 45 + 40 * (0-based line).
      const y = (line: number) => 45 + 40 * line;
      const GAP = 110;
      const cards: {
        t: Tone;
        from: number;
        top: number;
        h: number;
        name: string;
        rows: [string, string][];
      }[] = [
        {
          t: "construct",
          from: 5,
          top: 60,
          h: 290,
          name: "construct",
          rows: [
            ["at deploy", "records the graph: resources and bindings"],
            ["at startup", "builds the real clients"],
          ],
        },
        {
          t: "runtime",
          from: 12,
          top: 430,
          h: 190,
          name: "runtime",
          rows: [["per request", "uses what the constructor took"]],
        },
      ];
      return (
        <div style={{ display: "flex", alignItems: "flex-start" }}>
          <Code
            code={K.EXTEND}
            size={26}
            labelWidth={0}
            tints={[
              { lines: [2, 10], t: "construct" },
              { lines: [12, 14], t: "runtime" },
            ]}
          />
          <div style={{ position: "relative", width: GAP + 800, height: 650, flexShrink: 0 }}>
            <svg width={GAP} height={650} style={{ position: "absolute", left: 0, top: 0 }}>
              {cards.map((c) => (
                <path
                  key={c.name}
                  d={`M0,${y(c.from)} C${GAP * 0.55},${y(c.from)} ${GAP * 0.45},${c.top + c.h / 2} ${GAP},${c.top + c.h / 2}`}
                  fill="none"
                  stroke={tone[c.t]}
                  strokeWidth={3}
                />
              ))}
            </svg>
            {cards.map((c) => (
              <div
                key={c.name}
                style={{
                  position: "absolute",
                  left: GAP,
                  top: c.top,
                  width: 800,
                  height: c.h,
                  boxSizing: "border-box",
                  padding: "22px 32px",
                  background: brand.panel,
                  borderLeft: `8px solid ${tone[c.t]}`,
                  borderRadius: 14,
                }}
              >
                <div style={{ fontFamily: serif, fontSize: 48, fontWeight: 600, color: tone[c.t] }}>
                  {c.name}
                </div>
                {c.rows.map(([when, what]) => (
                  <div key={when} style={{ marginTop: 14, fontSize: 32 }}>
                    <span style={{ fontFamily: mono, fontSize: 26, color: tone[c.t] }}>{when}</span>
                    <div>{what}</div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      );
    },
  },
  {
    id: "constructor",
    act: "Infrastructure",
    title: "Your own service: declare it once, implement it on R2",
    heading: "Your own service: declare it once, implement it on R2",
    notes:
      "Now put an interface in front of it. Same Storage interface as before. This Layer builds it on an R2 bucket: it yields the bucket, a resource, and read access to it, a binding, and get closes over them. The interface says nothing about a bucket. But the Layer's type does. It still needs two things from whoever uses it: an implementation of that read binding, and a provider, which is the code that knows how to create an R2 bucket. So the Layer carries its infrastructure requirements with it.",
    body: () => (
      <Code
        code={K.STORAGE_R2_TYPED}
        size={26}
        labelWidth={480}
        tints={[
          { lines: [6, 7], t: "construct" },
          { lines: [8, 8], t: "runtime" },
        ]}
        marks={[
          {
            find: "Effect<File, NotFound>",
            t: "good",
            kind: "box",
            label: "the interface: no bucket",
          },
          { find: 'R2.Bucket("Uploads")', t: "iac", label: "a resource" },
          { find: "R2.ReadBucket(bucket)", t: "construct", label: "a binding: may read it" },
          {
            find: "R2.BucketRead | Provider<R2.Bucket>",
            t: "bad",
            label: "what this Layer still needs",
          },
        ]}
      />
    ),
  },
  {
    id: "s3",
    act: "Infrastructure",
    title: "…or on S3: a different Layer, with different requirements",
    heading: "…or on S3: a different Layer, with different requirements",
    notes:
      "And here's the same Storage on S3. Nothing that uses Storage changes. What changes is the Layer, and what it needs: an implementation of S3's GetObject, and a provider that can create an S3 bucket. So the difference between two clouds is in the Layer's requirements, and nowhere in the interface.",
    body: () => (
      <Code
        code={K.STORAGE_S3_TYPED}
        size={28}
        labelWidth={460}
        tints={[
          { lines: [2, 3], t: "construct" },
          { lines: [4, 4], t: "runtime" },
        ]}
        marks={[
          {
            find: "S3.GetObject(bucket)",
            t: "construct",
            label: "a different resource and binding",
          },
          {
            find: "S3.GetObject | Provider<S3.Bucket>",
            t: "bad",
            label: "so it needs different things",
          },
        ]}
      />
    ),
  },
  {
    id: "api-worker",
    act: "Infrastructure",
    title: "A Worker picks the Layers and returns fetch",
    heading: "A Worker picks the Layers and returns fetch",
    notes:
      "So far those are components. Now we wrap them in something that runs. A Worker is an effectful constructor too: its body yields Storage, the interface, and it returns fetch, which closes over it. Then at the bottom, one line provides the Layers: Storage on R2, and the implementation of the read binding it asked for. That line is the only place that knows which cloud. Swap it for the S3 Layer and this Worker reads from AWS. One requirement is still left over: the providers. Those go one level up.",
    body: () => (
      <Code
        code={K.API_WORKER}
        size={24}
        labelWidth={440}
        tints={[
          { lines: [5, 5], t: "construct" },
          { lines: [7, 10], t: "runtime" },
        ]}
        marks={[
          { find: "yield* Storage", t: "good", label: "codes against the declaration" },
          {
            find: "StorageR2.pipe(Layer.provide(R2.ReadBucketBinding))",
            t: "construct",
            label: "Storage on R2, plus the binding it needs",
          },
        ]}
      />
    ),
  },
  {
    id: "stack",
    act: "Infrastructure",
    title: "The Stack provides the providers",
    heading: "The Stack provides the providers",
    notes:
      "And the top level is one more effectful constructor: the Stack. It yields the Worker. What's still unsatisfied at this point is the providers: the code that creates a Worker, that creates a bucket. The Stack provides them, and now nothing is left. If I'd used the S3 Layer and only provided Cloudflare here, this wouldn't compile. So the type checker verifies the infrastructure is complete before anything deploys. Same shape three times now: a service, a program that runs, and the whole stack.",
    body: () => (
      <Code
        code={K.API_STACK}
        size={30}
        labelWidth={480}
        tints={[{ lines: [4, 4], t: "iac" }]}
        marks={[
          {
            find: "Cloudflare.providers()",
            t: "iac",
            label: "satisfies Provider<R2.Bucket>, Provider<Worker>",
          },
          {
            find: "yield* Api",
            t: "construct",
            label: "the Worker, and everything it closed over",
          },
        ]}
      />
    ),
  },
  {
    id: "alchemy-deploy",
    act: "Infrastructure",
    title: "And now it deploys",
    heading: "And now it deploys",
    notes:
      "And that's a complete program, so deploy it. Alchemy runs the constructors, works out the plan, and creates the bucket and the Worker, with the binding between them. One command, and there's a URL. Nobody wrote a config file.",
    build: "Type the command, then reveal the plan and the results line by line.",
    body: () => (
      <div
        style={{
          fontFamily: mono,
          fontSize: 34,
          lineHeight: 1.6,
          padding: "36px 52px",
          width: 1300,
          background: brand.bgElevated,
          border: `1px solid ${brand.border}`,
          borderRadius: 14,
          whiteSpace: "pre",
        }}
      >
        {TERMINAL.map(([mark, text, t], i) => (
          <div key={i} style={{ minHeight: "1.6em" }}>
            <span style={{ color: t ? tone[t] : brand.fgDim }}>{mark}</span>
            <span
              style={{ color: mark === "$ " ? brand.fg : t === "muted" ? brand.fgMuted : brand.fg }}
            >
              {text}
            </span>
          </div>
        ))}
      </div>
    ),
  },
  {
    id: "layer-domain",
    center: true,
    title: "The middle layer: the domain model",
    heading: "The middle layer: the domain model",
    notes:
      "So that's the bottom layer: effectful constructors abstracting the infrastructure. Up one. The domain model is the business itself: its rules and its behaviour. It doesn't know which cloud it's on. It reaches the layer below only through interfaces, and Layers plug the two together.",
    build: "Raise and light the active platform; the others stay dim.",
    body: () => <Layers active="domain" />,
  },
  {
    id: "domain-intro",
    center: true,
    act: "The domain, built on top",
    title: "A domain model: the business, in its own terms",
    heading: "A domain model: the business, in its own terms",
    notes:
      "Alchemy Domain models a business in its own terms. A command asks for a change: withdraw money. An aggregate decides, and what happened is recorded as an event: money withdrawn. Then three things follow each event. A view answers questions. A projection feeds your own stores. A policy decides what happens next. And a saga runs a process that takes several steps, as an Effect workflow, sending commands as it goes. Five building blocks. Let's look at each, and watch where the effectful constructor shows up.",
    body: () => (
      <DomainGraph
        nodes={[
          {
            id: "c",
            kind: "command",
            label: "WithdrawMoney",
            type: "a command: a request",
            col: 0,
            row: 1,
          },
          {
            id: "a",
            kind: "aggregate",
            label: "Account",
            type: "an aggregate: decides",
            col: 1,
            row: 1,
          },
          {
            id: "e",
            kind: "event",
            label: "MoneyWithdrawn",
            type: "an event: what happened",
            col: 2,
            row: 1,
          },
          {
            id: "v",
            kind: "view",
            label: "AccountSummary",
            type: "a view: answers reads",
            col: 3,
            row: 0,
          },
          {
            id: "p",
            kind: "projection",
            label: "Ledger",
            type: "a projection: feeds stores",
            col: 3,
            row: 1,
          },
          {
            id: "f",
            kind: "policy",
            label: "FraudReview",
            type: "a policy: what happens next",
            col: 3,
            row: 2,
          },
          {
            id: "s",
            kind: "saga",
            label: "ExecuteTransfer",
            type: "a saga: an Effect workflow",
            col: 1,
            row: 2,
          },
        ]}
        edges={[
          { from: "c", to: "a" },
          { from: "a", to: "e" },
          { from: "e", to: "v" },
          { from: "e", to: "p" },
          { from: "e", to: "f" },
          { from: "s", to: "a", label: "sends commands" },
        ]}
      />
    ),
  },
  {
    id: "rules",
    act: "The domain, built on top",
    title: "The aggregate decides: a declaration, and nothing else",
    heading: "The aggregate decides: a declaration, and nothing else",
    notes:
      "First, the aggregate. It holds the rules. Given the account's state and a command, it decides: refuse, or record these events. And notice there's no Layer here. An aggregate is the one building block that never gets one. No yield, no constructor. The only way to reach the outside world is an effectful constructor, and this doesn't have one, so it can't. The rules of the bank are pure, and that's a guarantee, not a convention. Hold on to that for the end of the talk.",
    body: () => (
      <Code
        code={K.AGGREGATE}
        size={26}
        labelWidth={420}
        tints={[{ lines: [5, 12], t: "domain" }]}
        marks={[
          { find: "decide", t: "domain", label: "state and a command in, events or a refusal out" },
          {
            find: "new InsufficientFunds",
            t: "bad",
            label: "no yield: no edges, so no side effects",
          },
        ]}
      />
    ),
  },
  {
    id: "view",
    act: "The domain, built on top",
    title: "A view answers questions: a pure fold, and who may read it",
    heading: "A view answers questions: a pure fold, and who may read it",
    notes:
      "A view folds events into an answer: this account's owner and balance. The fold is pure, so it's in the declaration, like the aggregate's rules. But clients read a view, so something has to decide who may. That touches the world, so it goes in a Layer: the constructor yields an access-control service, once, and returns the check that runs on every read. Pure part in the declaration, everything else in a constructor.",
    body: () => (
      <Code
        code={K.VIEW}
        size={23}
        labelWidth={420}
        tints={[
          { lines: [6, 9], t: "good" },
          { lines: [14, 14], t: "construct" },
          { lines: [16, 18], t: "runtime" },
        ]}
        marks={[
          { find: "evolve", t: "good", label: "the fold: pure, in the declaration" },
          { find: "yield* AccessControl", t: "construct", label: "takes a service, once" },
          {
            find: "Effect.fn(function* (request, summary)",
            t: "runtime",
            label: "who may read: runs on every read",
          },
        ]}
      />
    ),
  },
  {
    id: "projection",
    act: "The domain, built on top",
    title: "A projection feeds your stores: here's the constructor",
    heading: "A projection feeds your stores: here's the constructor",
    notes:
      "A projection is different. It writes events somewhere you can query, so it has to touch the world, and here's the constructor. The declaration says which events it follows. The Layer yields a LedgerStore, once, and returns the handler that records each batch. And LedgerStore is exactly the kind of service we built earlier: an interface, with a Layer on a database behind it.",
    body: () => (
      <Code
        code={K.PROJECTION}
        size={26}
        labelWidth={440}
        tints={[
          { lines: [1, 5], t: "good" },
          { lines: [9, 9], t: "construct" },
          { lines: [10, 12], t: "runtime" },
        ]}
        marks={[
          { find: "Domain.Projection(", t: "good", label: "the declaration: which events" },
          { find: "yield* LedgerStore", t: "construct", label: "takes a store, once" },
        ]}
      />
    ),
  },
  {
    id: "policy",
    act: "The domain, built on top",
    title: "A policy decides what happens next",
    heading: "A policy decides what happens next",
    notes:
      "A policy reacts to an event. The declaration says what it reacts to: an account's daily outflow was exceeded. The Layer says what to do, and it's an effectful constructor again: it yields a fraud-scoring service and the accounts, once, and returns the handler that runs for each event.",
    body: () => (
      <Code
        code={K.POLICY_LIVE}
        size={22}
        labelWidth={440}
        tints={[
          { lines: [1, 4], t: "good" },
          { lines: [8, 9], t: "construct" },
          { lines: [11, 14], t: "runtime" },
        ]}
        marks={[
          { find: "Domain.Policy(", t: "good", label: "the declaration: what it reacts to" },
          { find: "yield* FraudCheck", t: "construct", label: "takes an outside service, once" },
          {
            find: "Effect.fn(function* ({ source, event })",
            t: "runtime",
            label: "runs for each event",
          },
        ]}
      />
    ),
  },
  {
    id: "saga",
    act: "The domain, built on top",
    title: "A saga is an Effect workflow",
    heading: "A saga is an Effect workflow",
    notes:
      "And a saga is a process that takes several steps, like moving money between two accounts. It's declared like the others, and its Layer is an effectful constructor: it yields the accounts, once, and returns the process. The process is an Effect workflow. Each step is an Activity, so it's durable: if the process restarts, a finished step isn't run again. And a step can carry a compensation. The debit's compensation is a refund. If the credit is refused, the workflow fails and the refund runs, so money is never lost in between. So across the whole domain model the rule holds: if it's pure, it's in the declaration. If it touches anything, it's in an effectful constructor.",
    body: () => (
      <Code
        code={K.SAGA}
        size={20}
        labelWidth={420}
        tints={[
          { lines: [3, 3], t: "construct" },
          { lines: [5, 22], t: "runtime" },
        ]}
        marks={[
          { find: "yield* Account", t: "construct", label: "takes the accounts, once" },
          { find: "Activity.make({", t: "runtime", label: "a step: durable, never run twice" },
          {
            find: "ExecuteTransfer.withCompensation(",
            t: "bad",
            label: "its undo, if a later step fails",
          },
          { find: 'name: "credit"', t: "runtime", label: "if this is refused, the refund runs" },
        ]}
      />
    ),
  },
  {
    id: "layer-ai",
    center: true,
    title: "The top layer: AI",
    heading: "The top layer: AI",
    notes:
      "Up one more. The top layer is AI: agentic processes that work across everything below. They call the domain's commands, they use tools, they run code in sandboxes. And it's built the way the other two were.",
    build: "Raise and light the active platform; the others stay dim.",
    body: () => <Layers active="ai" />,
  },
  {
    id: "tool",
    act: "AI, across all of it",
    title: "Giving AI a tool: a declaration and a constructor",
    heading: "Giving AI a tool: a declaration and a constructor",
    notes:
      "Start with a tool. A tool's declaration is its name and its arguments, which is all the model sees. Its implementation is an effectful constructor: it yields a bucket and permission to write to it, once, and returns the function that runs on every call. The model can call the tool. It can't see the bucket.",
    body: () => (
      <Code
        code={K.TOOL}
        size={26}
        labelWidth={440}
        tints={[
          { lines: [5, 5], t: "construct" },
          { lines: [7, 9], t: "runtime" },
        ]}
        marks={[
          {
            find: "AWS.S3.PutObject(yield* Statements)",
            t: "construct",
            label: "takes a bucket and its permission, once",
          },
          {
            find: "Effect.fn(function* ({ accountId, markdown })",
            t: "runtime",
            label: "returns what runs per call",
          },
        ]}
      />
    ),
  },
  {
    id: "gateway",
    act: "AI, across all of it",
    title: "Giving AI a sandbox: add one Layer",
    heading: "Giving AI a sandbox: add one Layer",
    notes:
      "An agent also needs somewhere to run code, and that's a sandbox. A sandbox runs code you don't trust: an agent's shell, a model's tool calls. Say it needs to create a GitHub issue. Normally the binding's token would sit in the sandbox's environment, where anything in there can read it. Look at this program. It's the one you'd write for a Worker: yield the binding, use it in fetch. The only new thing is one Layer at the bottom: a sandbox gateway. That deploys a small Worker next to the sandbox, and moves the bindings to it.",
    body: () => (
      <Code
        code={K.SANDBOX}
        size={23}
        labelWidth={440}
        tints={[
          { lines: [5, 5], t: "construct" },
          { lines: [7, 10], t: "runtime" },
        ]}
        marks={[
          {
            find: "GitHub.CreateIssue(MyRepo)",
            t: "construct",
            label: "the same binding as in a Worker",
          },
          {
            find: "Layer.provide(Cloudflare.Workers.SandboxGateway)",
            t: "bad",
            label: "the only new line",
          },
        ]}
      />
    ),
  },
  {
    id: "three-places",
    act: "AI, across all of it",
    title: "One line, run in three places",
    heading: "One line, run in three places",
    notes:
      "Here's what that Layer does. You saw the constructor run in two phases: at deploy, and in the host. A gateway adds a third, running the very same code, and this one line means something different in each. At deploy, the GitHub token goes to the gateway, not the sandbox. In the gateway, it builds the real client, and keeps it. In the sandbox, it's a stand-in that calls the gateway. So the untrusted code can create an issue, and it never holds the token. I didn't change the program. The constructor just ran in one more place.",
    body: () => (
      <div style={{ display: "flex", flexDirection: "column", gap: 20, alignItems: "flex-start" }}>
        <Code code={K.SANDBOX_LINE} size={34} />
        <div
          style={{ display: "flex", flexDirection: "column", gap: 16, width: 1500, marginTop: 20 }}
        >
          {PLACES.map((x) => (
            <div
              key={x.where}
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 28,
                padding: "22px 36px",
                background: brand.panel,
                borderRadius: 14,
                borderLeft: `8px solid ${tone[x.t]}`,
              }}
            >
              <span
                style={{
                  fontFamily: serif,
                  fontSize: 50,
                  fontWeight: 600,
                  color: tone[x.t],
                  width: 440,
                  flexShrink: 0,
                  whiteSpace: "nowrap",
                }}
              >
                {x.where}
              </span>
              <span style={{ fontSize: 36 }}>{x.what}</span>
            </div>
          ))}
        </div>
      </div>
    ),
  },
  {
    id: "process",
    act: "AI, across all of it",
    title: "An AI process: prose that mentions the declarations",
    heading: "An AI process: prose that mentions the declarations",
    notes:
      "And a process sits on top of all of it. This one is a little different: there's no constructor to write. It's prose, and each mention is one of the declarations we've seen: a command of the bank, a tool. So the document is type-checked, and the agent can only do what it mentions. You provide its tools and its sandbox as Layers, like everything else, and it deploys in a Worker.",
    body: () => (
      <Code
        code={K.PROCESS}
        size={30}
        labelWidth={440}
        tints={[{ lines: [8, 10], t: "ai" }]}
        marks={[
          { find: "Bank.DepositMoney", t: "domain", label: "a command of the bank" },
          { find: "SaveStatement", t: "ai", label: "a tool" },
        ]}
      />
    ),
  },
  {
    id: "layer-all",
    center: true,
    title: "Three layers, one type-safe stack",
    heading: "Three layers, one type-safe stack",
    notes:
      "So that's a whole service. Agentic processes on top. The business in the middle. Infrastructure underneath. Three layers, and every piece in every one of them is a declaration and an effectful constructor. So it's one program. It type-checks as one unit, and it deploys as one unit. And because of that, there's one more thing we can do with it, and it's the one I'm most excited about: we can verify it as one unit.",
    build: "Raise and light the active platform; the others stay dim.",
    body: () => <Layers active="all" />,
  },
  {
    id: "story",
    act: "Verify · story tests",
    title: "In a test: swap the Layers, keep the graph",
    heading: "In a test: swap the Layers, keep the graph",
    notes:
      "Start with tests. Every edge to the outside world lives in a constructor, so a test swaps the constructors. The ledger in memory, the fraud service stubbed. Then a story runs the real model: given an account with 50 in it, when Sam withdraws 80, it's refused, and the refusal says why. It reads like the conversation you'd have with the person who does the work, and nothing was deployed to run it.",
    body: () => (
      <Col gap={24}>
        <Code
          code={K.STORY_MAKE}
          size={24}
          labelWidth={420}
          marks={[
            { find: "MemoryLedgerStore", t: "construct", label: "the ledger, in memory" },
            {
              find: "stub: [FraudCheck, Payments]",
              t: "construct",
              label: "the story answers these",
            },
          ]}
        />
        <Code
          code={K.STORY}
          size={24}
          labelWidth={420}
          marks={[
            { find: "Story.given", t: "muted", label: "given this history" },
            { find: "Story.when", t: "runtime", label: "when this is asked" },
            { find: "Story.rejected", t: "bad", label: "then it's refused" },
          ]}
        />
      </Col>
    ),
  },
  {
    id: "invariants",
    act: "Verify · invariants",
    title: "Pure code can be read by a solver: say what must always be true",
    heading: "Pure code can be read by a solver: say what must always be true",
    notes:
      "Now the part I've been building to. Remember the aggregate: no yield, so no side effects. Pure code can be read by a solver. So you state what must always be true: an account is never overdrawn, a closed account stays closed. One test asks for all of it to be verified. Whatever sits behind a constructor is treated as something that can answer anything.",
    body: () => (
      <Col gap={28} align="flex-start">
        <Code
          code={K.INVARIANTS}
          size={28}
          labelWidth={420}
          marks={[
            { find: "NeverOverdrawn", t: "good", label: "about every state" },
            { find: "AClosedAccountStaysClosed", t: "good", label: "about every change" },
          ]}
        />
        <Code code={K.VERIFY} size={28} />
      </Col>
    ),
  },
  {
    id: "proved",
    act: "Verify · invariants",
    title: "Verified: for every state and every input",
    heading: "Verified: for every state and every input",
    notes:
      "And this is what comes back. Proved: for every state and every input, after any number of commands. Nobody picked an amount to withdraw. A solver read the TypeScript and showed no input breaks the rule. The rules that span many instances are checked by running every sequence of commands. So before any infrastructure exists, the business logic is verified.",
    body: () => (
      <div
        style={{
          fontFamily: mono,
          fontSize: 30,
          lineHeight: 1.7,
          padding: "36px 48px",
          background: brand.bgElevated,
          border: `1px solid ${brand.border}`,
          borderRadius: 14,
          whiteSpace: "pre",
        }}
      >
        {K.REPORT.map((line, i) => (
          <div key={i} style={{ minHeight: "1.7em" }}>
            {line.startsWith("  ✓") ? (
              <>
                <C t="good">{"  ✓"}</C>
                {line.slice(3)}
              </>
            ) : (
              <span style={{ color: brand.fgMuted }}>
                <C t="good">{line.split(":")[0]}</C>
                {line.includes(":") ? `:${line.split(":").slice(1).join(":")}` : ""}
              </span>
            )}
          </div>
        ))}
      </div>
    ),
  },
  {
    id: "close",
    heading: "Declare the graph. Verify it. Project it anywhere.",
    notes:
      "So that's the effectful constructor. A closure that takes what it needs and returns an interface. Pair it with a declaration and it composes. Give its nodes and edges properties and you've declared a graph: an application, a platform, eventually a whole company. Then verify it, and project it anywhere. Thank you.",
    body: () => (
      <Statement sub={<span style={{ fontFamily: mono, fontSize: 32 }}>alchemy.run</span>}>
        <C t="construct">Declare the graph.</C>
        <br />
        <C t="good">Verify it.</C>
        <br />
        <C t="runtime">Project it anywhere.</C>
      </Statement>
    ),
  },
];

/** Cut: the whole bank in one Worker. */
export const cut: Slide[] = [
  {
    id: "worker",
    act: "Build the graph",
    title: "A Worker: its Layer closes over the whole bank",
    heading: "A Worker: its Layer closes over the whole bank",
    notes:
      "Last one. The Worker is an effectful constructor too. It yields the customer API, and it yields the Assistant: a whole AI agent, as a dependency. fetch closes over both. Look at what isn't here: no bucket, no database, no permissions. They're all in there, closed over, one pair inside another. And that's the whole graph declared.",
    body: () => (
      <Code
        code={K.BANK_WORKER}
        size={21}
        labelWidth={460}
        tints={[
          { lines: [5, 6], t: "construct" },
          { lines: [7, 16], t: "runtime" },
        ]}
        marks={[
          { find: "yield* Assistant", t: "ai", label: "a whole AI agent, as a dependency" },
          { find: "Effect.provide(Live)", t: "construct", label: "everything below, closed over" },
        ]}
      />
    ),
  },
  {
    id: "graph",
    act: "The whole system",
    title: "It all comes together as one graph",
    heading: "It all comes together as one graph",
    notes:
      "So let's put it together. An AI process on the left. It can use a tool, send commands to the bank, and run code in a sandbox. Each of those reaches further: the tool writes to a bucket, the account feeds a ledger in a database, the sandbox calls out through its gateway. Infrastructure, the business, and AI, in one program. Every box is a declaration. Every arrow is something an effectful constructor took and closed over. And because it's all declared this way, there's one more thing we can do with it, and it's the one I'm most excited about: we can verify it.",
    body: () => (
      <DomainGraph
        nodes={[
          {
            id: "assistant",
            kind: "process",
            label: "Assistant",
            type: "an AI process",
            col: 0,
            row: 1,
          },
          { id: "tool", kind: "tool", label: "SaveStatement", type: "a tool", col: 1, row: 0 },
          {
            id: "account",
            kind: "aggregate",
            label: "Account",
            type: "an aggregate",
            col: 1,
            row: 1,
          },
          {
            id: "sandbox",
            kind: "sandbox",
            label: "Sandbox",
            type: "runs untrusted code",
            col: 1,
            row: 2,
          },
          { id: "bucket", kind: "resource", label: "Statements", type: "a bucket", col: 2, row: 0 },
          {
            id: "ledger",
            kind: "projection",
            label: "Ledger",
            type: "a projection",
            col: 2,
            row: 1,
          },
          {
            id: "gateway",
            kind: "resource",
            label: "Gateway",
            type: "holds the credentials",
            col: 2,
            row: 2,
          },
          {
            id: "db",
            kind: "resource",
            label: "LedgerDatabase",
            type: "a database",
            col: 3,
            row: 1,
          },
        ]}
        edges={[
          { from: "assistant", to: "tool" },
          { from: "assistant", to: "account" },
          { from: "assistant", to: "sandbox" },
          { from: "tool", to: "bucket" },
          { from: "account", to: "ledger" },
          { from: "sandbox", to: "gateway" },
          { from: "ledger", to: "db" },
        ]}
      />
    ),
  },
];

/** The cloud-language preamble, cut from the talk. Kept so it can be restored. */
export const preamble: Slide[] = [
  {
    id: "memory",
    act: "A language for the cloud",
    title: "In memory, you declare a thing and use it",
    heading: "In memory, you declare a thing and use it",
    notes:
      "So how do you write a graph down? Think about how easy this is in memory. You declare a map. You declare a queue. You use them. Nobody writes a permission, nobody wires anything up. It just works.",
    body: () => <Code code={K.MEMORY} size={38} />,
  },
  {
    id: "dream",
    act: "A language for the cloud",
    title: "I've always wanted that for the cloud",
    heading: "I've always wanted that for the cloud",
    notes:
      "I've always wanted exactly that for the cloud. Same code, but the map is a real bucket and the queue is a real queue. And a compiler reads it and works out the graph: this function calls bucket.get, so it may read that bucket. It calls queue.send, so it may send. Nobody writes a policy.",
    body: () => (
      <Code
        code={K.PSEUDO}
        size={36}
        badge="pseudo-code"
        labelWidth={420}
        marks={[
          { find: "bucket.get(req.key)", t: "good", label: "an edge: may read the bucket" },
          { find: "queue.send(file)", t: "good", label: "an edge: may send to the queue" },
        ]}
      />
    ),
  },
  {
    id: "eager",
    act: "A language for the cloud",
    title: "But the same line means two different things",
    heading: "But the same line means two different things",
    notes:
      "There's a catch, and it's easy to see. What if I read the bucket right after declaring it? At that point we're still describing the system. Nothing is deployed, so there's no bucket to read. The same call inside fetch is fine, because by then it exists. So there are two kinds of code hiding in this file.",
    body: () => (
      <Code
        code={K.EAGER}
        size={36}
        badge="pseudo-code"
        labelWidth={500}
        marks={[
          { find: 'bucket.get("config")', t: "bad", label: "✗ nothing is deployed yet" },
          { find: "bucket.get(req.key)", t: "good", label: "✓ in a request, it exists" },
        ]}
      />
    ),
  },
  {
    id: "phases",
    act: "A language for the cloud",
    title: "So the language needs two keywords",
    heading: "So the language needs two keywords",
    notes:
      "So the language needs two keywords, two colours of function. Construct code describes the graph, and runs once. Runtime code uses the graph, and runs on every request. And the compiler keeps them apart. Remember these two colours. I'd love to build this language one day.",
    body: () => (
      <Code
        code={K.COLORED}
        size={36}
        badge="pseudo-code"
        labelWidth={460}
        tints={[
          { lines: [1, 3], t: "construct" },
          { lines: [5, 8], t: "runtime" },
        ]}
        marks={[
          {
            find: "construct",
            t: "construct",
            kind: "box",
            label: "runs once: declares the graph",
          },
          { find: "runtime", t: "runtime", kind: "box", label: "runs per request: uses it" },
        ]}
      />
    ),
  },
  {
    id: "requirement",
    act: "In TypeScript, today",
    title: "Without a new language: put it in the Effect's requirements",
    heading: "Without a new language: put it in the Effect's requirements",
    notes:
      "But I don't have that language, I have TypeScript. So how do I get what that compiler would have inferred? Effect gives me a place to put it: R, the requirements. Reading a bucket returns an Effect that says, in its type, I need permission to get objects from Uploads. Type inference does the job of the static analysis.",
    body: () => (
      <Code
        code={K.REQUIREMENT}
        size={34}
        badge="my first design"
        labelWidth={460}
        marks={[
          {
            find: "R2.GetObject<Uploads>",
            t: "construct",
            kind: "box",
            label: "what the compiler would infer, as a type",
          },
        ]}
      />
    ),
  },
  {
    id: "leak",
    act: "In TypeScript, today",
    title: "But a requirement on a method leaks to every caller",
    heading: "But a requirement on a method leaks to every caller",
    notes:
      "It works, and then it doesn't. Follow that requirement. A Storage service calls bucket.get inside its get method, so its get carries the requirement too, and now Storage has to name R2 in its own interface. Nobody can implement Storage on S3. Every caller of Storage knows what's inside it. The requirement is on the wrong colour: it's on runtime code.",
    body: () => (
      <Code
        code={K.LEAK}
        size={24}
        badge="my first design"
        labelWidth={440}
        marks={[
          {
            find: "R2.GetObject<Uploads>",
            t: "bad",
            kind: "box",
            label: "an edge, in the contract",
          },
          { find: "const StorageS3", t: "bad", label: "so this can't implement it" },
        ]}
      />
    ),
  },
];
