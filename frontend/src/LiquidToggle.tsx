import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { animate, motion, useMotionValue, useReducedMotion, useSpring, useTransform, useVelocity } from 'framer-motion';

/* Adapted from Bencho’s Liquid toggle: https://bencho.dev/licence

   MIT License

   Copyright (c) 2026 Lorenzo Cabra

   Permission is hereby granted, free of charge, to any person obtaining a copy
   of this software and associated documentation files (the "Software"), to deal
   in the Software without restriction, including without limitation the rights
   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
   copies of the Software, and to permit persons to whom the Software is
   furnished to do so, subject to the following conditions:

   The above copyright notice and this permission notice shall be included in all
   copies or substantial portions of the Software.

   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   SOFTWARE. */

/* ── what the original block expected the page to provide ──

#liq-goo — an SVG filter the stylesheet points at. Mount it once,
   anywhere in the page, inside an <svg width="0" height="0"
   style={{ position: "absolute" }}><defs>…</defs></svg>:

   <filter id="liq-goo" x="-50%" y="-50%" width="200%" height="200%"
           colorInterpolationFilters="sRGB">
     <feGaussianBlur in="SourceGraphic" stdDeviation={7} result="smear" />
     <feColorMatrix
       in="smear"
       type="matrix"
       values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -10"
     />
   </filter>

   Kept for context. The single-droplet toggle below uses no filter. */

/* ══ Liquid ═══════════════════════════════════════════════
   Three metaball studies: a toggle, a reorderable list, and
   a create menu.

   RECONSTRUCTED. The original file was destroyed; this is
   rebuilt against the surviving stylesheet, which specifies
   the geometry, the layering and the timing exactly. The
   behaviour matches what index.css and the catalog demos
   require. The original's internal reasoning is not
   recoverable and is not reproduced here.

   ── the shared constraint ───────────────────────────────
   Everything on a filtered layer must be OPAQUE. The goo
   filter thresholds alpha, so a translucent fill under it
   disappears. That is why each of these has two layers: an
   opaque blob layer that carries the filter, and an unfiltered
   layer above it carrying the text — antialiased type would
   be eaten by the same threshold. */

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/* ══ 1 · Toggle (original two-blob design) ══════════════════
   Two blobs, not one. The thumb crosses at once and a smaller
   drop follows it late, so for most of the crossing the pair
   is stretched into a single waisted capsule. They must stay
   OVERLAPPED — a goo bridge across a real gap comes out thin
   and reads as two blobs and a thread. */

const TRACK = 42;
/* ── the droplet, and the air round it ─────────────────────
   Bencho used 36 in a 46 track, so five pixels showed all the
   way round. It was 40 with three, which is a thumb pressed
   into its slot; five is a droplet sitting in one.

   PAD is the same at the ends and above and below: the inset
   is the same gap seen twice. The settings rail keeps its own
   42 × 24 size, so its 18px thumb leaves three pixels.

   The size is handed to the stylesheet as `--liq-thumb`
   rather than written there as well. The travel maths needs
   it and so does the circle. */
const THUMB = 18;
const PAD = (24 - THUMB) / 2;

/* the two ends of the thumb's travel, and the line between */
const SHUT_X = PAD;
const OPEN_X = TRACK - THUMB - PAD;
const MID_X = (SHUT_X + OPEN_X) / 2;

/* 23 is half of the 46px track — the pill it already is. The
   thumb stays round whatever this says: it is a droplet, and
   the whole component is about liquid. */

type Grip = { id: number; start: number; thumbX: number; moved: boolean };

export function LiquidToggle({
  input,
  /* how much the droplet lengthens into its own travel,
     0..100 — the dragging ball's knob, and the same idea */
  stretch = 36,
  /* how fast it crosses, 0..100 */
  speed = 50,
}: {
  input: HTMLInputElement;
  stretch?: number;
  speed?: number;
}) {
  /* The labelled checkbox still owns the setting, the keyboard,
     and the normal whole-row click. Only a drag previews a value. */
  const [on, setOn] = useState(input.checked);
  useLayoutEffect(() => {
    const sync = () => setOn(input.checked);
    sync();
    input.addEventListener('change', sync);
    return () => input.removeEventListener('change', sync);
  }, [input]);
  /* held, so the settling spring knows to keep out of the way
     while a finger owns the thumb */
  const [held, setHeld] = useState(false);
  const [preview, setPreview] = useState<boolean | null>(null);
  /* the pointer is over the switch. State and not `:hover`,
     because what it drives is a spring in the same transform
     the position lives in — see the note on `swell`. */
  const [hot, setHot] = useState(false);
  const still = useReducedMotion();
  const grip = useRef<Grip | null>(null);
  const ignoreClick = useRef(false);

  /* ── NO GOO. There is nothing left for it to merge. ──────
     The filter existed to fuse the thumb with the straggler
     running behind it: blur everything, then threshold the
     alpha, and two overlapping circles come out as one waisted
     capsule. With the straggler gone it had one circle to
     work on, and a blur-then-threshold pass over a single
     round shape cannot improve it — it can only soften the
     edge, which is exactly what it was doing. That is the
     answer to "why does the dot look low definition": it was
     being rasterised, blurred nine pixels and re-cut at a
     contrast of 19, every frame, for no gain.

     A plain DOM circle with a border-radius is drawn by the
     browser at device resolution and stays crisp at any zoom
     the wall or the canvas asks for. The stretch is a CSS
     transform now rather than a deformation the filter had to
     carry, so nothing here needs the pass. */

  /* ── ONE POSITION, WRITTEN TWO WAYS ──────────────────────
     The thumb's x is a motion value rather than a prop, which
     is what lets a finger and a spring both drive it without
     one of them having to know about the other: a drag writes
     it directly, a release animates it, and nothing re-renders
     either way.

     The straggler was a SPRING FOLLOWING that value. It used to
     be the same target with a delay on it, which is a good
     description of a click and a poor one of a drag — a delay
     means the drop sets off late and arrives at a place the
     thumb left; a spring means it is always chasing wherever
     the thumb is now, and it stretches by exactly as much as
     you are moving. Drag slowly and the pair stays one shape;
     flick and the goo necks out behind it. */
  const x = useMotionValue(on ? OPEN_X : SHUT_X);

  /* ── ONE BODY. STRETCH, NOT A TRAIL. ─────────────────────
     There was a second, smaller blob running behind this one
     on a lagging spring, and the goo between them necked into
     a thread. The dragging ball lost its trail for the same
     reason: at speed the two circles read as separate bodies.

     The ONE body lengthens along its direction of travel and
     thins across it, so the elasticity is in the shape of the
     thing moving rather than in something left behind.

     Area is kept: scaleY is 1/scaleX, so the thumb is the same
     amount of droplet whatever it is doing. */
  const vel = useVelocity(x);
  const eased = useSpring(vel, { stiffness: 380, damping: 34, mass: 0.6 });
  /* ── the divisor is the whole tuning ─────────────────────
     The thumb's peak speed on a 44px crossing is about 150px
     a second, so dividing by 1400 asked it to reach 1400 to
     mean anything: measured, the stretch peaked at 1.039 —
     arithmetically present and invisible. 600 puts the peak at
     about 1.09 at the default, which is the ball's own kind of
     give, and the cap at 0.4 leaves the top of the knob
     somewhere to go. Normalize the speed to the original 46px
     travel so the shorter settings rail keeps the same give. */
  const lengthen = (v: number) =>
    1 + Math.min(0.4, Math.abs(v) * (46 / (OPEN_X - SHUT_X)) / 600) * (clamp(stretch, 0, 100) / 100);

  /* ── the hover swell goes in the SAME transform ──────────
     It was the CSS `scale` property, on the reasoning that
     `scale` is its own property and would compose with
     whatever the transform was doing. It composes, but not
     independently: the individual transform properties apply
     BEFORE `transform`, so `scale: 1.035` scaled the
     coordinate system that `translateX(51px)` then moved
     through — 51 became 52.8, and the droplet drifted toward
     the end of the track it was already sitting at.

     It only showed on the ON state, and the arithmetic says
     why: the error is the translate times 3.5%, and the
     translate is 5 when the switch is off and 51 when it is
     on. Measured at 51 — the right margin should have gone
     5 to 4.37 and went to 2.58 instead.

     Multiplied into scaleX and scaleY here, it is a swell
     about the droplet's own centre and the position is
     untouched. The stretch stays area-preserving inside it. */
  const swell = useSpring(hot && !still ? 1.035 : 1, {
    stiffness: 380,
    damping: 34,
    mass: 0.6,
  });
  const wide = useTransform([eased, swell], ([v, s]: number[]) => lengthen(v) * s);
  const tall = useTransform([eased, swell], ([v, s]: number[]) => s / lengthen(v));

  /* ── how the thumb lands when it is let go ───────────────
     Bounce is the damping and Speed is the stiffness, so both
     knobs are properties of one spring rather than of a curve.

     SOFTER THAN IT WAS. At 220/20 the default zeta was 0.71
     and the crossing was quick with a visible snap at the end
     — a switch throwing itself to the other side. 170/21.5 is
     zeta 0.87: it still arrives with a hint of give, and the
     hint is the whole of it. The dragging ball is the
     reference: what makes that one feel gentle is the absence
     of a hard stop, not a slow spring.

     Damping is a constant now. It was the Bounce knob, and a
     switch is not a thing anybody wants a bounce dial on: the
     whole range from dead to lively is the difference between
     a control that works and one that is showing off, and 21.5
     is the answer. Speed still moves, because how fast a
     switch crosses is a real question. */
  const settle = useMemo(
    () => ({
      type: 'spring' as const,
      stiffness: 170 - (50 - clamp(speed, 0, 100)) * 1.1,
      damping: 21.5,
      mass: 0.9,
    }),
    [speed],
  );

  /* Rest is wherever `on` says, and it is only ever applied
     when nothing is holding the thumb. The cleanup stopping
     the animation is what makes grabbing it mid-flight work:
     `held` turning true tears down the settle and leaves the
     value exactly where the spring had got to. */
  useLayoutEffect(() => {
    if (held) return;
    const target = on ? OPEN_X : SHUT_X;
    if (still) {
      x.jump(target);
      return;
    }
    if (x.get() === target) return;
    const run = animate(x, target, settle);
    return () => run.stop();
  }, [on, held, still, x, settle]);

  /* Divide pointer movement into the rail's own units if its
     ancestors scale it. Remember where the thumb was on press. */
  const down = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (!e.isPrimary || e.button !== 0 || grip.current) return;
    ignoreClick.current = false;
    grip.current = { id: e.pointerId, start: e.clientX, thumbX: x.get(), moved: false };
  };

  const move = (e: React.PointerEvent<HTMLSpanElement>) => {
    const g = grip.current;
    if (!g || g.id !== e.pointerId) return;
    const delta = e.clientX - g.start;
    const scale = e.currentTarget.getBoundingClientRect().width / TRACK || 1;
    if (!g.moved) {
      if (Math.abs(delta) < 3) return;
      /* Centering the thumb under an off-thumb press used to
         teleport it 46px between frames: x.set() is a hard
         write. Keep the press offset, but count all movement
         from the press so a single fast move can cross the rail. */
      g.moved = true;
      setHeld(true);
      /* A synthetic or expired pointer may not be capturable. */
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not live */ }
    }
    const next = clamp(g.thumbX + delta / scale, SHUT_X, OPEN_X);
    if (!still) x.set(next);
    /* Flip the track at the middle so it answers under the
       finger, but save the final setting only on release. */
    setPreview(next > MID_X);
  };

  const finish = (e: React.PointerEvent<HTMLSpanElement>, commit: boolean) => {
    const g = grip.current;
    if (!g || g.id !== e.pointerId) return;
    grip.current = null;
    setHeld(false);
    setPreview(null);
    if (!g.moved) return;
    ignoreClick.current = true;
    if (commit) {
      const scale = e.currentTarget.getBoundingClientRect().width / TRACK || 1;
      const next = g.thumbX + (e.clientX - g.start) / scale > MID_X;
      if (input.checked !== next) input.click();
    }
    /* Pointer up/cancel releases capture automatically. If capture
       was lost, the same cleanup keeps the thumb from staying held. */
  };

  return (
    <span
      className="liq-sw"
      style={{ '--liq-thumb': `${THUMB}px` } as React.CSSProperties}
      data-on={preview ?? on}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={(e) => finish(e, true)}
      onPointerCancel={(e) => finish(e, false)}
      onLostPointerCapture={(e) => finish(e, false)}
      onPointerEnter={(e) => setHot(e.pointerType === 'mouse')}
      onPointerLeave={(e) => {
        setHot(false);
        // Before capture, leaving the track ends a pending drag.
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) finish(e, false);
      }}
      onClick={(e) => {
        /* An ordinary press is still a native label click. A
           completed drag must not toggle the checkbox twice. */
        if (ignoreClick.current) e.preventDefault();
        ignoreClick.current = false;
      }}
    >
      <span className="liq-sw-blobs">
        <motion.span
          className="liq-thumb"
          style={still ? { x: (preview ?? on) ? OPEN_X : SHUT_X } : { x, scaleX: wide, scaleY: tall }}
        />
      </span>
    </span>
  );
}

export function mountLiquidToggles(page: HTMLElement) {
  const roots = Array.from(page.querySelectorAll<HTMLElement>('.liq-well'), (host) => {
    const input = host.previousElementSibling as HTMLInputElement;
    const root = createRoot(host);
    root.render(<LiquidToggle input={input} />);
    return root;
  });
  return () => roots.forEach((root) => root.unmount());
}
