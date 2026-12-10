import React from "react";
import * as K from "./code.ts";
import { DomainGraph } from "./domain.tsx";
import { Layers, slides as v2, type Slide, TERMINAL } from "./slides-v2.tsx";
import { reveal, useSteps } from "./step.tsx";
import { brand, hand, mono, serif, tone, type Tone } from "./theme.ts";
import { C, Code, Col, Statement } from "./ui.tsx";

export type { Slide } from "./slides-v2.tsx";

/**
 * Deck v3: declare it, then verify it, at each of the three layers.
 * Slide bodies that didn't change come from slides-v2.tsx.
 */

/** A slide of the previous deck, with new words around the same body. */
export const keep = (
  id: string,
  over: { act?: string; title?: string; notes: string; id?: string; body?: Slide["body"] },
): Slide => {
  const old = v2.find((s) => s.id === id);
  if (!old) throw new Error(`no slide ${id} in the previous deck`);
  const title = over.title ?? old.heading;
  return {
    ...old,
    id: over.id ?? id,
    act: over.act ?? old.act,
    title: old.title === undefined ? undefined : title,
    heading: title,
    notes: over.notes,
    body: over.body ?? old.body,
  };
};

const INFRA = "Infrastructure";
const DOMAIN = "Domain";
const AI = "AI";

const VERIFIED = {
  ai: "the type checker · a gateway, at runtime",
  domain: "story tests · a solver",
  infra: "the type checker · tests that deploy it",
};

/** Code with the compiler's complaint under it. */
export const Failing: React.FC<{
  code: string;
  size: number;
  find: string;
  error: string;
  note: string;
  /** An earlier line the error follows from, and what to say about it. */
  cause?: { find: string; label: string };
}> = ({ code, size, find, error, note, cause }) => {
  // The centre of the marked line, as Code lays it out: border, padding, then one row per line.
  const lh = Math.round(size * 1.55);
  const at = (text: string) =>
    25 + lh * code.split("\n").findIndex((line) => line.includes(text)) + lh / 2;
  const y = at(find);
  const LEAD = 110;
  // The cause first, when there is one, then the error it leads to.
  const errorAt = cause ? 2 : 1;
  const step = useSteps(errorAt);
  return (
    <div style={{ display: "flex", alignItems: "flex-start", width: "100%" }}>
      <Code
        code={code}
        size={size}
        labelWidth={0}
        marks={[
          { find, t: "bad", at: errorAt },
          ...(cause ? [{ find: cause.find, t: "construct" as const }] : []),
        ]}
      />
      <div style={{ position: "relative", flex: 1, minWidth: 0, alignSelf: "stretch" }}>
        <svg width={LEAD} height={y + 20} style={{ position: "absolute", left: 0, top: 0 }}>
          <g style={reveal(step >= errorAt, "fade")}>
            <line x1={0} y1={y} x2={LEAD} y2={y} stroke={tone.bad} strokeWidth={3} />
            <circle cx={4} cy={y} r={6} fill={tone.bad} />
          </g>
          {cause ? (
            <g style={reveal(step >= 1, "fade")}>
              <line
                x1={0}
                y1={at(cause.find)}
                x2={LEAD - 16}
                y2={at(cause.find)}
                stroke={tone.construct}
                strokeWidth={3}
              />
              <circle cx={4} cy={at(cause.find)} r={6} fill={tone.construct} />
            </g>
          ) : null}
        </svg>
        {cause ? (
          <div
            style={{
              position: "absolute",
              left: LEAD,
              top: at(cause.find) - 34,
              fontFamily: hand,
              fontSize: 46,
              color: tone.construct,
              whiteSpace: "nowrap",
              ...reveal(step >= 1, "left"),
            }}
          >
            {cause.label}
          </div>
        ) : null}
        <div
          style={{
            position: "absolute",
            left: LEAD,
            right: 0,
            top: y - 58,
            ...reveal(step >= errorAt, "rise"),
          }}
        >
          <div
            style={{
              padding: "24px 32px 28px",
              borderRadius: 14,
              border: `2px solid ${tone.bad}`,
              background: brand.bgElevated,
            }}
          >
            <div
              style={{
                fontSize: 20,
                letterSpacing: 3,
                textTransform: "uppercase",
                fontWeight: 600,
                color: tone.bad,
                marginBottom: 12,
              }}
            >
              type error
            </div>
            <div style={{ fontFamily: mono, fontSize: 30, lineHeight: 1.45 }}>{error}</div>
          </div>
          <div style={{ fontFamily: hand, fontSize: 46, color: tone.bad, marginTop: 28 }}>
            {note}
          </div>
        </div>
      </div>
    </div>
  );
};

export type Line = [mark: string, text: string, t?: Tone];
export const Terminal: React.FC<{
  lines: Line[];
  size?: number;
  width?: number;
  /** The step each line appears on, by index. Lines left out are there from the start. */
  at?: Record<number, number>;
}> = ({ lines, size = 30, width = 1300, at = {} }) => {
  const step = useSteps(Math.max(0, ...Object.values(at)));
  return (
    <div
      style={{
        fontFamily: mono,
        fontSize: size,
        lineHeight: 1.55,
        padding: "30px 48px",
        width,
        background: brand.bgElevated,
        border: `1px solid ${brand.border}`,
        borderRadius: 14,
        whiteSpace: "pre",
      }}
    >
      {lines.map(([mark, text, t], i) => (
        <div key={i} style={{ minHeight: "1.55em", ...reveal(step >= (at[i] ?? 0), "fade") }}>
          <span style={{ color: t ? tone[t] : brand.fgDim }}>{mark}</span>
          <span style={{ color: t === "muted" ? brand.fgMuted : brand.fg }}>{text}</span>
        </div>
      ))}
    </div>
  );
};

export const AGAIN: Line[] = [
  ...(TERMINAL as Line[]),
  ["", ""],
  ["$ ", "alchemy deploy"],
  ["", "No changes", "muted"],
];

/** Event storming's colours: one per kind of note. */
export const NOTE = {
  command: "#5aa9e6",
  aggregate: "#f2d45c",
  event: "#f59e42",
  policy: "#c39bf0",
  view: "#8fce7a",
  rejection: "#f28b82",
};
type Sticky = { kind: keyof typeof NOTE; text: string; x: number; y: number; tilt: number };
export const WALL: Sticky[] = [
  { kind: "command", text: "Withdraw money", x: 0, y: 150, tilt: -2 },
  { kind: "aggregate", text: "Account", x: 290, y: 130, tilt: 1.5 },
  { kind: "event", text: "Money withdrawn", x: 580, y: 150, tilt: -1 },
  { kind: "view", text: "Account summary", x: 870, y: 0, tilt: 2 },
  {
    kind: "policy",
    text: "Whenever daily outflow is exceeded, review for fraud",
    x: 870,
    y: 290,
    tilt: -1.5,
  },
  { kind: "command", text: "Freeze account", x: 1160, y: 310, tilt: 2 },
];
export const LEGEND: [keyof typeof NOTE, string][] = [
  ["command", "a request"],
  ["aggregate", "who decides"],
  ["event", "what happened"],
  ["policy", "whenever… then…"],
  ["view", "what people look at"],
];

/** One line of a diff: its sign, its code, and what to call it. */
export const SWAP: [sign: "" | "-" | "+", code: string, label?: string][] = [
  ["", "const BankLive = Bank.layer(BankHandlers).pipe("],
  ["-", "  Layer.provide(DomainCloudflare.layerDurableObjects()),", "Cloudflare Durable Objects"],
  ["+", "  Layer.provide(DomainRivet.layerDurableObjects()),", "Rivet, on your own cloud"],
  ["+", "  Layer.provide(DomainCluster.layerEntities()),", "Effect Cluster, on AWS or GCP"],
  ["+", "  Layer.provide(DomainWorkerd.layerDurableObjects()),", "workerd, anywhere"],
  ["+", "  Layer.provide(Domain.InMemory),", "in memory, for tests"],
  ["", ");"],
];

/** Where an Effect Cluster's runners run. Pool names from packages/effect-cluster/src. */
export const CLOUD: typeof SWAP = [
  ["", "const Runners ="],
  ["-", '  ClusterAWS.EcsPool("Default", …);', "AWS"],
  ["+", '  ClusterGCP.ComputeEnginePool("Default", …);', "GCP"],
  ["+", '  ClusterFly.MachinePool("Default", …);', "Fly"],
  ["+", '  ClusterKubernetes.DeploymentPool("Default", …);', "Kubernetes"],
  ["+", '  ClusterHetzner.ServerPool("Default", …);', "Hetzner"],
];

export const Diff: React.FC<{
  lines: typeof SWAP;
  size?: number;
  width?: number;
  /** The step its first added line appears on; the rest follow, one a step. */
  from?: number;
}> = ({ lines, size = 30, width, from = 1 }) => {
  const lh = Math.round(size * 1.75);
  const choices = lines.filter(([sign]) => sign !== "");
  const step = useSteps(from + choices.length - 2);
  // Stepping, each choice replaces the one before it: the newest is added, the last one removed.
  // A still has no steps, and shows the diff as written.
  const stepping = Number.isFinite(step);
  const now = Math.max(0, Math.min(step - from + 1, choices.length - 1));
  const look = (line: (typeof lines)[number]) => {
    const n = choices.indexOf(line);
    if (n < 0 || !stepping) return { sign: line[0], shown: true, faded: false };
    if (n > now) return { sign: "+" as const, shown: false, faded: false };
    if (n === now)
      return { sign: now === 0 ? ("" as const) : ("+" as const), shown: true, faded: false };
    // Only the one just replaced stays, struck out; the ones before it have gone.
    return { sign: "-" as const, shown: n === now - 1, faded: false };
  };
  const row = (shown: boolean): React.CSSProperties => ({
    height: shown ? lh : 0,
    opacity: shown ? 1 : 0,
    overflow: "hidden",
    lineHeight: `${lh}px`,
    transition: "height 300ms ease-out, opacity 320ms ease-out, background 320ms, color 320ms",
  });
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 36 }}>
      <div
        style={{
          fontFamily: mono,
          fontSize: size,
          width,
          boxSizing: "border-box",
          padding: "16px 0",
          background: brand.bgElevated,
          border: `1px solid ${brand.border}`,
          borderRadius: 14,
          whiteSpace: "pre",
        }}
      >
        {lines.map((line) => {
          const { sign, shown, faded } = look(line);
          const hue = sign === "-" ? tone.bad : sign === "+" ? tone.good : undefined;
          return (
            <div
              key={line[1]}
              style={{
                ...row(shown),
                padding: "0 36px 0 22px",
                borderLeft: `6px solid ${hue ?? "transparent"}`,
                background: hue
                  ? `color-mix(in srgb, ${hue} ${faded ? 8 : 16}%, transparent)`
                  : "transparent",
                color: faded ? brand.fgMuted : hue || line[0] !== "" ? brand.fg : brand.fgMuted,
              }}
            >
              <span style={{ display: "inline-block", width: size, color: hue }}>{sign}</span>
              {line[1]}
            </div>
          );
        })}
      </div>
      <div style={{ paddingTop: 17 }}>
        {lines.map((line) => {
          const { sign, shown, faded } = look(line);
          return (
            <div
              key={line[1]}
              style={{
                ...row(shown),
                fontFamily: hand,
                fontSize: Math.round(size * 1.45),
                whiteSpace: "nowrap",
                color: sign === "-" ? tone.bad : sign === "+" ? tone.good : brand.fg,
                opacity: !shown ? 0 : faded ? 0.45 : 1,
              }}
            >
              {line[2] ? `← ${line[2]}` : ""}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const slides: Slide[] = [
  {
    id: "title",
    heading: "Declare it. Verify it.",
    notes:
      "Hi, I'm Sam, I build Alchemy. This talk is about building a whole service as one declarative program: its infrastructure, its business domain, and its AI. And about what you get for declaring it: at every layer, something can verify it for you.",
    body: () => (
      <div style={{ textAlign: "center" }}>
        <div style={{ fontFamily: serif, fontSize: 140, fontWeight: 600, lineHeight: 1.05 }}>
          Declare it.
          <br />
          <C t="good">Verify it.</C>
        </div>
        <div style={{ fontSize: 38, color: brand.fgMuted, marginTop: 48 }}>
          infrastructure, domain and AI, as one program
        </div>
        <div style={{ fontFamily: mono, fontSize: 26, color: brand.fgDim, marginTop: 72 }}>
          Sam Goodwin · Alchemy · Effect Days 2026
        </div>
      </div>
    ),
  },
  keep("layers", {
    notes:
      "Here's what we're going to build. A whole service, in three layers. Infrastructure at the bottom: resources and the bindings between them, on any cloud. The domain in the middle: the rules and behaviour of the business, which doesn't know what cloud it's on. And AI on top: agentic processes that work across both. And we'll do the same two things at each layer. First, declare it: say what you want, and let the framework work out how. Then verify it: because it's declared, something other than you can check it. What does the checking is different at each layer, and that's what to watch for.",
  }),

  // ── Infrastructure ─────────────────────────────────────────────────────
  keep("layer-infra", {
    notes:
      "So, from the bottom up. The bottom layer is infrastructure: resources, and the bindings between them.",
  }),
  keep("extend", {
    act: `${INFRA} · declare`,
    title: "Declare resources, and the bindings between them",
    notes:
      "Here's infrastructure, declared. What you yield can be a resource: an SQS queue, with its settings. That's a node. And you can yield a binding, which is an edge to that node. This one says I may send to the queue. This one says I consume from it, ten messages at a time. And it returns an interface, enqueue, that closes over send. So the code on the left is the graph on the right. You didn't say how to create a queue, or in what order. You said what should exist.",
  }),
  keep("infra", {
    act: `${INFRA} · declare`,
    notes:
      "And the configuration is derived from that. You've all written the YAML on the right by hand. Here nobody writes it. The resource becomes an SQS queue with that timeout. The send binding becomes an IAM statement on whatever hosts this code: allow SendMessage, on this queue and nothing else. The consumer becomes an event source mapping. Each binding asks for exactly the access it uses, so least privilege is the default, and the policy can't drift from the code, because it comes from the code.",
  }),
  keep("constructor", {
    id: "service",
    act: `${INFRA} · declare`,
    title: "Your own service: an interface, implemented on R2",
    notes:
      "Now your own service on top. Storage is an interface: get a file. This Layer implements it on an R2 bucket: it yields the bucket, a resource, and read access to it, a binding, and get closes over them. The interface says nothing about a bucket. But look at the Layer's type at the bottom. It still needs two things from whoever uses it: an implementation of that read binding, and a provider, the code that knows how to create an R2 bucket. So the Layer carries its infrastructure requirements in its type. That's what the type checker gets to verify.",
  }),
  {
    id: "least-privilege",
    act: `${INFRA} · verify`,
    title: "Verified by the type checker: the code can't do more than it asked for",
    heading: "Verified by the type checker: the code can't do more than it asked for",
    notes:
      "First check. The binding asked for read access, so what it hands back is a read-only client. Try to add put, and it doesn't compile: there is no put on that client. So the policy and the code can't disagree in either direction. You can't use access you didn't ask for, and you find out in the editor, not in production with an access denied. Least privilege isn't reviewed afterwards. It's a type error.",
    body: () => (
      <Failing
        code={K.LEAST_PRIVILEGE}
        size={32}
        find="uploads.put(key, file)"
        error={K.LEAST_PRIVILEGE_ERROR}
        note="so the client has no put"
        cause={{ find: "R2.ReadBucket(bucket)", label: "asks for read access" }}
      />
    ),
  },
  keep("api-worker", {
    act: `${INFRA} · declare`,
    title: "A Worker says which implementation it runs on",
    notes:
      "Then something that runs it. A Worker yields Storage, the interface, and returns fetch. At the bottom, one line picks the implementation: Storage on R2, with the binding it asked for. That's the only place that knows which cloud. One requirement is still left over: the providers. Those belong to the Stack.",
  }),
  {
    id: "stack-error",
    act: `${INFRA} · verify`,
    title: "Verified by the type checker: nothing the Stack needs is missing",
    heading: "Verified by the type checker: nothing the Stack needs is missing",
    notes:
      "Second check. The Stack is the top of the program: it yields the Worker, and it lists the providers, the code that knows how to create each kind of resource. Because it yields the Worker, its type knows every resource underneath: a Worker, an R2 bucket. Take the providers away and it doesn't compile, and the error names what's missing. Same if you forget a binding's Layer. So an incomplete stack can't be deployed, because it can't be built.",
    body: () => (
      <Failing
        code={K.STACK_NO_PROVIDERS}
        size={36}
        find="providers: Layer.empty"
        error={K.STACK_ERROR}
        note="the Stack knows every resource beneath it"
      />
    ),
  },
  {
    id: "reconcile",
    act: `${INFRA} · declare`,
    title: "Declarative means reconciled: deploy makes the cloud match",
    heading: "Declarative means reconciled: deploy makes the cloud match",
    notes:
      "And then it deploys. Alchemy compares the program with what's in the cloud, plans what has to change, and makes it so: the bucket, the Worker, and the binding between them. Run it again and nothing happens, because the program describes the end state, not the steps. That's what declarative buys you here. It's always safe to run, by you or by an agent.",
    build: "Type the first command and reveal its output, then the second.",
    body: () => <Terminal lines={AGAIN} />,
  },
  {
    id: "deploy-test",
    act: `${INFRA} · verify`,
    title: "Verified by a test: deploy the Stack, use it, destroy it",
    heading: "Verified by a test: deploy the Stack, use it, destroy it",
    notes:
      "Third check, for what types can't tell you: does it work. Because the whole stack is one value, a test can deploy it. deploy(Stack) stands up a copy in a stage of its own, the test uses it the way a user would, over HTTP, and destroy takes it all down afterwards. Real cloud, real permissions, nothing shared and nothing left behind. So that's infrastructure: declared, and verified by the type checker and by tests that deploy it.",
    body: () => (
      <Code
        code={K.DEPLOY_TEST}
        size={25}
        labelWidth={430}
        marks={[
          { find: "beforeAll(deploy(Stack))", t: "iac", label: "the same Stack, in its own stage" },
          { find: "afterAll(destroy(Stack))", t: "bad", label: "nothing left behind" },
          {
            find: "client.get(`${url}/hello.txt`)",
            t: "runtime",
            label: "used the way a user would",
          },
        ]}
      />
    ),
  },

  // ── Domain ─────────────────────────────────────────────────────────────
  keep("layer-domain", {
    notes:
      "Up one. The domain is the business itself: its rules and its behaviour. It doesn't know which cloud it's on. And the question changes. Down below it was: is the infrastructure correct. Here it's: does the software do what the business means.",
  }),
  {
    id: "storming",
    center: true,
    act: `${DOMAIN} · declare`,
    title: "It starts on a wall: event storming",
    heading: "It starts on a wall: event storming",
    notes:
      "Alchemy Domain is inspired by event storming. It's a workshop technique: you put the people who run the business and the engineers in front of a wall, and you map the business with sticky notes. Orange is an event: something that happened, in the past tense. Blue is a command: something someone asks for. Yellow is who decides. Purple is a policy: whenever this happens, do that. Green is what people look at. It works because both sides can read it. The gap it closes is between how the business talks and how engineers think. The problem is what happens next: someone translates the wall into code, and the wall goes stale.",
    build: "Stick the notes on one at a time, in the order a workshop would.",
    body: () => (
      <Col gap={44} align="center">
        <div style={{ position: "relative", width: 1440, height: 520 }}>
          {WALL.map((n) => (
            <div
              key={n.text}
              style={{
                position: "absolute",
                left: n.x,
                top: n.y,
                width: 250,
                height: 210,
                boxSizing: "border-box",
                padding: 22,
                background: NOTE[n.kind],
                color: "#1c1814",
                fontFamily: hand,
                fontSize: n.text.length > 24 ? 33 : 42,
                lineHeight: 1.1,
                transform: `rotate(${n.tilt}deg)`,
                boxShadow: "0 10px 24px rgba(0,0,0,0.45)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
              }}
            >
              {n.text}
            </div>
          ))}
        </div>
        <div style={{ display: "flex", gap: 40, fontSize: 28 }}>
          {LEGEND.map(([kind, what]) => (
            <span key={kind} style={{ whiteSpace: "nowrap" }}>
              <span style={{ color: NOTE[kind] }}>■</span> {what}
            </span>
          ))}
        </div>
      </Col>
    ),
  },
  keep("domain-intro", {
    act: `${DOMAIN} · declare`,
    title: "Each sticky note becomes a declaration",
    notes:
      "So we map the notes straight to code, one declaration per note. A command asks for a change: withdraw money. An aggregate decides, and what happened is recorded as an event: money withdrawn. A view answers questions. A projection feeds your own stores. A policy decides what happens next. And a saga runs a process of several steps. The wall is the model. Nobody translates it.",
  }),
  {
    id: "command",
    act: `${DOMAIN} · declare`,
    title: "Commands and events, in the business's words",
    heading: "Commands and events, in the business's words",
    notes:
      "Here's the blue note and the orange note. The command is named as an instruction, WithdrawMoney, and it's a contract: what it carries, which events it may record, how it can be refused. The event is named in the past tense, because by the time anyone sees it, it's a fact. And a refusal is a value with the evidence in it, not an exception. Read these names aloud to someone at the bank and they'd say: yes, customers do that.",
    body: () => (
      <Code
        code={K.COMMAND}
        size={25}
        labelWidth={420}
        tints={[
          { lines: [1, 6], t: "runtime" },
          { lines: [8, 11], t: "domain" },
          { lines: [13, 16], t: "bad" },
        ]}
        marks={[
          { find: "Domain.Command(", t: "runtime", label: "a request: it can be refused" },
          { find: "Domain.Event(", t: "domain", label: "a fact: past tense" },
          { find: "Domain.Rejection(", t: "bad", label: "a refusal, with the evidence" },
        ]}
      />
    ),
  },
  keep("rules", {
    act: `${DOMAIN} · declare`,
    title: "The aggregate decides, and it's purely functional",
    notes:
      "The yellow note. The aggregate holds the rules. Given the account's state and a command, it decides: refuse, or record these events. And notice what's missing: there's no yield anywhere. No dependencies, so no side effects. The rules of the bank are a pure function, and that's a guarantee, not a convention. Hold on to that: it's what lets a solver read them in a few slides.",
  }),
  keep("policy", {
    act: `${DOMAIN} · declare`,
    title: "A policy: whenever this happens, do that",
    notes:
      "The purple note. The declaration says what it reacts to: an account's daily outflow was exceeded. The Layer says what to do, and this one touches the world: it yields a fraud-scoring service and the accounts, once, and returns the handler that runs for each event. Pure part in the declaration. Everything that reaches outside, in a Layer.",
  }),
  keep("saga", {
    act: `${DOMAIN} · declare`,
    title: "A saga: a process of several steps, as an Effect workflow",
    notes:
      "A saga is a process that takes several steps, like moving money between two accounts. It's an Effect workflow. Each step is an Activity, so it's durable: if the process restarts, a finished step isn't run again. And a step can carry a compensation. The debit's compensation is a refund. If the credit is refused, the refund runs, so money is never lost in between.",
  }),
  keep("projection", {
    act: `${DOMAIN} · declare`,
    title: "The model meets the real world through bindings",
    notes:
      "And this is where the domain connects to the layer below. A projection writes events somewhere you can query. The declaration says which events. The Layer yields a LedgerStore, and LedgerStore is exactly the kind of service we built in the infrastructure section: an interface, with a Layer on a database behind it, and a binding that grants the access. So the domain never names a cloud. It names interfaces, and Layers plug them into infrastructure.",
  }),
  keep("story", {
    act: `${DOMAIN} · verify`,
    title: "Verified by a story: behaviour, in the business's language",
    notes:
      "Now verify it. A story test talks about behaviour, not mechanics. Given an account with 50 in it, when Sam withdraws 80, it's refused, and the refusal says why. That's the sticky notes again: given these orange events, when this blue command, then this outcome. You could read it to the person who does the work. And because everything that reaches outside is a Layer, the test swaps them: the ledger in memory, the fraud service stubbed. Nothing is deployed to run it.",
  }),
  keep("invariants", {
    act: `${DOMAIN} · verify`,
    title: "Verified by a solver: say what must always be true",
    notes:
      "A story checks one example. The business has rules that must hold for every example. So you state them: an account is never overdrawn, a closed account stays closed. Remember the aggregate is a pure function. Pure code can be read by a solver. One test asks for all of it to be verified.",
  }),
  keep("proved", {
    act: `${DOMAIN} · verify`,
    notes:
      "And this is what comes back. Proved: for every state and every input, after any number of commands. Nobody picked an amount to withdraw. A solver read the TypeScript and showed no input breaks the rule. The rules that span many instances are checked by running every sequence of commands. So the business logic is verified before any infrastructure exists.",
  }),
  {
    id: "platforms",
    act: `${DOMAIN} · deploy`,
    title: "Then run it on any platform, in any cloud: swap one Layer",
    heading: "Then run it on any platform, in any cloud: swap one Layer",
    notes:
      "And then it has to run somewhere. A model needs a platform that gives each account its own single-threaded home and its own storage. That's one Layer. On Cloudflare it's Durable Objects. On Rivet it's actors, on your own cloud. With Effect Cluster it's entities, on AWS, GCP or anywhere you run containers. There's workerd, the open-source Workers runtime. And in memory, which is what the story tests used. And the second snippet is the same move one level down: a cluster's runners live in a pool, and the pool is a Layer too. ECS on AWS, Compute Engine on GCP, Fly machines, Kubernetes, Hetzner. The model, its rules, its tests and its proofs don't change. So that's the domain: declared in the business's language, verified by stories and by a solver.",
    body: () => (
      <Col gap={22} align="flex-start">
        <Diff lines={SWAP} size={25} width={1020} />
        <Diff lines={CLOUD} size={25} width={1020} />
      </Col>
    ),
  },

  // ── AI ─────────────────────────────────────────────────────────────────
  keep("layer-ai", {
    notes:
      "Up one more. The top layer is AI: agentic processes that work across everything below. And the question changes again. With an agent, what you want verified is: what can it reach.",
  }),
  keep("process", {
    act: `${AI} · declare`,
    title: "A process is prose that mentions declarations",
    notes:
      "Here's an AI process, declared. It's prose: instructions for the model. And each mention in it is a declaration we've already seen: a command of the bank, a view, a tool. They're real references, not strings, so the document is type-checked. And the mentions are the complete list of what this agent can do. Its dependencies are static: they're known at compile time, before any model runs.",
  }),
  keep("tool", {
    act: `${AI} · declare`,
    title: "A tool declares what it's allowed to touch",
    notes:
      "A tool is the same shape as everything else. Its declaration is a name and its arguments, which is all the model sees. Its implementation yields a bucket and permission to write to it, and returns the function that runs on every call. That binding is the same kind as in the infrastructure section, so it becomes the same policy: PutObject, on this one bucket. The model can call the tool. It can't see the bucket.",
  }),
  {
    id: "reach",
    center: true,
    act: `${AI} · verify`,
    title: "Verified by the type checker: what a process can reach is in its type",
    heading: "Verified by the type checker: what a process can reach is in its type",
    notes:
      "So put those together and you can read off what this agent can reach, without running it. The Assistant mentions two things in the bank and one tool. The tool has one binding, to one bucket, for one action. That's the whole graph, and it's all in the types. Mention a tool that nobody provides a Layer for, and the program doesn't compile. Add a mention, and the graph changes in the diff, where a reviewer sees it. Nothing is granted that isn't written down.",
    build: "Draw the process first, then each mention, then the tool's binding.",
    body: () => (
      <DomainGraph
        nodeW={380}
        colGap={230}
        nodes={[
          {
            id: "p",
            kind: "process",
            label: "Assistant",
            type: "a process: prose",
            col: 0,
            row: 1,
          },
          {
            id: "c",
            kind: "command",
            label: "DepositMoney",
            type: "a command of the bank",
            col: 1,
            row: 0,
          },
          {
            id: "v",
            kind: "view",
            label: "AccountSummary",
            type: "a view of the bank",
            col: 1,
            row: 1,
          },
          { id: "t", kind: "tool", label: "SaveStatement", type: "a tool", col: 1, row: 2 },
          { id: "b", kind: "resource", label: "Statements", type: "an S3 bucket", col: 2, row: 2 },
        ]}
        edges={[
          { from: "p", to: "c" },
          { from: "p", to: "v" },
          { from: "p", to: "t" },
          { from: "t", to: "b", label: "s3:PutObject" },
        ]}
      />
    ),
  },
  keep("gateway", {
    act: `${AI} · verify`,
    title: "Verified at runtime: a sandbox, with one more Layer",
    notes:
      "Types tell you what the program asks for. An agent also runs code you didn't write: a shell, a model's tool calls. That's a sandbox, and the risk is the credentials sitting in its environment. Look at this program. It's the one you'd write for a Worker: yield the binding, use it. The only new thing is one Layer at the bottom: a sandbox gateway. That deploys a small Worker next to the sandbox, and moves the bindings to it.",
  }),
  keep("three-places", {
    act: `${AI} · verify`,
    title: "The sandbox never holds a credential",
    notes:
      "Here's what that Layer does to this one line. At deploy, the GitHub token goes to the gateway, not the sandbox. In the gateway, it builds the real client, and keeps it. In the sandbox, it's a stand-in that calls the gateway. So the untrusted code can create an issue, and it can do nothing else, because it never holds the token. The declared access is the only access, and that's enforced while it runs. So that's AI: declared in prose and bindings, verified by the type checker and by a gateway.",
  }),

  // ── Close ──────────────────────────────────────────────────────────────
  {
    id: "verified",
    center: true,
    title: "Three layers, each one declared and verified",
    heading: "Three layers, each one declared and verified",
    notes:
      "So that's the whole service. Infrastructure: declared as resources and bindings, verified by the type checker and by tests that deploy it. The domain: declared in the business's own language, verified by stories and by a solver. AI: declared as prose and tools, verified by the type checker and by a gateway at runtime. And it's one program, so it type-checks as one unit and deploys as one unit.",
    body: () => <Layers active="all" verified={VERIFIED} />,
  },
  {
    id: "close",
    heading: "Declare it. Verify it. At every layer.",
    notes:
      "Declare it, verify it, at every layer. That matters more now than it did two years ago, because more and more of this code is written by an agent, and the faster something tells it it's wrong, the more you can trust what it ships. Thank you.",
    body: () => (
      <Statement sub={<span style={{ fontFamily: mono, fontSize: 32 }}>alchemy.run</span>}>
        <C t="construct">Declare it.</C>
        <br />
        <C t="good">Verify it.</C>
        <br />
        <span style={{ color: brand.fgMuted }}>At every layer.</span>
      </Statement>
    ),
  },
];
