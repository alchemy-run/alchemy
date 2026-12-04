import type { Html } from "effect/ui/html";
import type { IconNode, ResourceCategory } from "../src/internal/ResourceType/ResourceTypeUI.ts";
import { Shapes } from "./Icon.ts";

/** The palette of each category in `index.css`. Categories without one of their own use `other`. */
const ICON_PALETTES = {
  compute: "iso-compute",
  database: "iso-database",
  storage: "iso-storage",
  queue: "iso-queue",
  email: "iso-email",
  network: "iso-other",
  dns: "iso-other",
  eventing: "iso-other",
  ai: "iso-other",
  auth: "iso-other",
  security: "iso-other",
  observability: "iso-other",
  cdn: "iso-other",
  media: "iso-other",
  config: "iso-other",
  billing: "iso-other",
  other: "iso-other",
} satisfies Record<ResourceCategory, string>;

/** The palette of each provider prefix in `index.css`. It takes precedence over the category. */
const PROVIDER_PALETTES = [["Convex.", "iso-convex"]] as const;

const COS = Math.cos(Math.PI / 6);

/** The isometric projection of a point: x to the lower right, y to the lower left, z up. */
const project = (x: number, y: number, z: number) => [(x - y) * COS, (x + y) / 2 - z] as const;

const points = (corners: ReadonlyArray<readonly [number, number, number]>) =>
  corners
    .map(([x, y, z]) =>
      project(x, y, z)
        .map((n) => n.toFixed(3))
        .join(","),
    )
    .join(" ");

type Box = Record<"x" | "y" | "z" | "w" | "d" | "h", number>;

const Slab = <M>(h: Html.H<M>, { x, y, z, w, d, h: height }: Box) => [
  h.polygon
    .attr(
      "points",
      points([
        [x, y + d, z],
        [x + w, y + d, z],
        [x + w, y + d, z + height],
        [x, y + d, z + height],
      ]),
    )
    .style({ fill: "var(--iso-left)" }),
  h.polygon
    .attr(
      "points",
      points([
        [x + w, y, z],
        [x + w, y + d, z],
        [x + w, y + d, z + height],
        [x + w, y, z + height],
      ]),
    )
    .style({ fill: "var(--iso-right)" }),
  h.polygon
    .attr(
      "points",
      points([
        [x, y, z + height],
        [x + w, y, z + height],
        [x + w, y + d, z + height],
        [x, y + d, z + height],
      ]),
    )
    .style({ fill: "var(--iso-top)" }),
];

/** An upright cylinder of radius `r` on the point (0, 0, z), with `bands` rings clipped to its side. */
const Cylinder = <M>(
  h: Html.H<M>,
  { z, r, height, bands, id }: { z: number; r: number; height: number; bands: number; id: string },
) => {
  const rx = r * Math.SQRT2 * COS;
  const ry = (r * Math.SQRT2) / 2;
  const [bx, by] = project(0, 0, z);
  const [tx, ty] = project(0, 0, z + height);
  const side = `M${tx - rx} ${ty}V${by}A${rx} ${ry} 0 0 0 ${bx + rx} ${by}V${ty}Z`;
  return [
    h.defs.children(
      h.linearGradient
        .attrs({
          id: `${id}g`,
          x1: String(bx - rx),
          x2: String(bx + rx),
          gradientUnits: "userSpaceOnUse",
        })
        .children(
          h.stop.attr("offset", ".5").style({ stopColor: "var(--iso-left)" }),
          h.stop.attr("offset", ".5").style({ stopColor: "var(--iso-right)" }),
        ),
      h.clipPath.attr("id", `${id}c`).children(h.path.attr("d", side)),
    ),
    h.path.attrs({ d: side, fill: `url(#${id}g)` }),
    h.g.attr("clip-path", `url(#${id}c)`).children(
      Array.from({ length: bands }, (_, index) => {
        const [, y] = project(0, 0, z + (height * (index + 1)) / (bands + 1));
        return h.path
          .attrs({
            d: `M${bx - rx - 1} ${y}A${rx} ${ry} 0 0 0 ${bx + rx + 1} ${y}`,
            fill: "none",
            "stroke-width": String(r * 0.12),
          })
          .style({ stroke: "var(--iso-top)" });
      }),
    ),
    h.ellipse
      .attrs({ cx: String(tx), cy: String(ty), rx: String(rx), ry: String(ry) })
      .style({ fill: "var(--iso-top)" }),
  ];
};

/** The Lucide `icon`, upright on the centre of the top face square at (x, y, z) with side `size`. */
const Mark = <M>(
  h: Html.H<M>,
  icon: IconNode,
  { x, y, z, size }: Record<"x" | "y" | "z" | "size", number>,
) => {
  const [cx, cy] = project(x + size / 2, y + size / 2, z);
  const unit = (size * 0.85) / 24;
  return h.g
    .attrs({
      transform: `translate(${cx - 12 * unit} ${cy - 13 * unit}) scale(${unit})`,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "3",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    })
    .style({ color: "var(--iso-ink)" })
    .children(Shapes(h, icon));
};

const solid = <M>(h: Html.H<M>, { resourceType, category, icon, id }: IsometricIconOptions) => {
  if (resourceType === "Convex.Deployment") {
    return [
      Slab(h, { x: -6, y: -6, z: -4.6, w: 12, d: 12, h: 1.9 }),
      Slab(h, { x: -6, y: -6, z: -2.2, w: 12, d: 12, h: 1.9 }),
      Slab(h, { x: -6, y: -6, z: 0.2, w: 12, d: 12, h: 1.9 }),
      Mark(h, icon, { x: -4, y: -4, z: 2.1, size: 8 }),
    ];
  }
  switch (category) {
    case "compute":
      return [
        Slab(h, { x: -6, y: -6, z: -3.5, w: 12, d: 12, h: 2.6 }),
        Slab(h, { x: -6, y: -6, z: -0.2, w: 12, d: 12, h: 2.6 }),
        Mark(h, icon, { x: -4, y: -4, z: 2.4, size: 8 }),
      ];
    case "database":
      return [
        Cylinder(h, { z: -6, r: 6.3, height: 10, bands: 2, id }),
        Mark(h, icon, { x: -3.2, y: -3.2, z: 4, size: 6.4 }),
      ];
    case "storage":
      return [
        Cylinder(h, { z: -6, r: 6.3, height: 9, bands: 0, id }),
        Mark(h, icon, { x: -3.4, y: -3.4, z: 3, size: 6.8 }),
      ];
    case "queue":
      return [
        Slab(h, { x: -6, y: -6, z: -5, w: 12, d: 12, h: 1.6 }),
        Slab(h, { x: -6, y: -6, z: -2.6, w: 12, d: 12, h: 1.6 }),
        Slab(h, { x: -6, y: -6, z: -0.2, w: 12, d: 12, h: 1.6 }),
        Mark(h, icon, { x: -4, y: -4, z: 1.4, size: 8 }),
      ];
    case "email":
      return [
        Slab(h, { x: -6, y: -6, z: -2, w: 12, d: 12, h: 2.4 }),
        Mark(h, icon, { x: -4, y: -4, z: 0.4, size: 8 }),
      ];
    default:
      return [
        Slab(h, { x: -5.5, y: -5.5, z: -4.5, w: 11, d: 11, h: 7.5 }),
        Mark(h, icon, { x: -3.8, y: -3.8, z: 3, size: 7.6 }),
      ];
  }
};

type IsometricIconOptions = {
  readonly resourceType: string;
  readonly category: ResourceCategory;
  readonly icon: IconNode;
  /** Unique in the page: it names the cylinder's gradient and clip path. */
  readonly id: string;
};

/**
 * The solid of a resource type: slabs for compute, queues and email, a cylinder for data, a block
 * otherwise. A Convex deployment is three slabs, whatever its category.
 */
export const IsometricIcon = <M>(h: Html.H<M>, options: IsometricIconOptions) => {
  const palette =
    PROVIDER_PALETTES.find(([prefix]) => options.resourceType.startsWith(prefix))?.[1] ??
    ICON_PALETTES[options.category];
  return h.svg
    .attrs({ "aria-hidden": "true", viewBox: "-11.5 -10 23 22" })
    .class("h-[2.6875em] w-[2.75em] shrink-0", palette)
    .children(solid(h, options).flat());
};
