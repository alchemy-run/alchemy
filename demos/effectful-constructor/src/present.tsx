import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { slides } from "./slides.tsx";
import { StepContext } from "./step.tsx";
import { brand, mono, sans, VIDEO } from "./theme.ts";
import { Frame, warmHighlighter } from "./ui.tsx";

warmHighlighter();

/**
 * The talk, stepped through by hand. It shows the slides of slides.tsx, and
 * each press of an arrow key reveals the next thing a slide marks with a step.
 */

/** On the last step of a slide, whatever that turns out to be. */
const LAST = Number.POSITIVE_INFINITY;

type Place = { slide: number; step: number };

const fromHash = (): Place => {
  const [slide, step] = window.location.hash.slice(1).split(".").map(Number);
  return {
    slide: Math.min(Math.max((slide || 1) - 1, 0), slides.length - 1),
    step: Number.isFinite(step) ? step! : 0,
  };
};

const Deck: React.FC = () => {
  const [place, setPlace] = useState<Place>(fromHash);
  // How many steps the slide on screen has: its components say, as they mount.
  const [claimed, setClaimed] = useState<{ slide: number; last: number }>({ slide: -1, last: 0 });
  const [notes, setNotes] = useState(false);
  const [scale, setScale] = useState(1);

  const last = claimed.slide === place.slide ? claimed.last : 0;
  const step = Math.min(place.step, last);

  const claim = useCallback(
    (n: number) =>
      setClaimed((c) =>
        c.slide === place.slide
          ? n > c.last
            ? { ...c, last: n }
            : c
          : { slide: place.slide, last: n },
      ),
    [place.slide],
  );

  // The slide that has settled on screen. Until it has, its reveals don't animate.
  const [calm, setCalm] = useState(-1);
  useEffect(() => {
    const timer = setTimeout(() => setCalm(place.slide), 120);
    return () => clearTimeout(timer);
  }, [place.slide]);

  useEffect(() => {
    const fit = () =>
      setScale(Math.min(window.innerWidth / VIDEO.width, window.innerHeight / VIDEO.height));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  useEffect(() => {
    window.history.replaceState(null, "", `#${place.slide + 1}.${step}`);
  }, [place.slide, step]);

  // Typing an address, or following a link to one, goes there.
  useEffect(() => {
    const go = () => setPlace(fromHash());
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, []);

  useEffect(() => {
    const move = (by: 1 | -1, whole: boolean) =>
      setPlace((p) => {
        const at = Math.min(p.step, last);
        if (by === 1) {
          if (!whole && at < last) return { slide: p.slide, step: at + 1 };
          return p.slide < slides.length - 1 ? { slide: p.slide + 1, step: 0 } : p;
        }
        if (!whole && at > 0) return { slide: p.slide, step: at - 1 };
        // Going back lands on the end of the slide before, as it was left.
        return p.slide > 0 ? { slide: p.slide - 1, step: whole ? 0 : LAST } : p;
      });
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key;
      if (key === "ArrowRight" || key === " " || key === "PageDown" || key === "Enter")
        move(1, false);
      else if (key === "ArrowLeft" || key === "PageUp" || key === "Backspace") move(-1, false);
      else if (key === "ArrowDown") move(1, true);
      else if (key === "ArrowUp") move(-1, true);
      else if (key === "Home") setPlace({ slide: 0, step: 0 });
      else if (key === "End") setPlace({ slide: slides.length - 1, step: 0 });
      else if (key === "n" || key === "N") setNotes((on) => !on);
      else if (key === "f" || key === "F") {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen();
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [last]);

  const s = slides[place.slide]!;
  const context = useMemo(() => ({ step, claim }), [step, claim]);

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#000",
        cursor: "none",
      }}
    >
      <div
        style={{
          width: VIDEO.width * scale,
          height: VIDEO.height * scale,
          position: "relative",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: VIDEO.width,
            height: VIDEO.height,
            transform: `scale(${scale})`,
            transformOrigin: "top left",
            background: brand.bg,
          }}
        >
          <StepContext.Provider value={context}>
            {/* A new slide is simply there: nothing moves until the speaker steps. */}
            <div
              key={s.id}
              className={calm === place.slide ? undefined : "still"}
              style={{ position: "absolute", inset: 0 }}
            >
              <Frame act={s.act} title={s.title} n={place.slide + 1} center={s.center}>
                {s.body()}
              </Frame>
            </div>
          </StepContext.Provider>
          {/* Where you are in the slide: one dot a step. */}
          {last > 0 ? (
            <div style={{ position: "absolute", left: 96, bottom: 40, display: "flex", gap: 8 }}>
              {Array.from({ length: last + 1 }, (_, i) => (
                <div
                  key={i}
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: 5,
                    background: i <= step ? brand.fgMuted : brand.border,
                    transition: "background 200ms",
                  }}
                />
              ))}
            </div>
          ) : null}
          {notes ? (
            <div
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: 0,
                padding: "28px 96px 36px",
                background: "rgba(10, 8, 6, 0.94)",
                borderTop: `1px solid ${brand.border}`,
                color: brand.fg,
                fontFamily: sans,
                fontSize: 30,
                lineHeight: 1.4,
              }}
            >
              <div style={{ fontFamily: mono, fontSize: 18, color: brand.fgDim, marginBottom: 10 }}>
                {place.slide + 1} / {slides.length}
              </div>
              {s.notes}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};

createRoot(document.getElementById("root")!).render(<Deck />);
