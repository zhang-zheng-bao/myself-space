import { useEffect } from "react";
import rough from "roughjs";
import "@fontsource/caveat/500.css";
import "@fontsource/caveat/700.css";
import "@fontsource/long-cang/400.css";
import "lxgw-wenkai-webfont/lxgwwenkai-regular.css";
import "lxgw-wenkai-webfont/lxgwwenkai-bold.css";
import "./sketch-theme.css";

type Shape = "rect" | "pill" | "ellipse" | "underline" | "box";
type OutlineSpec = {
  selector: string;
  shape: Shape | Shape[];
  stroke?: string;
  fill?: string;
  strokeWidth?: number;
  roughness?: number;
};

const red = "#d9534a";
const ink = "#22302c";
const marker = "#7fdcbc";
const outlines: OutlineSpec[] = [
  { selector: ".site-nav button[data-active], .mobile-nav button[data-active]", shape: "ellipse", stroke: red, strokeWidth: 1.9, roughness: 1.6 },
  { selector: ".hero-action, .hero-audio", shape: "rect" },
  { selector: ".dashboard-stats article", shape: "rect" },
  { selector: ".career-timeline article .career-icon", shape: "ellipse", fill: marker },
  { selector: ".career-timeline article .career-copy time", shape: "rect", stroke: "#c5a75e", roughness: 1.1 },
  { selector: ".featured-work, .work-card, .gallery-card", shape: "rect" },
  { selector: ".filter-rail > button, .filter-rail #module-category-options button", shape: "pill" },
  { selector: ".portfolio-pagination [aria-current='page']", shape: "ellipse", stroke: red, strokeWidth: 1.9, roughness: 1.6 },
  { selector: ".contact-card", shape: "rect" },
  { selector: ".skill-strip > span", shape: ["underline", "ellipse", "box"] },
  { selector: ".tb-tabs button, .tb-search", shape: "pill" },
  { selector: ".tb-card, .tb-capability, .tb-journey li", shape: "rect" },
  { selector: ".notes-reader, .work-modal__panel, .slide-player", shape: "rect" },
  { selector: ".shiba-assistant__greeting, .shiba-assistant__panel, .shiba-assistant__bubble", shape: "rect" },
];

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function stableSeed(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) || 1;
}

export default function SketchTheme({ activeTab }: { activeTab: string }) {
  useEffect(() => {
    const site = document.querySelector<HTMLElement>(".portfolio-site[data-theme='sketch']");
    if (!site) return;

    const targetState = new Map<HTMLElement, { selector: string; index: number; spec: OutlineSpec; signature: string }>();
    const tiltHandlers = new Map<HTMLElement, { move: (event: PointerEvent) => void; leave: () => void }>();
    const originalPositions = new Map<HTMLElement, string>();
    const siblingStyles = new Map<HTMLElement, Map<HTMLElement | SVGElement, { position: string; zIndex: string }>>();
    const canTilt = window.matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)").matches;
    let scanFrame = 0;
    let disposed = false;

    const prepareTarget = (element: HTMLElement) => {
      if (!originalPositions.has(element)) originalPositions.set(element, element.style.position);
      if (window.getComputedStyle(element).position === "static") element.style.position = "relative";
      element.classList.add("sketch-rough-target");
    };

    const layerSiblings = (element: HTMLElement) => {
      let styles = siblingStyles.get(element);
      if (!styles) {
        styles = new Map();
        siblingStyles.set(element, styles);
      }
      const siblings = Array.from(element.children).filter((child): child is HTMLElement | SVGElement =>
        (child instanceof HTMLElement || child instanceof SVGElement) && !child.matches("svg.sketch-frame"));
      const current = new Set(siblings);
      for (const [sibling, original] of styles) {
        if (current.has(sibling)) continue;
        sibling.style.position = original.position;
        sibling.style.zIndex = original.zIndex;
        styles.delete(sibling);
      }
      for (const sibling of siblings) {
        if (!styles.has(sibling)) styles.set(sibling, { position: sibling.style.position, zIndex: sibling.style.zIndex });
        if (window.getComputedStyle(sibling).position === "static") sibling.style.position = "relative";
        if (window.getComputedStyle(sibling).zIndex === "auto") sibling.style.zIndex = "1";
      }
    };

    const restoreTarget = (element: HTMLElement) => {
      const styles = siblingStyles.get(element);
      if (styles) {
        for (const [sibling, original] of styles) {
          sibling.style.position = original.position;
          sibling.style.zIndex = original.zIndex;
        }
        siblingStyles.delete(element);
      }
      const position = originalPositions.get(element);
      if (position !== undefined) {
        element.style.position = position;
        originalPositions.delete(element);
      }
      element.classList.remove("sketch-rough-target");
    };

    const removeTilt = (element: HTMLElement) => {
      const handlers = tiltHandlers.get(element);
      if (!handlers) return;
      element.removeEventListener("pointermove", handlers.move);
      element.removeEventListener("pointerleave", handlers.leave);
      element.style.removeProperty("--sketch-tilt-x");
      element.style.removeProperty("--sketch-tilt-y");
      element.style.removeProperty("--sketch-mx");
      element.style.removeProperty("--sketch-my");
      tiltHandlers.delete(element);
    };

    const addTilt = (element: HTMLElement) => {
      if (!canTilt || tiltHandlers.has(element) || !element.matches(".work-card, .gallery-card, .featured-work, .dashboard-stats article, .contact-card, .tb-card, .tb-capability, .tb-journey li")) return;
      const move = (event: PointerEvent) => {
        const rect = element.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = (event.clientX - rect.left) / rect.width - 0.5;
        const y = (event.clientY - rect.top) / rect.height - 0.5;
        element.style.setProperty("--sketch-tilt-x", `${clamp(-y * 12, -6, 6)}deg`);
        element.style.setProperty("--sketch-tilt-y", `${clamp(x * 12, -6, 6)}deg`);
        element.style.setProperty("--sketch-mx", `${event.clientX - rect.left}px`);
        element.style.setProperty("--sketch-my", `${event.clientY - rect.top}px`);
      };
      const leave = () => {
        element.style.setProperty("--sketch-tilt-x", "0deg");
        element.style.setProperty("--sketch-tilt-y", "0deg");
        element.style.removeProperty("--sketch-mx");
        element.style.removeProperty("--sketch-my");
      };
      element.addEventListener("pointermove", move);
      element.addEventListener("pointerleave", leave);
      tiltHandlers.set(element, { move, leave });
    };

    const draw = (element: HTMLElement, state: { selector: string; index: number; spec: OutlineSpec; signature: string }) => {
      const rect = element.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return;

      const width = Math.round(rect.width * 2) / 2;
      const height = Math.round(rect.height * 2) / 2;
      const shapes = Array.isArray(state.spec.shape) ? state.spec.shape : [state.spec.shape];
      const shape = shapes[state.index % shapes.length] || "rect";
      const signature = `${width}:${height}:${shape}:${state.spec.stroke || ink}:${state.spec.fill || ""}:${state.index}`;
      let frame = element.querySelector<SVGSVGElement>(":scope > svg.sketch-frame");
      if (frame && element.lastElementChild !== frame) element.appendChild(frame);
      layerSiblings(element);
      if (state.signature === signature && frame) return;
      state.signature = signature;

      if (!frame) {
        frame = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        frame.classList.add("sketch-frame");
        frame.setAttribute("aria-hidden", "true");
        element.classList.add("sketch-rough-target");
      }
      if (element.lastElementChild !== frame) element.appendChild(frame);

      const frameWidth = width + 12;
      const frameHeight = height + 12;
      frame.setAttribute("viewBox", `0 0 ${frameWidth} ${frameHeight}`);
      frame.setAttribute("preserveAspectRatio", "none");
      frame.replaceChildren();

      const generator = rough.svg(frame);
      const options = {
        seed: stableSeed(`${state.selector}:${state.index}`),
        stroke: state.spec.stroke || ink,
        strokeWidth: state.spec.strokeWidth || 1.6,
        roughness: state.spec.roughness || 1.4,
        bowing: 1.2,
      };
      let outline: SVGElement;
      if (shape === "ellipse") {
        outline = generator.ellipse(frameWidth / 2, frameHeight / 2, frameWidth - 6, frameHeight - 4, {
          ...options,
          fill: state.spec.fill,
          fillStyle: state.spec.fill ? "solid" : undefined,
          strokeWidth: state.spec.strokeWidth || 1.8,
        });
      } else if (shape === "underline") {
        outline = generator.curve([[8, frameHeight - 9], [frameWidth * 0.35, frameHeight - 6], [frameWidth * 0.7, frameHeight - 10], [frameWidth - 6, frameHeight - 7]], {
          ...options,
          stroke: state.spec.stroke || red,
          strokeWidth: state.spec.strokeWidth || 2.2,
        });
      } else if (shape === "box") {
        outline = generator.rectangle(4, 8, frameWidth - 8, frameHeight - 14, {
          ...options,
          stroke: state.spec.stroke || red,
        });
      } else if (shape === "pill") {
        const left = 4;
        const top = 4;
        const right = frameWidth - 4;
        const bottom = frameHeight - 4;
        const radius = Math.min((bottom - top) / 2, 14);
        const path = `M ${left + radius} ${top} H ${right - radius} Q ${right} ${top} ${right} ${top + radius} V ${bottom - radius} Q ${right} ${bottom} ${right - radius} ${bottom} H ${left + radius} Q ${left} ${bottom} ${left} ${bottom - radius} V ${top + radius} Q ${left} ${top} ${left + radius} ${top} Z`;
        outline = generator.path(path, options);
      } else {
        outline = generator.rectangle(6, 6, frameWidth - 12, frameHeight - 12, {
          ...options,
          roughness: options.roughness,
        });
      }
      frame.appendChild(outline);
    };

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const element = entry.target as HTMLElement;
        const state = targetState.get(element);
        if (state) draw(element, state);
        if (element === site.querySelector(".content-panel") || element.matches(".dashboard-section")) scheduleScan();
      }
    });

    const scan = () => {
      if (disposed) return;
      const found = new Map<HTMLElement, { selector: string; index: number; spec: OutlineSpec; signature: string }>();
      for (const spec of outlines) {
        document.querySelectorAll<HTMLElement>(spec.selector).forEach((element, index) => {
          if (element.closest(".sketch-frame")) return;
          const previous = targetState.get(element);
          found.set(element, {
            selector: spec.selector,
            index,
            spec,
            signature: previous?.selector === spec.selector && previous.index === index ? previous.signature : "",
          });
        });
      }

      for (const [element] of targetState) {
        if (found.has(element)) continue;
        resizeObserver.unobserve(element);
        removeTilt(element);
        element.querySelector(":scope > svg.sketch-frame")?.remove();
        restoreTarget(element);
      }
      targetState.clear();
      for (const [element, state] of found) {
        targetState.set(element, state);
        prepareTarget(element);
        addTilt(element);
        resizeObserver.observe(element);
        draw(element, state);
      }
      updateSheets();
    };

    const scheduleScan = () => {
      if (scanFrame) cancelAnimationFrame(scanFrame);
      scanFrame = requestAnimationFrame(() => {
        scanFrame = 0;
        scan();
      });
    };

    const contentPanel = site.querySelector<HTMLElement>(".content-panel");
    if (contentPanel) resizeObserver.observe(contentPanel);
    const isMobileScroll = () => window.matchMedia("(max-width: 820px)").matches || !contentPanel;

    const resetSheets = () => {
      site.querySelectorAll<HTMLElement>(".dashboard-section").forEach((sheet) => {
        sheet.removeAttribute("data-sketch-sheet");
        for (const property of ["--sketch-sticky-top", "--sketch-sheet-index", "--sketch-sheet-progress", "--sketch-sheet-scale", "--sketch-sheet-brightness"]) {
          sheet.style.removeProperty(property);
        }
      });
      site.querySelector<HTMLElement>(".intro-dashboard")?.style.removeProperty("margin-bottom");
    };

    const updateSheets = () => {
      site.dataset.sketchTab = activeTab;
      const sheets = Array.from(site.querySelectorAll<HTMLElement>(".intro-dashboard .dashboard-section"));
      if (activeTab !== "intro" || sheets.length === 0) {
        resetSheets();
        return;
      }

      const mobile = isMobileScroll();
      const viewport = mobile ? window.innerHeight : contentPanel?.clientHeight || window.innerHeight;
      const panelTop = mobile ? 0 : contentPanel?.getBoundingClientRect().top || 0;
      const base = mobile ? 68 : Math.max(8, 92 - panelTop);
      sheets.forEach((sheet, index) => {
        resizeObserver.observe(sheet);
        const top = Math.min(base + index * 8, viewport - sheet.offsetHeight - 18);
        sheet.style.setProperty("--sketch-sticky-top", `${top}px`);
        sheet.style.setProperty("--sketch-sheet-index", String(index));
        sheet.dataset.sketchSheet = String(index);
      });
      const last = sheets[sheets.length - 1];
      const lastTop = Number.parseFloat(last.style.getPropertyValue("--sketch-sticky-top")) || 0;
      site.querySelector<HTMLElement>(".intro-dashboard")!.style.marginBottom = `${Math.max(0, viewport - last.offsetHeight - lastTop - 40)}px`;

      const scrollportTop = mobile ? 0 : contentPanel?.getBoundingClientRect().top || 0;
      sheets.forEach((sheet, index) => {
        const next = sheets[index + 1];
        let progress = 0;
        if (next) {
          const nextTop = next.getBoundingClientRect().top - scrollportTop;
          const stickyTop = Number.parseFloat(sheet.style.getPropertyValue("--sketch-sticky-top")) || 0;
          progress = clamp((viewport - nextTop) / Math.max(1, viewport - stickyTop), 0, 1);
        }
        sheet.style.setProperty("--sketch-sheet-progress", progress.toFixed(3));
        sheet.style.setProperty("--sketch-sheet-scale", (1 - progress * 0.06).toFixed(3));
        sheet.style.setProperty("--sketch-sheet-brightness", (1 - progress * 0.2).toFixed(3));
      });
    };

    const onScroll = () => {
      if (activeTab !== "intro") return;
      updateSheets();
    };
    const onResize = () => scheduleScan();

    const mutationObserver = new MutationObserver((records) => {
      const changed = records.some((record) => {
        if (record.target instanceof Element && record.target.closest("svg.sketch-frame")) return false;
        return [...record.addedNodes, ...record.removedNodes].some((node) => {
          if (!(node instanceof Element)) return false;
          return !node.matches("svg.sketch-frame") && !node.closest("svg.sketch-frame");
        });
      });
      if (changed) scheduleScan();
    });
    mutationObserver.observe(document.body, { childList: true, subtree: true });
    const stateObserver = new MutationObserver(scheduleScan);
    stateObserver.observe(site, { attributes: true, subtree: true, attributeFilter: ["data-active", "aria-current", "aria-pressed"] });

    contentPanel?.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const inner = site.querySelector<HTMLElement>(".content-panel__inner");
      inner?.classList.add("sketch-content-entering");
      const timer = window.setTimeout(() => inner?.classList.remove("sketch-content-entering"), 360);
      scheduleScan();
      return () => {
        disposed = true;
        window.clearTimeout(timer);
        if (scanFrame) cancelAnimationFrame(scanFrame);
        mutationObserver.disconnect();
        stateObserver.disconnect();
        resizeObserver.disconnect();
        contentPanel?.removeEventListener("scroll", onScroll);
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("resize", onResize);
        inner?.classList.remove("sketch-content-entering");
        for (const element of targetState.keys()) {
          removeTilt(element);
          element.querySelector(":scope > svg.sketch-frame")?.remove();
          restoreTarget(element);
        }
        resetSheets();
        delete site.dataset.sketchTab;
      };
    }

    scheduleScan();
    return () => {
      disposed = true;
      if (scanFrame) cancelAnimationFrame(scanFrame);
      mutationObserver.disconnect();
      stateObserver.disconnect();
      resizeObserver.disconnect();
      contentPanel?.removeEventListener("scroll", onScroll);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      site.querySelector(".content-panel__inner")?.classList.remove("sketch-content-entering");
      for (const element of targetState.keys()) {
        removeTilt(element);
        element.querySelector(":scope > svg.sketch-frame")?.remove();
        restoreTarget(element);
      }
      resetSheets();
      delete site.dataset.sketchTab;
    };
  }, [activeTab]);

  return null;
}
