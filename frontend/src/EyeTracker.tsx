import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { playClickSound } from './click-sfx.js';

/* Adapted from Bencho’s Eye tracker: https://bencho.dev/licence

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

/* ══ Eye tracker ═══════════════════════════════════════════
   A ball with two eyes that watches your cursor inside its frame.

   ── THE EYES ARE ON THE BALL, NOT IN FRONT OF IT ───────────
   The easy version slides two shapes toward the pointer, and it
   reads as stickers on a disc. Here each eye is a point on the
   sphere's surface: looking left turns the ball, so an eye
   travels along the curve, and the one heading for the rim
   moves less and narrows as it turns away from you while the
   other swings wide. That foreshortening is the whole trick —
   it is what makes a flat circle read as something round.

   One turn (yaw and pitch) is the state, sprung toward where
   the pointer is; both eyes are read off it, so they can never
   disagree. It relaxes back to facing you when the pointer
   leaves the frame, and it blinks on its own now and then.

   Written straight to the DOM every frame, never through state:
   a pointer move is not a render. */

/* ── inlined from lab/spring ──────────────────────── */
/* ── one spring, for everything that settles ───────────────
   The maths was already on this bench twice, copied by hand:
   Humidity's wheel and Brightness's column both accumulate
   velocity toward a target, damp it, and snap when both the
   delta and the velocity fall under 0.02. Two copies is a
   coincidence; five would be a policy, so it comes out here
   before the elastic blocks are written against it.

   The two shipped copies are deliberately NOT refactored onto
   this. They work, they are tuned, and rewriting the innards
   of two live components to prove a point about duplication
   is how a good afternoon becomes a bad one. This is the one
   new code uses.

   Frames, not milliseconds. `dt` is expressed in sixtieths of
   a second and the damping is RAISED to it rather than
   multiplied by it, so a dropped frame decays the same amount
   of energy as the two frames it replaced. Multiplying is the
   version that makes a spring behave differently on a busy
   page, which is the hardest kind of bug to see.

   The loop parks itself the moment the value has settled.
   CLAUDE.md is not complimentary about the one permanent
   requestAnimationFrame already on this bench and there is no
   case for five more. */

const R = 50; /* the ball's radius, in the 100-unit viewBox */

/* ── the eyes: a style, and where they rest ─────────────────
   Every style is two rounded rectangles, the same size as each
   other — the difference between styles is only their width,
   height and corner — so they all ride the same sphere and
   blink the same way. Any difference in SIZE between the two is
   depth, worked out from the turn, never drawn in.

   The face goes where you are: straight on, centred and level
   when you are on top of it, and it comes back to centre when
   the pointer leaves the frame. */
type Eye = { w: number; h: number; r: number };

const STYLES: Record<string, Eye> = {
  Slant: { w: 9, h: 15, r: 4.5 },
  Dots: { w: 11, h: 11, r: 5.5 },
  Squares: { w: 12, h: 12, r: 3.5 },
};
/* half the gap between the eyes, as a fraction of the radius */
const GAP = 0.19;
/* how far a look to a corner tilts the pair, in degrees at the
   rim — a glance up and right leans them back, like the logo */
const TILT = 64;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/* ── it talks back when you poke it ─────────────────────────
   A press on the toy (never on the mark) opens a little chat
   bubble off its lower right — the pet's bubble, same shape and
   tints — types one short line into it a letter at a time,
   holds it to be read, and folds it away. Never the same line
   twice running. */
const LINES = [
  '嘿，看见你了。',
  '戳！',
  '有点痒。',
  '你好呀！',
  '别戳啦。',
  '我在看你。',
  '又来？好吧。',
  '被你发现啦。',
  '来比谁先眨眼？',
  '糟糕，我先眨了。',
  '这算眼神交流吗？',
  '我眨眼，不放电。',
  '让我转个眼珠先。',
  '嘘，灵感在打盹。',
  '给灵感留个位。',
  '今天画点离谱的。',
  '先画一片会飞的云。',
  '我看这主意行。',
  '我的强项是眼神。',
  '眼珠差点没跟上。',
  '我刚才在假装深沉。',
  '给你一个眼神。',
  '你负责画，我负责看。',
  '别急，灵感在路上。',
];
const TINTS = ['--Colors-Blue-11', '--Colors-Green-11', '--Colors-Pink-11'];
const KEY_MS = 38;
const HOLD_MS = 1500;

/* ── the body, in three shapes ──────────────────────────────
   The eyes are worked out on a sphere whatever the body is, so
   the turn reads the same on all three; the body is only the
   outline they are clipped to. The cube is a soft square, the
   pill lies on its side — both keep the eyes' resting spot
   inside them. */
const SHAPES: Record<string, string> = {
  Ball: 'M50 0 A50 50 0 1 1 49.99 0 Z',
  /* a smaller circle, the same area as the hexagon, for the mark
     that changes between the two */
  Circle: 'M50 7 A43 43 0 1 1 49.99 7 Z',
  Cube: 'M30 6 H70 A24 24 0 0 1 94 30 V70 A24 24 0 0 1 70 94 H30 A24 24 0 0 1 6 70 V30 A24 24 0 0 1 30 6 Z',
  Pill: 'M34 17 H66 A33 33 0 0 1 66 83 H34 A33 33 0 0 1 34 17 Z',
  /* the conversation's original 100 by 60 pill, inset for its border */
  Capsule: 'M30 20.5 H70 A29.5 29.5 0 0 1 70 79.5 H30 A29.5 29.5 0 0 1 30 20.5 Z',
  /* six sides with softened corners: stood on a point, and lying
     on a flat side */
  Hexagon: 'M59.53 8.50 L81.18 21.00 Q90.70 26.50 90.70 37.50 L90.70 62.50 Q90.70 73.50 81.18 79.00 L59.53 91.50 Q50.00 97.00 40.47 91.50 L18.82 79.00 Q9.30 73.50 9.30 62.50 L9.30 37.50 Q9.30 26.50 18.82 21.00 L40.47 8.50 Q50.00 3.00 59.53 8.50 Z',
  'Hex flat': 'M91.50 59.53 L79.00 81.18 Q73.50 90.70 62.50 90.70 L37.50 90.70 Q26.50 90.70 21.00 81.18 L8.50 59.53 Q3.00 50.00 8.50 40.47 L21.00 18.82 Q26.50 9.30 37.50 9.30 L62.50 9.30 Q73.50 9.30 79.00 18.82 L91.50 40.47 Q97.00 50.00 91.50 59.53 Z',
};

/* ── morphing between shapes ────────────────────────────────
   The shapes are written as different kinds of path — arcs for
   the ball and the pill, lines and curves for the hexagon — so
   they cannot be tweened as they are. Each is read instead as
   its distance from the centre at a set of evenly spaced angles
   (they are all star-shaped about the centre, so a ray from the
   middle crosses each edge once), and a morph is those distances
   eased from one set to the other and drawn back out as a path.
   Measured once per shape, off the browser's own hit-testing,
   and kept. */
const RAYS = 120;
const radii = new Map<string, number[]>();
const motionQuery = '(prefers-reduced-motion: reduce)';

function measure(shape: string): number[] {
  const hit = radii.get(shape);
  if (hit) return hit;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', SHAPES[shape] ?? SHAPES.Ball);
  svg.appendChild(path);
  document.body.appendChild(svg);
  const pt = svg.createSVGPoint();
  const out: number[] = [];
  for (let i = 0; i < RAYS; i++) {
    const a = (i / RAYS) * Math.PI * 2 - Math.PI / 2;
    let lo = 0, hi = 60;
    for (let k = 0; k < 16; k++) {
      const mid = (lo + hi) / 2;
      pt.x = 50 + Math.cos(a) * mid;
      pt.y = 50 + Math.sin(a) * mid;
      if (path.isPointInFill(pt)) lo = mid; else hi = mid;
    }
    out.push(lo);
  }
  svg.remove();
  radii.set(shape, out);
  return out;
}

function outline(r: number[]): string {
  let d = '';
  r.forEach((v, i) => {
    const a = (i / r.length) * Math.PI * 2 - Math.PI / 2;
    d += `${i ? 'L' : 'M'}${(50 + Math.cos(a) * v).toFixed(2)} ${(50 + Math.sin(a) * v).toFixed(2)}`;
  });
  return d + 'Z';
}

export function EyeTracker({
  /* how far the ball turns toward the pointer, 0..100 */
  follow = 60,
  /* how much the turn overshoots and settles, 0..100 */
  bounce = 30,
  size = 100,
  shape = 'Cube',
  eyes: look = 'Slant',
  /* the eyes' size against the body; a small mark wants them
     bigger than a big one does to read at all */
  eyeScale = 1,
  /* the eyes' width on its own, for a thinner or fuller stroke */
  eyeWidth = 1,
  /* how round the eyes' corners are, 1 fully round; below 1 they
     start to square off */
  eyeRound = 1,
  /* the eyes' height on its own */
  eyeHeight = 1,
  /* a mark rather than a toy: it ignores the pointer, looks
     straight ahead, glances somewhere every five seconds and
     blinks every two */
  idle = false,
  /* the box it watches inside, as a selector; left unset it is
     the card, stage or board it sits in */
  within,
}: {
  follow?: number;
  bounce?: number;
  size?: number;
  shape?: string;
  eyes?: string;
  eyeScale?: number;
  eyeWidth?: number;
  eyeRound?: number;
  eyeHeight?: number;
  idle?: boolean;
  within?: string;
} = {}) {
  const box = useRef<HTMLDivElement>(null);
  const eyes = useRef<(SVGGElement | null)[]>([]);
  const [typed, setTyped] = useState('');
  const [talking, setTalking] = useState(false);
  const [tint, setTint] = useState(TINTS[0]);
  const speechTimer = useRef(0);
  const lastLine = useRef(-1);
  useEffect(() => () => window.clearTimeout(speechTimer.current), []);
  const poke = () => {
    playClickSound();
    window.clearTimeout(speechTimer.current);
    const pool = LINES.map((_, i) => i).filter((i) => i !== lastLine.current);
    const i = pool[Math.floor(Math.random() * pool.length)];
    lastLine.current = i;
    const line = LINES[i];
    setTint(TINTS[Math.floor(Math.random() * TINTS.length)]);
    setTalking(true);
    if (window.matchMedia(motionQuery).matches) {
      setTyped(line);
      speechTimer.current = window.setTimeout(() => setTalking(false), HOLD_MS);
      return;
    }
    setTyped('');
    let k = 0;
    const type = () => {
      setTyped(line.slice(0, ++k));
      speechTimer.current = k === line.length
        ? window.setTimeout(() => setTalking(false), HOLD_MS)
        : window.setTimeout(type, KEY_MS + Math.random() * 30);
    };
    speechTimer.current = window.setTimeout(type, KEY_MS);
  };
  const base = STYLES[look] ?? STYLES.Slant;
  const w0 = base.w * eyeScale * eyeWidth;
  const h0 = base.h * eyeScale * eyeHeight;
  const r0 = base.r * eyeScale * eyeWidth * eyeRound;
  /* bigger eyes stand a little further apart */
  const g0 = GAP * Math.max(1, eyeScale * 0.8);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const motion = window.matchMedia(motionQuery);
    /* where the face is on the ball (fractions of the radius),
       its speed, and where it is heading — one spring on a point,
       read as a turn when the eyes are drawn */
    const t = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0 };
    let raf = 0;
    let prev = 0;
    let blink = -Infinity;
    let blinkTimer = 0;
    let glanceTimer = 0;
    let seen = false;
    const running = () => seen && !document.hidden && !motion.matches;

    const draw = (now: number) => {
      /* a blink is 160ms down and up, as a squash on each eye */
      const since = now - blink;
      const lid = since < 160 ? 1 - 0.9 * Math.sin((since / 160) * Math.PI) : 1;

      /* the turn that brings the front of the ball to the face's
         spot: yaw about the vertical, pitch about the horizontal */
      const as = (v: number) => Math.asin(clamp(v, -0.92, 0.92));
      const yaw = as(t.x);
      const pitch = -as(t.y);
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      /* the pair leans with a diagonal look and stands level on
         the axes: up-right and down-left lean one way, the other
         two the other, nothing straight on */
      const tilt = TILT * t.x * t.y;

      [-g0, g0].forEach((x0, i) => {
        const g = eyes.current[i];
        if (!g) return;
        /* the eye as a point on the unit sphere, either side of
           the front, turned with the ball */
        const z0 = Math.sqrt(1 - x0 * x0);
        const x1 = x0 * cy + z0 * sy;
        const z1 = -x0 * sy + z0 * cy;
        const y2 = -z1 * sp;
        const z2 = z1 * cp;
        /* depth: the eye nearer the rim is further from you, so it
           is smaller all over and narrower still across the turn */
        const near = clamp(z2, 0, 1);
        const k = 0.45 + 0.55 * near;
        const sx = k * (0.7 + 0.3 * near);
        /* ── the size is written as a size, never as a scale ──
           A scale stretches the corner with the shape: an eye
           narrowed for depth or squashed by a blink had elliptical
           corners, rounder on one side than the other. Writing the
           width and height directly keeps every corner the same
           radius, clamped so it never exceeds half a side. */
        const w = w0 * sx;
        const h = Math.max(0.6, h0 * k * lid);
        const rect = g.firstElementChild;
        if (rect) {
          rect.setAttribute('x', (-w / 2).toFixed(2));
          rect.setAttribute('y', (-h / 2).toFixed(2));
          rect.setAttribute('width', w.toFixed(2));
          rect.setAttribute('height', h.toFixed(2));
          rect.setAttribute('rx', Math.min(r0, w / 2, h / 2).toFixed(2));
        }
        g.setAttribute('transform', `translate(${(50 + x1 * R).toFixed(2)} ${(50 + y2 * R).toFixed(2)}) rotate(${tilt.toFixed(2)})`);
        g.style.opacity = z2 < 0.05 ? '0' : '1';
      });
    };

    /* ── it only runs while it can be seen ───────────────────
       Off screen or in a background tab the loop stops; it starts
       again the moment the ball comes back into view. */
    const wake = () => {
      if (!raf && running()) raf = requestAnimationFrame(tick);
    };
    const tick = (now: number) => {
      raf = 0;
      if (!running()) { prev = 0; return; }
      const dt = prev ? Math.min(2.5, (now - prev) / 16.67) : 1;
      prev = now;
      /* one spring for both axes; Bounce loosens the damping */
      const k = 0.06;
      const d = Math.pow(0.66 + (clamp(bounce, 0, 100) / 100) * 0.22, dt);
      t.vx = t.vx * d + (t.tx - t.x) * k * dt;
      t.vy = t.vy * d + (t.ty - t.y) * k * dt;
      t.x += t.vx * dt;
      t.y += t.vy * dt;
      const settled = Math.max(Math.abs(t.tx - t.x), Math.abs(t.ty - t.y), Math.abs(t.vx), Math.abs(t.vy)) < 0.02 / R;
      if (settled) { t.x = t.tx; t.y = t.ty; t.vx = t.vy = 0; }
      draw(now);
      if (!settled || now - blink < 160) wake();
      else prev = 0;
    };
    const blinkOnce = () => {
      blink = performance.now();
      wake();
      blinkTimer = window.setTimeout(blinkOnce, idle ? 2000 : 2600 + Math.random() * 3200);
    };

    /* ── the face goes where you are ──────────────────────────
       A spot out along the pointer's direction, further the
       further away you are — so on top of it the face is dead
       centre, and off in a corner it is out by that corner's
       rim, turned, one eye smaller and the pair leaning. */
    /* ── only while you are in its card ─────────────────────
       It watches the pointer while the pointer is inside the
       card, stage or board it sits in, and faces front again the
       moment you leave — a wall of these all turning after a
       cursor crossing the page read as noise. The reach is
       measured against that card, so the eyes arrive at the rim
       as you arrive at its edge. */
    const frame = el.closest<HTMLElement>(within ?? '.bench-card, .dtl-block, .board, .sf-thumb') ?? el;
    const rest = () => { t.tx = t.ty = 0; wake(); };
    const aim = (e: PointerEvent) => {
      if (!running() || e.pointerType === 'touch') return;
      const bounds = frame.getBoundingClientRect();
      // A captured pointer can still send moves after leaving the frame.
      if (e.clientX < bounds.left || e.clientX > bounds.right ||
          e.clientY < bounds.top || e.clientY > bounds.bottom) return rest();
      const r = frame === el ? bounds : el.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      const d = Math.hypot(dx, dy) || 1;
      const reach = Math.max(60, Math.min(bounds.width, bounds.height) * 0.28);
      const far = Math.min(0.85, Math.tanh(d / reach) * (clamp(follow, 0, 100) / 100) * 1.5);
      t.tx = dx / d * far;
      t.ty = dy / d * far;
      wake();
    };

    /* ── idle: straight ahead, and now and then a glance ──────
       Every 5 seconds it looks off in a random direction,
       holds it for a moment, and comes back to centre. */
    const glance = () => {
      const a = Math.random() * Math.PI * 2;
      const far = 0.45 + Math.random() * 0.25;
      t.tx = Math.cos(a) * far;
      t.ty = Math.sin(a) * far;
      wake();
      glanceTimer = window.setTimeout(() => {
        rest();
        glanceTimer = window.setTimeout(glance, 5000 - 900);
      }, 900);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(blinkTimer);
      window.clearTimeout(glanceTimer);
      raf = prev = blinkTimer = glanceTimer = 0;
    };
    const sync = () => {
      if (!running()) {
        stop();
        t.x = t.y = t.vx = t.vy = t.tx = t.ty = 0;
        blink = -Infinity;
        draw(performance.now());
        return;
      }
      if (!blinkTimer) blinkTimer = window.setTimeout(blinkOnce, 2200);
      if (idle && !glanceTimer) glanceTimer = window.setTimeout(glance, 5000);
    };
    draw(performance.now());
    const io = new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; sync(); });
    io.observe(el);
    document.addEventListener('visibilitychange', sync);
    motion.addEventListener('change', sync);
    if (!idle) {
      frame.addEventListener('pointermove', aim, { passive: true });
      frame.addEventListener('pointerleave', rest);
    }
    return () => {
      stop();
      io.disconnect();
      document.removeEventListener('visibilitychange', sync);
      motion.removeEventListener('change', sync);
      frame.removeEventListener('pointermove', aim);
      frame.removeEventListener('pointerleave', rest);
    };
  }, [bounce, follow, g0, h0, idle, r0, w0, within]);

  const s = clamp(size, 16, 180);
  const body = SHAPES[shape] ?? SHAPES.Ball;
  const clip = `eyt-clip-${useId().replace(/:/g, '')}`;

  /* ── a change of shape is a morph, not a swap ─────────────
     The first shape is drawn from its own path; every change
     after that eases the outline across in about half a second,
     with a little overshoot so it lands. Both the body and the
     clip the eyes sit in are written each frame. */
  const bodyEl = useRef<SVGPathElement>(null);
  const clipEl = useRef<SVGPathElement>(null);
  const shown = useRef<number[] | null>(null);
  const from = useRef(shape);
  useLayoutEffect(() => {
    if (from.current === shape) return;
    const write = (d: string) => {
      bodyEl.current?.setAttribute('d', d);
      clipEl.current?.setAttribute('d', d);
    };
    const motion = window.matchMedia(motionQuery);
    if (motion.matches) {
      from.current = shape;
      shown.current = null;
      write(body);
      return;
    }
    const start = shown.current ?? measure(from.current);
    const end = measure(shape);
    from.current = shape;
    const t0 = performance.now();
    const ms = 520;
    let raf = 0;
    const step = (now: number) => {
      const u = Math.min(1, (now - t0) / ms);
      /* ease out with a touch of overshoot */
      const c = 1.3;
      const e = 1 + (c + 1) * Math.pow(u - 1, 3) + c * Math.pow(u - 1, 2);
      if (u < 1 && !motion.matches) {
        const r = start.map((a, i) => a + (end[i] - a) * e);
        shown.current = r;
        write(outline(r));
        raf = requestAnimationFrame(step);
      } else {
        shown.current = null;
        write(body);
      }
    };
    shown.current = start;
    write(outline(start));
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [body, shape]);

  const Face = idle ? 'span' : 'button';
  const path = shown.current ? outline(shown.current) : body;
  return (
    <div className="eyt" ref={box} style={{ '--eyt-size': `${s}px` } as React.CSSProperties}>
      <Face
        className="eyt-control"
        type={idle ? undefined : 'button'}
        aria-hidden={idle || undefined}
        aria-label={idle ? undefined : '戳一下眼睛'}
        data-poke={idle ? undefined : true}
        onClick={idle ? undefined : poke}
      >
        <svg className="eyt-ball" viewBox="0 0 100 100" aria-hidden="true">
          <defs>
            <clipPath id={clip}><path ref={clipEl} d={path} /></clipPath>
          </defs>
          <path ref={bodyEl} className="eyt-body" d={path} />
          <g clipPath={`url(#${clip})`}>
            {[-g0, g0].map((x, i) => (
              <g key={i} ref={(n) => { eyes.current[i] = n; }} transform={`translate(${50 + R * x} 50)`}>
                <rect className="eyt-eye" x={-w0 / 2} y={-h0 / 2} width={w0} height={h0} rx={r0} />
              </g>
            ))}
          </g>
        </svg>
      </Face>
      {idle ? null : (
        <>
          <span className="eyt-say" data-on={talking || undefined} aria-hidden="true" style={{ '--eyt-tint': `var(${tint})` } as React.CSSProperties}>
            <span>{typed}</span>
            <span className="eyt-caret" />
          </span>
          <span className="eyt-announcement" role="status">{talking ? LINES[lastLine.current] : ''}</span>
        </>
      )}
    </div>
  );
}
