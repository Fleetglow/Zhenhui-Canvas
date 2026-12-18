import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { AnimatePresence, motion, useReducedMotion, type Variants } from 'framer-motion';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { readSetting } from './settingsStore.js';

/* Adapted from EasyUI Date Picker and Calendar: https://easyui.site/components/date-picker
   MIT License
   Copyright (c) 2026 Suraj Maurya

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

export type DateRange = { from: Date | null; to: Date | null };
type PickerProps<T> = {
  value?: T;
  defaultValue?: T;
  onChange?: (value: T) => void;
  placeholder?: string;
  align?: 'start' | 'end';
  side?: 'auto' | 'top' | 'bottom';
  disabled?: boolean;
  className?: string;
  minDate?: Date;
  maxDate?: Date;
  defaultMonth?: Date;
  isDateDisabled?: (date: Date) => boolean;
  weekStartsOn?: 0 | 1;
  locale?: string;
};
type CalendarProps = Pick<PickerProps<unknown>, 'minDate' | 'maxDate' | 'defaultMonth' | 'isDateDisabled' | 'weekStartsOn' | 'locale'> & {
  selection: DateRange;
  range: boolean;
  onPick: (date: Date) => void;
  reduced: boolean;
};

const EMPTY = { from: null, to: null };
const spring = { type: 'spring', stiffness: 460, damping: 38, mass: 0.7 } as const;
const slide: Variants = {
  enter: (dir: number) => ({ x: dir * 24, opacity: 0 }),
  center: { x: 0, opacity: 1 },
  exit: (dir: number) => ({ x: dir * -24, opacity: 0 }),
};
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const startOfMonth = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1);
const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const addMonths = (date: Date, months: number) => {
  const first = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return addDays(first, Math.min(date.getDate(), last) - 1);
};
const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
const sameDay = (a: Date, b: Date | null) => b !== null && dayKey(a) === dayKey(b);
const format = (date: Date, locale?: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date);

function useValue<T>(value: T | undefined, initial: T, onChange?: (next: T) => void) {
  const [internal, setInternal] = useState(initial);
  return [value === undefined ? internal : value, (next: T) => {
    if (value === undefined) setInternal(next);
    onChange?.(next);
  }] as const;
}

function Calendar({ selection: { from, to }, range, onPick, reduced, defaultMonth, minDate, maxDate, isDateDisabled, weekStartsOn = 0, locale }: CalendarProps) {
  const id = useId();
  const [today] = useState(() => startOfDay(new Date()));
  const min = minDate && startOfDay(minDate);
  const max = maxDate && startOfDay(maxDate);
  const clamp = (date: Date) => min && date < min ? min : max && date > max ? max : date;
  const [focus, setFocus] = useState(() => clamp(defaultMonth ?? from ?? today));
  const [view, setView] = useState(() => startOfMonth(focus));
  const [dir, setDir] = useState(1);
  const [hover, setHover] = useState<Date | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  const monthLabel = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(view);
  const weekdayFormat = new Intl.DateTimeFormat(locale, { weekday: 'narrow' });
  const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'full' });
  const offset = (view.getDay() - weekStartsOn + 7) % 7;
  const nextMonth = addMonths(view, 1);
  const days = addDays(nextMonth, -1).getDate();
  const rangeEnd = range && from ? to ?? (hover && hover >= from ? hover : null) : null;
  const tabDate = startOfMonth(focus).getTime() === view.getTime() ? focus : clamp(view);

  const go = (target: Date) => {
    const month = startOfMonth(target);
    if (month.getTime() === view.getTime()) return;
    setDir(month > view ? 1 : -1);
    setView(month);
  };
  const handleKey = (event: KeyboardEvent) => {
    const key = (event.target as HTMLElement).closest<HTMLElement>('[data-date]')?.dataset.date;
    if (!key) return;
    const [y, m, d] = key.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    const col = (date.getDay() - weekStartsOn + 7) % 7;
    let next: Date;
    switch (event.key) {
      case 'ArrowLeft': next = addDays(date, -1); break;
      case 'ArrowRight': next = addDays(date, 1); break;
      case 'ArrowUp': next = addDays(date, -7); break;
      case 'ArrowDown': next = addDays(date, 7); break;
      case 'Home': next = addDays(date, -col); break;
      case 'End': next = addDays(date, 6 - col); break;
      case 'PageUp': next = addMonths(date, event.shiftKey ? -12 : -1); break;
      case 'PageDown': next = addMonths(date, event.shiftKey ? 12 : 1); break;
      default: return;
    }
    event.preventDefault();
    next = clamp(next);
    if (sameDay(next, date)) return;
    moveFocus.current = true;
    setFocus(next);
    go(next);
  };
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    gridRef.current?.querySelector<HTMLElement>(`[data-date="${dayKey(focus)}"]`)?.focus();
  }, [focus, view]);

  const animation = {
    custom: dir, variants: slide, initial: reduced ? false as const : 'enter', animate: 'center',
    exit: reduced ? undefined : 'exit', transition: reduced ? { duration: 0 } : spring,
  };
  return <div className="easy-date-calendar">
    <header>
      <button type="button" aria-label="上个月" disabled={!!min && addDays(view, -1) < min} onClick={() => go(addMonths(view, -1))}><ChevronLeft /></button>
      <div className="easy-date-month" aria-live="polite">
        <AnimatePresence initial={false} custom={dir}>
          <motion.span key={view.getTime()} {...animation}>{monthLabel}</motion.span>
        </AnimatePresence>
      </div>
      <button type="button" aria-label="下个月" disabled={!!max && nextMonth > max} onClick={() => go(nextMonth)}><ChevronRight /></button>
    </header>
    <div className="easy-date-week" aria-hidden="true">
      {Array.from({ length: 7 }, (_, i) => <span key={i}>{weekdayFormat.format(new Date(2021, 7, 1 + (weekStartsOn + i) % 7))}</span>)}
    </div>
    <div ref={gridRef} className="easy-date-grid" role="grid" aria-label={monthLabel} onKeyDown={handleKey} onMouseLeave={() => setHover(null)}>
      <AnimatePresence initial={false} custom={dir}>
        <motion.div role="rowgroup" key={view.getTime()} {...animation}>
          {Array.from({ length: 6 }, (_, row) => <div className="easy-date-week" role="row" key={row}>
            {Array.from({ length: 7 }, (_, col) => {
              const n = row * 7 + col - offset + 1;
              if (n < 1 || n > days) return <span role="gridcell" key={col} />;
              const date = addDays(view, n - 1);
              const first = sameDay(date, from);
              const picked = first || range && sameDay(date, to);
              const band = !!from && !!rangeEnd && rangeEnd > from && date >= from && date <= rangeEnd;
              const off = !!(min && date < min || max && date > max || isDateDisabled?.(date));
              const current = sameDay(date, today);
              return <div key={col} role="gridcell" aria-selected={picked || band} className={band ? 'is-in-range' : undefined}>
                <button type="button" data-date={dayKey(date)} tabIndex={sameDay(date, tabDate) ? 0 : -1}
                  aria-label={dayFormat.format(date)} aria-disabled={off || undefined} aria-current={current ? 'date' : undefined}
                  className={picked ? 'is-picked' : undefined} onMouseEnter={range && !off ? () => setHover(date) : undefined}
                  onClick={() => { if (!off) { setFocus(date); onPick(date); } }}>
                  {picked && <motion.span className="easy-date-pill" layoutId={reduced ? undefined : `${id}-${range && !first ? 'end' : 'start'}`} transition={spring} />}
                  <span>{n}</span>
                  {current && !picked && <i />}
                </button>
              </div>;
            })}
          </div>)}
        </motion.div>
      </AnimatePresence>
    </div>
  </div>;
}

function PickerShell({ text, placeholder, className, align = 'start', side = 'auto', disabled, selection, range, onPick, ...calendar }: Omit<PickerProps<unknown>, 'value' | 'defaultValue' | 'onChange'> & {
  text: string;
  selection: DateRange;
  range: boolean;
  onPick: (date: Date) => boolean;
}) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState({ top: false, right: false, room: 340 });
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const reduced = !!(useReducedMotion() || readSetting('reduceMotion'));
  const id = useId();
  const close = useCallback((restoreFocus: boolean) => {
    window.clearTimeout(timer.current);
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (!open || disabled) return;
    const position = () => {
      const rect = trigger.current!.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - 16;
      const above = rect.top - 16;
      const top = side === 'top' || (side === 'auto' && window.innerWidth >= 640 && below < 320 && above > below);
      const width = Math.min(278, window.innerWidth - 32);
      const right = align === 'end' ? rect.right - width >= 8 || rect.left + width > window.innerWidth - 8 : rect.left + width > window.innerWidth - 8;
      setPlacement({ top, right, room: Math.max(0, top ? above : below) });
    };
    position();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [open, disabled, side, align]);

  useEffect(() => {
    if (disabled) close(false);
    if (!open || disabled) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close(false); };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); close(true); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      window.clearTimeout(timer.current);
    };
  }, [open, disabled, close]);

  const { top, right, room } = placement;
  const choose = (date: Date) => {
    if (!onPick(date)) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => close(document.activeElement === document.body || !!root.current?.contains(document.activeElement)), reduced ? 0 : 160);
  };
  return <div ref={root} className={`easy-date-picker${className ? ` ${className}` : ''}`}>
    <button ref={trigger} type="button" disabled={disabled} className="easy-date-trigger settings-outline-button" aria-haspopup="dialog"
      aria-label={text ? `${placeholder}：${text}` : placeholder} aria-expanded={open && !disabled} aria-controls={open && !disabled ? id : undefined}
      onClick={() => open ? close(true) : setOpen(true)}>
      <CalendarDays aria-hidden="true" /><span>{text || placeholder}</span>
    </button>
    <AnimatePresence>
      {open && !disabled && <motion.div id={id} role="dialog" aria-label={range ? "选择日期范围" : "选择日期"}
        className={`easy-date-popover ${top ? 'is-above' : 'is-below'}${right ? ' is-aligned-right' : ''}`}
        initial={reduced ? false : { opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}
        exit={reduced ? undefined : { opacity: 0, scale: 0.97, transition: { duration: 0.1 } }}
        transition={{ type: 'spring', stiffness: 520, damping: 38, mass: 0.7 }}
        style={{ maxHeight: room, transformOrigin: `${top ? 'bottom' : 'top'} ${right ? 'right' : 'left'}` }}>
        <Calendar {...calendar} selection={selection} range={range} onPick={choose} reduced={reduced} />
      </motion.div>}
    </AnimatePresence>
  </div>;
}

export function DatePicker({ value, defaultValue = null, onChange, placeholder = '选择日期', ...props }: PickerProps<Date | null>) {
  const [date, setDate] = useValue(value, defaultValue, onChange);
  return <PickerShell {...props} text={date ? format(date, props.locale) : ''} placeholder={placeholder}
    selection={{ from: date, to: null }} range={false} onPick={next => { setDate(next); return true; }} />;
}

export function DateRangePicker({ value, defaultValue = EMPTY, onChange, placeholder = '选择日期范围', ...props }: PickerProps<DateRange>) {
  const [range, setRange] = useValue(value, defaultValue, onChange);
  const text = range.from ? `${format(range.from, props.locale)} – ${range.to ? format(range.to, props.locale) : '…'}` : '';
  return <PickerShell {...props} text={text} placeholder={placeholder} selection={range} range
    onPick={date => {
      const from = range.from && startOfDay(range.from);
      if (!from || range.to || date < from) { setRange({ from: date, to: null }); return false; }
      setRange({ from, to: date });
      return true;
    }} />;
}

export function mountDiskDatePicker(host: HTMLElement, onChange: (range: DateRange) => void) {
  const root = createRoot(host);
  let disabled = false;
  const render = () => root.render(<DateRangePicker placeholder="选择日期范围" locale="zh-CN" weekStartsOn={1}
    maxDate={new Date()} onChange={onChange} disabled={disabled} />);
  flushSync(render);
  return {
    setDisabled(next: boolean) { if (next !== disabled) { disabled = next; render(); } },
    destroy() { root.unmount(); },
  };
}
