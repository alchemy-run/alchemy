import type { Html } from "effect/ui/html";

/** A Lucide drawing: the `IconNode` of `lucide` or of ResourceType/ResourceTypeUI.ts. */
type Drawing = ReadonlyArray<
  readonly [tag: string, attributes: Readonly<Record<string, string | number | undefined>>]
>;

/** The SVG child elements of `drawing`, for a 24 by 24 view box. */
export const Shapes = <M>(h: Html.H<M>, drawing: Drawing) =>
  drawing.map(([tag, attributes]) => {
    const attrs = Object.fromEntries(
      Object.entries(attributes).flatMap(([name, value]) =>
        value === undefined ? [] : [[name, String(value)]],
      ),
    );
    switch (tag) {
      case "circle":
        return h.circle.attrs(attrs);
      case "ellipse":
        return h.ellipse.attrs(attrs);
      case "line":
        return h.line.attrs(attrs);
      case "polygon":
        return h.polygon.attrs(attrs);
      case "polyline":
        return h.polyline.attrs(attrs);
      case "rect":
        return h.rect.attrs(attrs);
      default:
        return h.path.attrs(attrs);
    }
  });

/** A Lucide icon, stroked in the text colour. */
export const Icon = <M>(h: Html.H<M>, drawing: Drawing, className: string) =>
  h.svg
    .class(className)
    .attrs({
      "aria-hidden": "true",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    })
    .children(Shapes(h, drawing));
