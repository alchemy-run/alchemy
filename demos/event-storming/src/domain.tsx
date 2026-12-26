import React from "react";
// The website's own shapes, icons and colours, so slides match the Domain docs.
import { KINDS, type Kind } from "../../../website/src/components/domain/kinds.ts";
import { brand, mono } from "./theme.ts";

const INK = "#1b1813";
const darker = (hue: string, keep: number) => `color-mix(in srgb, ${hue} ${keep}%, black)`;

/**
 * One building block, drawn as the docs draw it (website/src/components/
 * domain/DomainNode.astro) at slide scale: the kind's shape, filled with its
 * colour, with its icon beside the label.
 */
const DomainNode: React.FC<{ kind: Kind; w: number; h: number; label: string; type?: string }> = ({
  kind,
  w,
  h,
  label,
  type,
}) => {
  const style = KINDS[kind];
  const ICON = 36;
  const GAP = 14;
  const LABEL = 30;
  const labelWidth = label.length * LABEL * 0.6;
  const left = (w - (ICON + GAP + labelWidth)) / 2;
  const labelY = type ? h / 2 - 14 : h / 2 + 2;
  const TIP = 28;
  const CUT = 22;
  const FOLD = 30;
  const outline = (() => {
    switch (style.shape) {
      case "arrow":
        return `M 14 0 H ${w - TIP} L ${w} ${h / 2} L ${w - TIP} ${h} H 14 Q 0 ${h} 0 ${h - 14} V 14 Q 0 0 14 0 Z`;
      case "arrowBack":
        return `M ${TIP} 0 H ${w - 14} Q ${w} 0 ${w} 14 V ${h - 14} Q ${w} ${h} ${w - 14} ${h} H ${TIP} L 0 ${h / 2} Z`;
      case "record":
        return `M 10 0 H ${w - FOLD} L ${w} ${FOLD} V ${h - 10} Q ${w} ${h} ${w - 10} ${h} H 10 Q 0 ${h} 0 ${h - 10} V 10 Q 0 0 10 0 Z`;
      case "octagon":
        return `M ${CUT} 0 H ${w - CUT} L ${w} ${CUT} V ${h - CUT} L ${w - CUT} ${h} H ${CUT} L 0 ${h - CUT} V ${CUT} Z`;
      case "sheet":
        return `M 14 0 H ${w - 14} Q ${w} 0 ${w} 14 V ${h - 7} Q ${w * 0.75} ${h - 21} ${w / 2} ${h - 7} T 0 ${h - 7} V 14 Q 0 0 14 0 Z`;
      case "hex":
        return `M ${TIP} 0 H ${w - TIP} L ${w} ${h / 2} L ${w - TIP} ${h} H ${TIP} L 0 ${h / 2} Z`;
      default:
        return undefined;
    }
  })();
  const bg = {
    fill: style.hue,
    stroke: darker(style.hue, 70),
    strokeWidth: 3,
    strokeLinejoin: "round" as const,
    ...(style.shape === "outside" ? { strokeDasharray: "12 9", stroke: style.hue } : {}),
  };
  return (
    <g>
      {style.shape === "stack" ? (
        <>
          <rect
            x={18}
            y={18}
            width={w}
            height={h}
            rx={18}
            style={{ fill: darker(style.hue, 75) }}
          />
          <rect x={9} y={9} width={w} height={h} rx={18} style={{ fill: darker(style.hue, 75) }} />
        </>
      ) : null}
      {outline ? (
        <path d={outline} style={bg} />
      ) : (
        <rect width={w} height={h} rx={style.shape === "pill" ? h / 2 : 18} style={bg} />
      )}
      {style.shape === "boundary" ? (
        <rect
          x={9}
          y={9}
          width={w - 18}
          height={h - 18}
          rx={11}
          fill="none"
          stroke={INK}
          strokeOpacity={0.45}
          strokeWidth={2}
        />
      ) : null}
      {style.shape === "record" ? (
        <path
          d={`M ${w - FOLD} 0 V ${FOLD} H ${w}`}
          style={{ fill: darker(style.hue, 70), stroke: darker(style.hue, 70), strokeWidth: 2 }}
        />
      ) : null}
      <g transform={`translate(${left}, ${labelY - ICON / 2}) scale(${ICON / 24})`}>
        {style.icon.map((d) => (
          <path
            key={d}
            d={d}
            fill="none"
            stroke={INK}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
      </g>
      <text
        x={left + ICON + GAP}
        y={labelY}
        dominantBaseline="middle"
        style={{ fontFamily: mono, fontSize: LABEL, fontWeight: 700, fill: INK }}
      >
        {label}
      </text>
      {type ? (
        <text
          x={w / 2}
          y={h / 2 + 30}
          textAnchor="middle"
          dominantBaseline="middle"
          style={{ fontFamily: mono, fontSize: 21, fill: INK, fillOpacity: 0.78 }}
        >
          {type}
        </text>
      ) : null}
    </g>
  );
};

export type DomainNodeIn = {
  id: string;
  kind: Kind;
  label: string;
  type?: string;
  col: number;
  row: number;
};
export type DomainEdgeIn = { from: string; to: string; label?: string; dashed?: boolean };

/**
 * Domain building blocks on a grid, as in the docs' `<DAG />`: straight
 * edges along a row or a column, and an elbow between rows.
 */
export const DomainGraph: React.FC<{
  nodes: DomainNodeIn[];
  edges: DomainEdgeIn[];
  nodeW?: number;
  nodeH?: number;
  colGap?: number;
  rowGap?: number;
}> = ({ nodes, edges, nodeW = 360, nodeH = 132, colGap = 96, rowGap = 72 }) => {
  const cols = Math.max(...nodes.map((n) => n.col)) + 1;
  const rows = Math.max(...nodes.map((n) => n.row)) + 1;
  const width = cols * nodeW + (cols - 1) * colGap;
  const height = rows * nodeH + (rows - 1) * rowGap;
  const at = (n: DomainNodeIn) => ({ x: n.col * (nodeW + colGap), y: n.row * (nodeH + rowGap) });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return (
    <svg width={width} height={height} style={{ overflow: "visible" }}>
      <defs>
        <marker
          id="domain-tip"
          markerUnits="userSpaceOnUse"
          markerWidth="18"
          markerHeight="18"
          refX="16"
          refY="9"
          orient="auto"
        >
          <path d="M0,0 L18,9 L0,18 z" fill={brand.fgMuted} />
        </marker>
      </defs>
      {edges.map((e) => {
        const a = byId.get(e.from)!;
        const b = byId.get(e.to)!;
        const p = at(a);
        const q = at(b);
        let d: string;
        let lx: number;
        let ly: number;
        if (a.row === b.row) {
          d = `M${p.x + nodeW},${p.y + nodeH / 2} H${q.x}`;
          lx = (p.x + nodeW + q.x) / 2;
          ly = p.y + nodeH / 2 - 16;
        } else if (a.col === b.col) {
          const up = b.row < a.row;
          d = `M${p.x + nodeW / 2},${up ? p.y : p.y + nodeH} V${up ? q.y + nodeH : q.y}`;
          lx = p.x + nodeW / 2 + 18;
          ly = (up ? p.y + q.y + nodeH : p.y + nodeH + q.y) / 2;
        } else {
          const mid = p.x + nodeW + colGap / 2;
          d = `M${p.x + nodeW},${p.y + nodeH / 2} H${mid} V${q.y + nodeH / 2} H${q.x}`;
          lx = mid + 14;
          ly = (p.y + q.y + nodeH) / 2;
        }
        return (
          <g key={`${e.from}-${e.to}`}>
            <path
              d={d}
              fill="none"
              stroke={brand.fgMuted}
              strokeWidth={3}
              strokeDasharray={e.dashed ? "8 8" : undefined}
              markerEnd="url(#domain-tip)"
            />
            {e.label ? (
              <text
                x={lx}
                y={ly}
                textAnchor={a.row === b.row ? "middle" : "start"}
                dominantBaseline="middle"
                style={{ fontFamily: mono, fontSize: 20, fill: brand.fgMuted }}
              >
                {e.label}
              </text>
            ) : null}
          </g>
        );
      })}
      {nodes.map((n) => {
        const p = at(n);
        return (
          <g key={n.id} transform={`translate(${p.x}, ${p.y})`}>
            <DomainNode kind={n.kind} w={nodeW} h={nodeH} label={n.label} type={n.type} />
          </g>
        );
      })}
    </svg>
  );
};
