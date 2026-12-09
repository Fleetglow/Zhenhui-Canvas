import React, { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

/* Adapted from Bencho's Image compare (MIT): https://bencho.dev/licence
   ══ Image compare ════════════════════════════════════════
   One picture, two states of it, and a line to drag across.
   Left of the line is the raw shot, right of it the edit. Drag
   slowly and it stays where you leave it; flick it and it
   glides to the edge you threw it at.

   ── TWO PICTURES, ONE FRAME ─────────────────────────────
   The two sides share a frame, so the same scene at the same
   size lines up and the line reads as seeing through the picture.

   ── THE LINE IS JELLY ───────────────────────────────────
   The knob is exactly where the finger is; the two ends of the
   line are not. They follow it on a spring, so a hard swing
   leaves them behind and the line bows into a curve. The before
   layer is cut along the SAME curve in the block's own pixels.

   ── KEEP THE LAYERS IN REGISTER ─────────────────────────
   No drift: separate images have to stay exactly in register, or
   the comparison stops lining up with the picture. */

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function ImageCompare({
  before, after, active = true, resetKey = 0,
  labels = true, corner = 20, w = 270, h = 360, tags = ['参考图', '结果图'],
}: {
  before: ReactNode;
  after: ReactNode;
  active?: boolean;
  resetKey?: number;
  labels?: boolean;
  corner?: number;
  w?: number | string;
  h?: number | string;
  tags?: [string, string];
}) {
  const box = useRef<HTMLDivElement>(null);
  const grip = useRef<HTMLDivElement>(null);
  const motion = useRef({ p: 0.5, end: 0.5, v: 0, target: null as number | null, decay: 0.0004, raf: 0 });
  const drag = useRef<{ id: number; offset: number; last: number; t: number; v: number; tapX: number | null } | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [frame, setFrame] = useState({ p: 0.5, end: 0.5 });
  const [held, setHeld] = useState(false);
  const { p, end } = frame;

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const stop = () => {
    const m = motion.current;
    cancelAnimationFrame(m.raf);
    m.raf = 0;
    m.target = null;
    m.end = m.p;
    m.v = 0;
  };

  useLayoutEffect(() => {
    motion.current.p = 0.5;
    stop();
    setFrame({ p: 0.5, end: 0.5 });
  }, [resetKey]);

  useLayoutEffect(() => {
    if (active) return;
    stop();
    const id = drag.current?.id;
    drag.current = null;
    if (id !== undefined && grip.current?.hasPointerCapture(id)) grip.current.releasePointerCapture(id);
    setHeld(false);
    const { p } = motion.current;
    setFrame({ p, end: p });
  }, [active]);

  useLayoutEffect(() => () => cancelAnimationFrame(motion.current.raf), []);

  /* One loop for both motions: the glide toward a target, and
     the ends catching up with the middle. It stops once still. */
  const loop = () => {
    const m = motion.current;
    if (m.raf) return;
    let prev = performance.now();
    const step = (t: number) => {
      const dt = clamp((t - prev) / 1000, 0, 0.033);
      prev = t;
      if (m.target !== null) {
        m.p += (m.target - m.p) * (1 - Math.pow(m.decay, dt));
        if (Math.abs(m.target - m.p) < 0.0005) {
          m.p = m.target;
          m.target = null;
        }
      }
      /* The jelly: a spring from the ends to the middle, damped
         firmly enough that it flexes and settles without a wobble. */
      m.v += ((m.p - m.end) * 620 - m.v * 44) * dt;
      m.end += m.v * dt;
      const still = m.target === null && Math.abs(m.p - m.end) < 0.0006 && Math.abs(m.v) < 0.002;
      if (still) {
        m.end = m.p;
        m.v = 0;
      }
      setFrame({ p: m.p, end: m.end });
      m.raf = still ? 0 : requestAnimationFrame(step);
    };
    m.raf = requestAnimationFrame(step);
  };

  /* Under the finger: draw the knob immediately. Only the ends
     are left to the loop. */
  const place = (value: number) => {
    const m = motion.current;
    m.target = null;
    m.p = value;
    if (reduceMotion()) stop();
    else loop();
    setFrame({ p: m.p, end: m.end });
  };

  const glide = (value: number, decay = 0.0004) => {
    if (reduceMotion()) return place(value);
    motion.current.decay = decay;
    motion.current.target = value;
    loop();
  };

  const at = (clientX: number) => {
    const rect = box.current!.getBoundingClientRect();
    return rect.width ? (clientX - rect.left) / rect.width : motion.current.p;
  };
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current) return;
    const m = motion.current;
    m.target = null;
    const tapX = (event.target as Element).closest('.cmp-knob') ? null : event.clientX;
    drag.current = { id: event.pointerId, offset: at(event.clientX) - m.p, last: m.p, t: performance.now(), v: 0, tapX };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* a scripted pointer */ }
    event.stopPropagation();
    setHeld(true);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d?.id !== event.pointerId) return;
    if (d.tapX !== null && Math.abs(event.clientX - d.tapX) > 4) d.tapX = null;
    const value = clamp(at(event.clientX) - d.offset);
    const now = performance.now();
    d.v = (value - d.last) / Math.max(1, now - d.t);
    d.t = now;
    d.last = value;
    place(value);
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d?.id !== event.pointerId) return;
    drag.current = null;
    setHeld(false);
    if (event.type === 'pointerup' && d.tapX !== null && Math.abs(event.clientX - d.tapX) <= 4) {
      place(clamp(at(event.clientX)));
      return;
    }
    /* A flick carries it to the edge it was thrown at, unless the
       pointer had already come to a stop before being released. */
    if (event.type === 'pointerup' && performance.now() - d.t < 80 && Math.abs(d.v) > 0.0025 && !reduceMotion()) {
      glide(d.v > 0 ? 1 : 0, 0.02);
    }
  };
  const keyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    const value = motion.current.target ?? motion.current.p;
    switch (event.key) {
      case 'ArrowLeft': case 'ArrowDown': glide(clamp(value - 0.1)); break;
      case 'ArrowRight': case 'ArrowUp': glide(clamp(value + 0.1)); break;
      case 'Home': glide(0); break;
      case 'End': glide(1); break;
      default: return;
    }
    event.preventDefault();
  };

  /* The ends are at x - bend, and the control point is at x + bend
     so the curve passes exactly through the knob. Keep the ends
     within the picture even when the knob reaches an edge. */
  const x = p * size.w;
  // Scale the bend with the preview so it stays visible on a wide stage.
  const maxBend = clamp(size.w * 0.05, 18, 44);
  const bend = clamp((p - end) * size.w * 0.9, -maxBend, maxBend);
  const top = clamp(x - bend, 0, size.w);
  const edge = `${top} 0 Q ${2 * x - top} ${size.h / 2} ${top} ${size.h}`;
  const curve = `M ${edge}`;
  const cut = `path("M 0 0 L ${edge} L 0 ${size.h} Z")`;

  return (
    <div ref={box} className="cmp" style={{ width: w, height: h, borderRadius: clamp(corner, 0, 28) }}>
      {/* The edit underneath; the raw shot above is cut off at the line. */}
      <div className="cmp-layer">{after}</div>
      <div className="cmp-before" hidden={!active} style={{ clipPath: size.w ? cut : `inset(0 ${100 - p * 100}% 0 0)` }}>
        <div className="cmp-layer">{before}</div>
      </div>
      {active && labels && (
        <>
          {/* Each label goes the moment the line reaches it and comes back once it passes. */}
          <span className="cmp-tag" data-off={p < 0.3 || undefined}>{tags[0]}</span>
          <span className="cmp-tag cmp-right" data-off={p > 0.7 || undefined}>{tags[1]}</span>
        </>
      )}
      {active && <svg className="cmp-line" width={size.w} height={size.h} aria-hidden="true"><path d={curve} /></svg>}
      <div ref={grip} className="cmp-grip" style={{ left: `${p * 100}%` }} hidden={!active} data-held={held || undefined}
        role="slider" tabIndex={0} aria-label="图片对比分割线" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p * 100)}
        onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} onKeyDown={keyboard}>
        <span className="cmp-knob">
          <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
            <path d="M5 1 1 5l4 4M11 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </div>
    </div>
  );
}

// The preview owns the image sources and transforms; React owns the wipe and its motion.
export function mountLightboxCompare(host: HTMLElement) {
  const root = createRoot(host);
  const before = <img className="il-original" alt="" />;
  const after = <img className="il-result" alt="" />;
  const render = (active: boolean, resetKey: number) => root.render(
    <ImageCompare before={before} after={after} active={active} resetKey={resetKey} labels={false} corner={0} w="100%" h="100%" />,
  );
  flushSync(() => render(false, 0));
  return { render, unmount: () => root.unmount() };
}
