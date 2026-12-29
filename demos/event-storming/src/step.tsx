import React, { createContext, useContext, useEffect } from "react";

/**
 * Stepping through a slide. The presenter (present.tsx) provides the step
 * the speaker is on; a still has no provider, so everything is shown.
 */
export const StepContext = createContext<{ step: number; claim: (last: number) => void }>({
  step: Number.POSITIVE_INFINITY,
  claim: () => {},
});

/** The step being shown. `last` is the highest step this component reveals something on. */
export const useSteps = (last = 0) => {
  const { step, claim } = useContext(StepContext);
  useEffect(() => {
    if (last > 0) claim(last);
  }, [last, claim]);
  return step;
};

export type Entrance = "rise" | "fade" | "slap" | "left" | "right";

const HIDDEN: Record<Entrance, string> = {
  rise: "translateY(18px)",
  fade: "none",
  slap: "translateY(-26px) scale(1.28) rotate(-7deg)",
  left: "translateX(-40px)",
  right: "translateX(40px)",
};

/** Styles that bring an element in once `on` is true. It keeps its place in the layout while hidden. */
export const reveal = (on: boolean, how: Entrance = "rise"): React.CSSProperties => ({
  opacity: on ? 1 : 0,
  transform: on ? "none" : HIDDEN[how],
  transition:
    how === "slap"
      ? "opacity 160ms ease-out, transform 320ms cubic-bezier(0.2, 1.5, 0.4, 1)"
      : "opacity 320ms ease-out, transform 380ms cubic-bezier(0.2, 0.8, 0.2, 1)",
});

/** Children that arrive on step `at`. */
export const Reveal: React.FC<{
  at: number;
  how?: Entrance;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}> = ({ at, how, style, children }) => {
  const step = useSteps(at);
  return <div style={{ ...style, ...reveal(step >= at, how) }}>{children}</div>;
};
