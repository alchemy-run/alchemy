import React from "react";
import { Still } from "remotion";
import { slides } from "./slides.tsx";
import { VIDEO } from "./theme.ts";
import { Frame } from "./ui.tsx";

export const slideId = (i: number, id: string) => `s${String(i + 1).padStart(2, "0")}-${id}`;

export const Root: React.FC = () => (
  <>
    {slides.map((s, i) => (
      <Still
        key={s.id}
        id={slideId(i, s.id)}
        width={VIDEO.width}
        height={VIDEO.height}
        defaultProps={{ heading: s.heading, notes: s.notes, build: s.build ?? "" }}
        component={() => (
          <Frame act={s.act} title={s.title} n={i + 1} center={s.center} depth={s.depth}>
            {s.body()}
          </Frame>
        )}
      />
    ))}
  </>
);
