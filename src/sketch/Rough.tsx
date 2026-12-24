import { useLayoutEffect, useRef, type ReactNode } from "react";
import rough from "roughjs";

export type RoughShape = "rect" | "pill" | "circle" | "ellipse" | "underline" | "box";

type Props = {
  key?: string | number;
  children: ReactNode;
  shape: RoughShape;
  seed: number;
  fill?: string;
  dash?: boolean;
  className?: string;
  stroke?: string;
};

const ink = "#22302c";
const red = "#d9534a";

export default function Rough({ children, shape, seed, fill, dash = false, className = "", stroke }: Props) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const frameRef = useRef<SVGSVGElement>(null);
  const drawnSize = useRef("");

  useLayoutEffect(() => {
    const root = rootRef.current;
    const frame = frameRef.current;
    if (!root || !frame) return;
    let active = true;
    let redrawFrame = 0;

    const draw = () => {
      const width = root.getBoundingClientRect().width;
      const height = root.getBoundingClientRect().height;
      if (width < 4 || height < 4) return;
      const size = `${Math.round(width * 2) / 2}:${Math.round(height * 2) / 2}`;
      if (drawnSize.current === size) return;
      drawnSize.current = size;

      const frameWidth = width + 12;
      const frameHeight = height + 12;
      frame.setAttribute("viewBox", `0 0 ${frameWidth} ${frameHeight}`);
      frame.setAttribute("preserveAspectRatio", "none");
      frame.replaceChildren();

      const generator = rough.svg(frame);
      const options = {
        seed,
        stroke: stroke || ink,
        strokeWidth: 1.6,
        roughness: 1.4,
        bowing: 1.2,
        ...(dash ? { stroke: "#77736a", strokeLineDash: [7, 6] } : {}),
        fill,
        fillStyle: fill ? "solid" as const : undefined,
      };
      let outline: SVGElement;
      if (shape === "pill") {
        const left = 6;
        const top = 6;
        const right = frameWidth - 6;
        const bottom = frameHeight - 6;
        const radius = Math.min((bottom - top) / 2, 18);
        const path = [
          `M ${left + radius} ${top}`,
          `L ${right - radius} ${top}`,
          `Q ${right} ${top} ${right} ${top + radius}`,
          `L ${right} ${bottom - radius}`,
          `Q ${right} ${bottom} ${right - radius} ${bottom}`,
          `L ${left + radius} ${bottom}`,
          `Q ${left} ${bottom} ${left} ${bottom - radius}`,
          `L ${left} ${top + radius}`,
          `Q ${left} ${top} ${left + radius} ${top}`,
          "Z",
        ].join(" ");
        outline = generator.path(path, { ...options, roughness: 1.1 });
      } else if (shape === "ellipse" || shape === "circle") {
        const diameter = Math.min(frameWidth, frameHeight) - 4;
        outline = generator.ellipse(
          frameWidth / 2,
          frameHeight / 2,
          shape === "circle" ? diameter : frameWidth - 6,
          shape === "circle" ? diameter : frameHeight - 4,
          { ...options, strokeWidth: 1.8 },
        );
      } else if (shape === "underline") {
        outline = generator.curve(
          [[8, frameHeight - 9], [frameWidth * 0.35, frameHeight - 6], [frameWidth * 0.7, frameHeight - 10], [frameWidth - 6, frameHeight - 7]],
          { ...options, stroke: stroke || red, strokeWidth: 2.2 },
        );
      } else if (shape === "box") {
        outline = generator.rectangle(4, 8, frameWidth - 8, frameHeight - 14, { ...options, stroke: stroke || red });
      } else {
        outline = generator.rectangle(6, 6, frameWidth - 12, frameHeight - 12, {
          ...options,
          roughness: 1.4,
        });
      }
      frame.appendChild(outline);
    };

    const scheduleDraw = () => {
      cancelAnimationFrame(redrawFrame);
      redrawFrame = requestAnimationFrame(() => {
        if (!active) return;
        drawnSize.current = "";
        draw();
      });
    };
    const page = root.closest(".sketch-content");
    const onPageMotionEnd = (event: Event) => {
      if (event.target === page) scheduleDraw();
    };
    const observer = new ResizeObserver(draw);
    observer.observe(root);
    page?.addEventListener("transitionend", onPageMotionEnd);
    page?.addEventListener("animationend", onPageMotionEnd);
    void document.fonts?.ready.then(scheduleDraw);
    draw();
    return () => {
      active = false;
      cancelAnimationFrame(redrawFrame);
      observer.disconnect();
      page?.removeEventListener("transitionend", onPageMotionEnd);
      page?.removeEventListener("animationend", onPageMotionEnd);
    };
  }, [dash, fill, seed, shape, stroke]);

  return (
    <span ref={rootRef} className={`sketch-rough ${className}`}>
      <span className="sketch-rough__content">{children}</span>
      <svg ref={frameRef} className="sketch-rough__frame" aria-hidden="true" />
    </span>
  );
}
