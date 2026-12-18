import React from 'react';
import { createRoot } from 'react-dom/client';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { readSetting } from './settingsStore.js';
import { Check, CircleAlert, LoaderCircle } from 'lucide-react';

/* Adapted from EasyUI Morphing Button: https://easyui.site/components/morphing-button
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

type ButtonStatus = 'idle' | 'loading' | 'success' | 'error';

export const MORPHING_BUTTON_LABELS: Record<ButtonStatus, string> = {
  idle: '同步',
  loading: '同步中…',
  success: '同步成功',
  error: '同步失败',
};

function MorphingButtonContent({ status, idleIcon, iconOnly }: {
  status: ButtonStatus;
  idleIcon: string;
  iconOnly: boolean;
}) {
  const systemReducedMotion = useReducedMotion();
  const reducedMotion = systemReducedMotion || readSetting('reduceMotion');
  const result = status === 'success' || status === 'error';
  const StatusIcon = { idle: null, loading: LoaderCircle, success: Check, error: CircleAlert }[status];

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={status}
        className={`inspiration-sync-state is-${status}`}
        initial={reducedMotion ? false : { opacity: 0, y: result ? 0 : 5, scale: result ? 0.85 : 1 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={reducedMotion ? undefined : { opacity: 0, y: result ? 0 : -5, scale: result ? 0.85 : 1 }}
        transition={{ type: 'tween', duration: reducedMotion ? 0 : 0.1, ease: 'easeOut' }}
      >
        {StatusIcon ? <StatusIcon /> : <span dangerouslySetInnerHTML={{ __html: idleIcon }} />}
        {!iconOnly && <span>{MORPHING_BUTTON_LABELS[status]}</span>}
      </motion.span>
    </AnimatePresence>
  );
}

export function mountMorphingButtonContent(host: HTMLElement, idleIcon: string, iconOnly: boolean) {
  const root = createRoot(host);
  return {
    render(status: ButtonStatus) {
      root.render(<MorphingButtonContent status={status} idleIcon={idleIcon} iconOnly={iconOnly} />);
    },
    destroy() { root.unmount(); },
  };
}
