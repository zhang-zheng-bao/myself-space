import { useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import type { DeskScene } from "./deskScene";

function phase(time: number, start: number, end: number) {
  const t = Math.max(0, Math.min(1, (time - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

export default function ShelfBookReader({ scene, index, title, onClosed, children }: {
  scene: DeskScene | null;
  index: number;
  title: string;
  onClosed(): void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const volume = useRef<HTMLDivElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const cover = useRef<HTMLDivElement>(null);
  const requestClose = useRef(() => {});
  const closed = useRef(onClosed);
  useLayoutEffect(() => { closed.current = onClosed; }, [onClosed]);

  useLayoutEffect(() => {
    const modal = dialog.current!;
    const layout = frame.current!;
    const book = volume.current!;
    const paper = pages.current!;
    const board = cover.current!;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    modal.showModal();
    let time = 0;
    let direction = 1;
    let last = performance.now();
    let raf = 0;

    function paint() {
      const travel = phase(time, .37, .68);
      const unfold = phase(time, .63, 1);
      const inReader = time >= .37;
      scene?.poseBook(index, phase(time, 0, .29), phase(time, .19, .37), !inReader);
      book.style.visibility = inReader ? "visible" : "hidden";
      modal.style.setProperty("--shade", String(.54 * phase(time, .18, .72)));
      if (!inReader) return;
      const rect = layout.getBoundingClientRect();
      const width = board.offsetWidth;
      const offset = rect.width - width;
      const source = travel < 1 ? scene?.bookRect(index) : null;
      const scaleX = source ? 1 + (source.width / width - 1) * (1 - travel) : 1;
      const scaleY = source ? 1 + (source.height / rect.height - 1) * (1 - travel) : 1;
      // Keep the closed volume centered before the left page swings out.
      const shift = -offset / 2 * (1 - unfold);
      const x = source ? (source.left - rect.left) * (1 - travel) + (offset + shift) * travel - offset * scaleX : shift;
      const y = source ? (source.top - rect.top) * (1 - travel) : 0;
      book.style.transform = `translate3d(${x}px,${y}px,0) scale(${scaleX},${scaleY})`;
      board.style.transform = `perspective(1600px) rotateY(${-180 * unfold}deg)`;
      board.dataset.face = unfold < .5 ? "front" : "back";
      board.style.setProperty("--lining-opacity", String(1 - phase(time, .88, 1)));
      const hidden = offset * (1 + Math.min(0, Math.cos(Math.PI * unfold)));
      paper.style.clipPath = time === 1 ? "none" : `inset(0 0 0 ${hidden}px)`;
      paper.inert = time !== 1;
      layout.dataset.open = String(time === 1);
    }
    function tick(now: number) {
      raf = 0;
      time = reduced.matches ? (direction > 0 ? 1 : 0) : Math.min(1, Math.max(0, time + direction * (now - last) / 1350));
      last = now;
      paint();
      if (direction < 0 && time === 0) closed.current();
      else if (time < 1) raf = requestAnimationFrame(tick);
    }
    requestClose.current = () => {
      if (direction < 0) return;
      direction = -1;
      last = performance.now();
      if (!raf) raf = requestAnimationFrame(tick);
    };
    paint();
    raf = requestAnimationFrame(tick);
    window.addEventListener("resize", paint);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", paint);
      scene?.poseBook(index, 0, 0, true);
      modal.close();
    };
  }, [scene, index]);

  return <dialog ref={dialog} className="shelf-reader" aria-label={title}
    onCancel={event => { event.preventDefault(); requestClose.current(); }}
    onClick={event => { if (event.target === event.currentTarget) requestClose.current(); }}>
    <div className="shelf-reader__frame" ref={frame}>
      <div className="shelf-reader__volume" ref={volume}>
        <div className="shelf-reader__pages" ref={pages}>{children}</div>
        <div className="shelf-reader__cover" ref={cover} aria-hidden="true"><span>{title}</span></div>
      </div>
      <button type="button" className="shelf-reader__close" aria-label="合书放回书架" onClick={() => requestClose.current()}><X size={20}/></button>
    </div>
  </dialog>;
}
