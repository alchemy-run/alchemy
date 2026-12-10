import React, { useEffect, useState } from "react";
import { AbsoluteFill, continueRender, delayRender } from "remotion";
import { createHighlighter, type ThemedToken } from "shiki";
import { brand, CHAR, hand, mono, sans, serif, tone, type Tone } from "./theme.ts";

/** The Alchemy mark (website/public/alchemy-logo-dark.svg). */
export const Logo: React.FC<{ size: number }> = ({ size }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke={brand.moss}
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="12" cy="12" r="9.5" />
    <path d="M12 21.125 L4.0975 7.4375 L19.9025 7.4375 Z" />
    <circle cx="12" cy="12" r="1.3" fill={brand.ember} stroke="none" />
  </svg>
);

// ── Frame ────────────────────────────────────────────────────────────────

/** A small copy of the stack, with a marker for how far down this slide is. */
const Depth: React.FC<{ at: number }> = ({ at }) => {
  const W = 92;
  const H = 30;
  const STEP = 26;
  const plates: [string, string, number][] = [
    ["AI", brand.violet, 0.18],
    ["Domain", brand.ember, 1 - 0.7 * at],
    ["Infrastructure", brand.moss, 0.3 + 0.7 * at],
  ];
  const y = STEP + H / 2 + at * STEP;
  return (
    <div style={{ position: "absolute", top: 30, right: 96, width: 330, height: 96 }}>
      <svg width={330} height={96}>
        {[...plates].reverse().map(([name, hue, o]) => {
          const top = plates.findIndex((p) => p[0] === name) * STEP + 2;
          const cx = 330 - W / 2 - 2;
          return (
            <polygon
              key={name}
              points={`${cx},${top} ${cx + W / 2},${top + H / 2} ${cx},${top + H} ${cx - W / 2},${top + H / 2}`}
              fill={hue}
              fillOpacity={o}
              stroke={hue}
              strokeOpacity={Math.max(o, 0.35)}
              strokeWidth={2}
              strokeLinejoin="round"
            />
          );
        })}
        <line x1={196} y1={y} x2={226} y2={y} stroke={brand.fg} strokeWidth={3} />
        <path d={`M224,${y - 7} L236,${y} L224,${y + 7} z`} fill={brand.fg} />
      </svg>
      <div
        style={{
          position: "absolute",
          right: 146,
          top: y - 13,
          fontSize: 19,
          letterSpacing: 2.5,
          textTransform: "uppercase",
          fontWeight: 600,
          whiteSpace: "nowrap",
          color: at >= 0.5 ? brand.moss : brand.ember,
        }}
      >
        {at >= 0.99
          ? "infrastructure"
          : at <= 0.01
            ? "domain"
            : at >= 0.5
              ? "into infrastructure"
              : "the domain, wired up"}
      </div>
    </div>
  );
};

export const Frame: React.FC<{
  act?: string;
  title?: React.ReactNode;
  n?: number;
  /** Centre the body. Otherwise it starts at the left margin, so code doesn't move between slides. */
  center?: boolean;
  /** Where the slide sits between the domain (0) and infrastructure (1). */
  depth?: number;
  children?: React.ReactNode;
}> = ({ act, title, n, center, depth, children }) => (
  <AbsoluteFill style={{ background: brand.bg, color: brand.fg, fontFamily: sans }}>
    <div
      style={{
        position: "absolute",
        top: 44,
        left: 96,
        display: "flex",
        alignItems: "center",
        gap: 16,
      }}
    >
      <Logo size={44} />
      <span style={{ fontSize: 30, fontWeight: 600, letterSpacing: -0.5 }}>alchemy</span>
      {act ? (
        <span
          style={{
            marginLeft: 20,
            paddingLeft: 24,
            borderLeft: `2px solid ${brand.border}`,
            fontSize: 22,
            letterSpacing: 3,
            textTransform: "uppercase",
            color: brand.fgMuted,
            fontWeight: 600,
          }}
        >
          {act}
        </span>
      ) : null}
    </div>
    {depth !== undefined ? <Depth at={depth} /> : null}
    {title ? (
      <div
        style={{
          position: "absolute",
          top: 118,
          left: 96,
          right: 96,
          fontSize: 52,
          fontWeight: 600,
          letterSpacing: -1,
          lineHeight: 1.15,
        }}
      >
        {title}
      </div>
    ) : null}
    <div
      style={{
        position: "absolute",
        top: title ? 220 : 0,
        left: 96,
        right: 96,
        bottom: 80,
        display: "flex",
        alignItems: "center",
        justifyContent: center || !title ? "center" : "flex-start",
        gap: 56,
      }}
    >
      {children}
    </div>
    {n !== undefined ? (
      <div
        style={{
          position: "absolute",
          bottom: 36,
          right: 96,
          fontFamily: mono,
          fontSize: 18,
          color: brand.fgDim,
        }}
      >
        {String(n).padStart(2, "0")}
      </div>
    ) : null}
  </AbsoluteFill>
);

/** Big centred statement. */
export const Statement: React.FC<{ children: React.ReactNode; sub?: React.ReactNode }> = ({
  children,
  sub,
}) => (
  <div style={{ textAlign: "center", maxWidth: 1500 }}>
    <div style={{ fontFamily: serif, fontSize: 84, lineHeight: 1.15, fontWeight: 600 }}>
      {children}
    </div>
    {sub ? (
      <div style={{ marginTop: 40, fontSize: 34, color: brand.fgMuted, lineHeight: 1.4 }}>
        {sub}
      </div>
    ) : null}
  </div>
);

export const C: React.FC<{ t?: Tone; children: React.ReactNode }> = ({ t, children }) => (
  <span style={{ color: t ? tone[t] : undefined }}>{children}</span>
);

export const M: React.FC<{ t?: Tone; children: React.ReactNode }> = ({ t, children }) => (
  <span style={{ fontFamily: mono, color: t ? tone[t] : undefined, fontSize: "0.85em" }}>
    {children}
  </span>
);

// ── Code ─────────────────────────────────────────────────────────────────

let highlighter: ReturnType<typeof createHighlighter> | undefined;
const getHighlighter = () =>
  (highlighter ??= createHighlighter({ themes: ["vitesse-dark"], langs: ["typescript", "json"] }));

export type Mark = {
  /** Text to find; the nth (0-based) occurrence across the snippet. */
  find: string;
  nth?: number;
  t: Tone;
  kind?: "underline" | "box" | "strike";
  label?: string;
};

export type Tint = { lines: [number, number]; t: Tone };

const useTokens = (code: string, lang: "typescript" | "json") => {
  const [tokens, setTokens] = useState<ThemedToken[][] | null>(null);
  const [handle] = useState(() => delayRender(`highlight ${code.slice(0, 20)}`));
  useEffect(() => {
    getHighlighter()
      .then((h) => h.codeToTokensBase(code, { lang, theme: "vitesse-dark" }))
      .then((t) => {
        setTokens(t);
        continueRender(handle);
      });
  }, [code, lang, handle]);
  return tokens;
};

const locate = (lines: string[], find: string, nth = 0) => {
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    let from = 0;
    for (;;) {
      const col = lines[i]!.indexOf(find, from);
      if (col < 0) break;
      if (seen === nth) return { line: i, col };
      seen++;
      from = col + 1;
    }
  }
  throw new Error(`mark not found: ${find}`);
};

const LABEL_SIZE = 36;
/**
 * Labels sit beside their line, pushed down when the one above would
 * overlap. Height is estimated from Caveat's ~0.42em average advance.
 */
const placeLabels = <T extends { line: number; label?: string }>(
  marks: T[],
  o: { top: number; lh: number; width: number },
) => {
  let floor = -Infinity;
  return [...marks]
    .sort((a, b) => a.line - b.line)
    .map((m) => {
      if (!m.label) return { m, top: 0 };
      const top = Math.max(o.top + m.line * o.lh, floor + 6);
      const rows = Math.ceil((m.label.length * LABEL_SIZE * 0.42) / (o.width - 40));
      floor = top + rows * LABEL_SIZE * 1.05;
      return { m, top };
    });
};

export const Code: React.FC<{
  code: string;
  file?: string;
  size?: number;
  lang?: "typescript" | "json";
  marks?: Mark[];
  tints?: Tint[];
  /** 1-based inclusive line ranges kept bright; others dim. */
  focus?: [number, number][];
  badge?: string;
  /** Width reserved to the right for labels. */
  labelWidth?: number;
}> = ({
  code,
  file,
  size = 28,
  lang = "typescript",
  marks = [],
  tints = [],
  focus,
  badge,
  labelWidth,
}) => {
  const tokens = useTokens(code, lang);
  const lines = code.split("\n");
  const lh = Math.round(size * 1.55);
  const cw = size * CHAR;
  const longest = Math.max(...lines.map((l) => l.length));
  const pad = 32;
  const codeW = longest * cw + pad * 2;
  const labelled = marks.some((m) => m.label);
  const lw = labelWidth ?? (labelled ? 420 : 0);
  const located = marks.map((m) => ({ ...m, ...locate(lines, m.find, m.nth) }));
  const isDim = (i: number) => focus && !focus.some(([a, b]) => i + 1 >= a && i + 1 <= b);

  return (
    <div style={{ position: "relative", width: codeW + lw, flexShrink: 0 }}>
      <div
        style={{
          width: codeW,
          background: brand.bgElevated,
          border: `1px solid ${brand.border}`,
          borderRadius: 14,
          overflow: "hidden",
        }}
      >
        {file || badge ? (
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              padding: "12px 24px",
              borderBottom: `1px solid ${brand.border}`,
              fontFamily: mono,
              fontSize: 19,
              color: brand.fgMuted,
            }}
          >
            <span>{file}</span>
            {badge ? <span style={{ color: brand.ember }}>{badge}</span> : null}
          </div>
        ) : null}
        <div style={{ position: "relative", padding: `${pad - 8}px 0` }}>
          {tints.map((tn, i) => (
            <div
              key={i}
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: pad - 8 + (tn.lines[0] - 1) * lh,
                height: (tn.lines[1] - tn.lines[0] + 1) * lh,
                background: `${tone[tn.t]}14`,
                borderLeft: `5px solid ${tone[tn.t]}`,
              }}
            />
          ))}
          {lines.map((line, i) => (
            <div
              key={i}
              style={{
                position: "relative",
                height: lh,
                lineHeight: `${lh}px`,
                paddingLeft: pad,
                fontFamily: mono,
                fontSize: size,
                whiteSpace: "pre",
                opacity: isDim(i) ? 0.28 : 1,
              }}
            >
              {tokens?.[i]
                ? tokens[i]!.map((tk, j) => (
                    <span key={j} style={{ color: tk.color }}>
                      {tk.content}
                    </span>
                  ))
                : line || " "}
            </div>
          ))}
          {located.map((m, i) => {
            const x = pad + m.col * cw;
            const y = pad - 8 + m.line * lh;
            const w = m.find.length * cw;
            const c = tone[m.t];
            const kind = m.kind ?? "underline";
            return (
              <React.Fragment key={i}>
                {kind === "box" ? (
                  <div
                    style={{
                      position: "absolute",
                      left: x - 8,
                      top: y + 4,
                      width: w + 16,
                      height: lh - 8,
                      border: `3px solid ${c}`,
                      borderRadius: 10,
                    }}
                  />
                ) : kind === "strike" ? (
                  <div
                    style={{
                      position: "absolute",
                      left: x - 4,
                      top: y + lh / 2,
                      width: w + 8,
                      height: 4,
                      background: c,
                      borderRadius: 2,
                    }}
                  />
                ) : (
                  <div
                    style={{
                      position: "absolute",
                      left: x,
                      top: y + lh - 8,
                      width: w,
                      height: 4,
                      background: c,
                      borderRadius: 2,
                    }}
                  />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>
      {placeLabels(located, {
        top: (file || badge ? 47 : 0) + pad - 8 - 6,
        lh,
        width: lw - 28,
      }).map(({ m, top }, i) =>
        m.label ? (
          <div
            key={i}
            style={{
              position: "absolute",
              left: codeW + 28,
              width: lw - 28,
              top,
              fontFamily: hand,
              fontSize: LABEL_SIZE,
              lineHeight: 1.05,
              color: tone[m.t],
              display: "flex",
              gap: 10,
            }}
          >
            <span>←</span>
            <span>{m.label}</span>
          </div>
        ) : null,
      )}
    </div>
  );
};

// ── Panels ───────────────────────────────────────────────────────────────

export const Panel: React.FC<{
  title?: React.ReactNode;
  t?: Tone;
  width?: number;
  children: React.ReactNode;
}> = ({ title, t, width, children }) => (
  <div
    style={{
      width,
      flexShrink: 0,
      background: brand.panel,
      border: `1px solid ${t ? tone[t] : brand.border}`,
      borderRadius: 14,
      padding: "24px 28px",
    }}
  >
    {title ? (
      <div
        style={{
          fontSize: 20,
          letterSpacing: 2,
          textTransform: "uppercase",
          color: t ? tone[t] : brand.fgMuted,
          fontWeight: 600,
          marginBottom: 16,
        }}
      >
        {title}
      </div>
    ) : null}
    <div style={{ fontSize: 28, lineHeight: 1.45 }}>{children}</div>
  </div>
);

export const Chip: React.FC<{ t: Tone; children: React.ReactNode; note?: string }> = ({
  t,
  children,
  note,
}) => (
  <div style={{ marginBottom: 14 }}>
    <span
      style={{
        display: "inline-block",
        fontFamily: mono,
        fontSize: 24,
        padding: "6px 14px",
        borderRadius: 8,
        border: `2px solid ${tone[t]}`,
        color: tone[t],
        background: `${tone[t]}14`,
      }}
    >
      {children}
    </span>
    {note ? (
      <div style={{ fontFamily: hand, fontSize: 30, color: brand.fgMuted, marginTop: 4 }}>
        {note}
      </div>
    ) : null}
  </div>
);

export const Col: React.FC<{ gap?: number; children: React.ReactNode; align?: string }> = ({
  gap = 28,
  children,
  align = "stretch",
}) => (
  <div style={{ display: "flex", flexDirection: "column", gap, alignItems: align }}>{children}</div>
);

// ── Diagram ──────────────────────────────────────────────────────────────

export type Node = {
  id: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
  title: string;
  sub?: string;
  t?: Tone;
  ghost?: boolean;
};
export type Edge = { from: string; to: string; label?: string; t?: Tone; dashed?: boolean };
export type Group = { label: string; x: number; y: number; w: number; h: number; t: Tone };

const edgePoint = (n: Required<Pick<Node, "x" | "y" | "w" | "h">>, tx: number, ty: number) => {
  const cx = n.x + n.w / 2;
  const cy = n.y + n.h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  const s = Math.min(Math.abs(n.w / 2 / (dx || 1e-9)), Math.abs(n.h / 2 / (dy || 1e-9)));
  return { x: cx + dx * s, y: cy + dy * s };
};

/** Unit normal of p→q, pointing up (or left on verticals). */
const normal = (p: { x: number; y: number }, q: { x: number; y: number }) => {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const len = Math.hypot(dx, dy) || 1;
  const n = { x: dy / len, y: -dx / len };
  return n.y > 0 || (n.y === 0 && n.x > 0) ? { x: -n.x, y: -n.y } : n;
};

export const Diagram: React.FC<{
  width: number;
  height: number;
  nodes: Node[];
  edges?: Edge[];
  groups?: Group[];
}> = ({ width, height, nodes, edges = [], groups = [] }) => {
  const full = nodes.map((n) => ({ ...n, w: n.w ?? 260, h: n.h ?? (n.sub ? 96 : 70) }));
  const byId = Object.fromEntries(full.map((n) => [n.id, n]));
  return (
    <svg width={width} height={height} style={{ overflow: "visible", flexShrink: 0 }}>
      <defs>
        {Object.entries(tone).map(([k, c]) => (
          <marker
            key={k}
            id={`arrow-${k}`}
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="8"
            markerHeight="8"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill={c} />
          </marker>
        ))}
      </defs>
      {groups.map((g, i) => (
        <g key={i}>
          <rect
            x={g.x}
            y={g.y}
            width={g.w}
            height={g.h}
            rx={18}
            fill={`${tone[g.t]}0d`}
            stroke={tone[g.t]}
            strokeOpacity={0.5}
            strokeDasharray="8 8"
            strokeWidth={2}
          />
          <text
            x={g.x + 20}
            y={g.y + 36}
            fill={tone[g.t]}
            fontFamily={sans}
            fontSize={22}
            fontWeight={600}
            letterSpacing={2}
          >
            {g.label.toUpperCase()}
          </text>
        </g>
      ))}
      {edges.map((e, i) => {
        const a = byId[e.from]!;
        const b = byId[e.to]!;
        const p = edgePoint(a, b.x + b.w / 2, b.y + b.h / 2);
        const q = edgePoint(b, a.x + a.w / 2, a.y + a.h / 2);
        const t = e.t ?? "muted";
        return (
          <g key={i}>
            <line
              x1={p.x}
              y1={p.y}
              x2={q.x}
              y2={q.y}
              stroke={tone[t]}
              strokeWidth={3}
              strokeDasharray={e.dashed ? "10 8" : undefined}
              markerEnd={`url(#arrow-${t})`}
            />
            {e.label ? (
              <text
                x={(p.x + q.x) / 2 + normal(p, q).x * 22}
                y={(p.y + q.y) / 2 + normal(p, q).y * 22 + 10}
                textAnchor="middle"
                fill={tone[t]}
                fontFamily={hand}
                fontSize={30}
                stroke={brand.bg}
                strokeWidth={8}
                paintOrder="stroke"
              >
                {e.label}
              </text>
            ) : null}
          </g>
        );
      })}
      {full.map((n) => {
        const c = n.t ? tone[n.t] : brand.fgMuted;
        return (
          <g key={n.id} opacity={n.ghost ? 0.45 : 1}>
            <rect
              x={n.x}
              y={n.y}
              width={n.w}
              height={n.h}
              rx={12}
              fill={brand.panel}
              stroke={c}
              strokeWidth={2.5}
              strokeDasharray={n.ghost ? "8 6" : undefined}
            />
            <text
              x={n.x + n.w / 2}
              y={n.y + (n.sub ? 40 : n.h / 2 + 9)}
              textAnchor="middle"
              fill={brand.fg}
              fontFamily={sans}
              fontSize={26}
              fontWeight={600}
            >
              {n.title}
            </text>
            {n.sub ? (
              <text
                x={n.x + n.w / 2}
                y={n.y + 74}
                textAnchor="middle"
                fill={c}
                fontFamily={mono}
                fontSize={18}
              >
                {n.sub}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
};
