import { describe, it, expect } from 'vitest';
import {
  SAVE_RETRY_BASE_DELAY,
  SAVE_RETRY_BUSY_DELAY,
  SAVE_RETRY_LIMIT,
  SAVE_RETRY_MAX_DELAY,
  SAVE_RETRY_SLOW_DELAY,
  createSaveRetryScheduler,
} from '../src/projectSaveRetry.js';

// R-01 的回归保护：第一版修复把排程加在了「退避窗口内」分支上，真正失败的 catch 没续链，
// 而这段逻辑当时内联在 main.js 不可测。这里用注入的时钟/定时器把排程行为钉死。

function createClock() {
  let current = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => current,
    scheduleTimer: (fn, delay) => {
      seq += 1;
      timers.set(seq, { fn, at: current + delay });
      return seq;
    },
    cancelTimer: (id) => { timers.delete(id); },
    pendingDelays: () => [...timers.values()].map((timer) => timer.at - current),
    advance(ms) {
      current += ms;
      [...timers.entries()].forEach(([id, timer]) => {
        if (timer.at <= current) {
          timers.delete(id);
          timer.fn();
        }
      });
    },
  };
}

function createHarness(options = {}) {
  const clock = createClock();
  const runs = [];
  const slowMode = [];
  let busy = false;
  const scheduler = createSaveRetryScheduler({
    run: () => runs.push(clock.now()),
    isBusy: () => busy,
    onSlowMode: (attempt) => slowMode.push(attempt),
    now: clock.now,
    scheduleTimer: clock.scheduleTimer,
    cancelTimer: clock.cancelTimer,
    ...options,
  });
  return { clock, runs, slowMode, scheduler, setBusy: (value) => { busy = value; } };
}

describe('退避与排程', () => {
  it('第一次用基础退避，之后指数增长', () => {
    const { clock, scheduler } = createHarness();
    expect(scheduler.schedule()).toBe(true);
    expect(clock.pendingDelays()).toEqual([SAVE_RETRY_BASE_DELAY]);

    clock.advance(SAVE_RETRY_BASE_DELAY);
    expect(scheduler.schedule()).toBe(true);
    expect(clock.pendingDelays()).toEqual([SAVE_RETRY_BASE_DELAY * 2]);
  });

  it('退避不会超过上限', () => {
    const { clock, scheduler } = createHarness({ baseDelay: 40000, maxDelay: 60000 });
    scheduler.schedule();
    expect(clock.pendingDelays()).toEqual([40000]);
    clock.advance(40000);
    scheduler.schedule();
    expect(clock.pendingDelays()).toEqual([60000]);
  });

  it('已有在途排程时不重复排（多次失败不叠加出多个定时器）', () => {
    const { clock, scheduler } = createHarness();
    expect(scheduler.schedule()).toBe(true);
    expect(scheduler.schedule()).toBe(false);
    expect(clock.pendingDelays()).toHaveLength(1);
  });

  it('nextAttemptAt 反映计划触发时刻', () => {
    const { clock, scheduler } = createHarness();
    scheduler.schedule();
    expect(scheduler.nextAttemptAt).toBe(clock.now() + SAVE_RETRY_BASE_DELAY);
  });
});

describe('触发行为', () => {
  it('到点且不忙时执行保存', () => {
    const { clock, runs, scheduler } = createHarness();
    scheduler.schedule();
    clock.advance(SAVE_RETRY_BASE_DELAY);
    expect(runs).toHaveLength(1);
    expect(scheduler.pending).toBe(false);
  });

  it('到点正忙时只改判时刻，不消耗退避预算', () => {
    // 这一次并没有真正尝试保存，所以不该算进「连续失败 N 次」的预算里；
    // 否则用户只是正常在保存，几次撞忙就被判成「持续失败」。
    const { clock, runs, scheduler, setBusy } = createHarness();
    scheduler.schedule();
    expect(scheduler.attempt).toBe(1);

    setBusy(true);
    clock.advance(SAVE_RETRY_BASE_DELAY);
    expect(runs).toHaveLength(0);
    expect(scheduler.pending).toBe(true);
    expect(scheduler.attempt).toBe(1);
    expect(clock.pendingDelays()).toEqual([SAVE_RETRY_BUSY_DELAY]);

    setBusy(false);
    clock.advance(SAVE_RETRY_BUSY_DELAY);
    expect(runs).toHaveLength(1);
  });

  it('预算用完后转入低频模式：仍在重试，但按 slowDelay 且只告知一次', () => {
    // 「暂停自动重试」是不能兑现的承诺：数据还在内存里，断链等于赌用户不关页面。
    // 耗尽后必须仍然排程（返回 true），调用方才会推进 projectRetryAt；
    // 若这里返回 false，projectRetryAt 会停在已过期的时刻，之后每次编辑都立刻打后端。
    const { clock, scheduler, slowMode } = createHarness({ limit: 2 });
    scheduler.schedule();
    clock.advance(SAVE_RETRY_BASE_DELAY);
    scheduler.schedule();
    clock.advance(SAVE_RETRY_BASE_DELAY * 2);
    expect(scheduler.slowMode).toBe(false); // 预算用完，但还没重新排程

    expect(scheduler.schedule()).toBe(true);
    expect(scheduler.slowMode).toBe(true);
    expect(clock.pendingDelays()).toEqual([SAVE_RETRY_SLOW_DELAY]);
    expect(slowMode).toEqual([2]);

    // 低频模式里的后续失败不得再叠加提示（否则退化成每次编辑弹一条 toast）
    clock.advance(SAVE_RETRY_SLOW_DELAY);
    expect(scheduler.schedule()).toBe(true);
    expect(slowMode).toEqual([2]);
    expect(clock.pendingDelays()).toEqual([SAVE_RETRY_SLOW_DELAY]);
  });

  it('低频模式成功后 reset：回到正常退避，并且再次耗尽时会重新告知', () => {
    const { clock, scheduler, slowMode } = createHarness({ limit: 1 });
    scheduler.schedule();
    clock.advance(SAVE_RETRY_BASE_DELAY);
    expect(scheduler.schedule()).toBe(true);
    expect(slowMode).toEqual([1]);

    scheduler.reset();
    expect(scheduler.schedule()).toBe(true);
    expect(clock.pendingDelays()).toEqual([SAVE_RETRY_BASE_DELAY]);

    clock.advance(SAVE_RETRY_BASE_DELAY);
    expect(scheduler.schedule()).toBe(true);
    expect(slowMode).toEqual([1, 1]);
  });

  it('低频间隔必须严格长于退避上限，撞忙间隔必须短于基础退避', () => {
    // 与 maxDelay 相等时，「已经转入低频」从行为上看不出来，也就无从判断有没有降频。
    expect(SAVE_RETRY_SLOW_DELAY).toBeGreaterThan(SAVE_RETRY_MAX_DELAY);
    expect(SAVE_RETRY_BUSY_DELAY).toBeLessThan(SAVE_RETRY_BASE_DELAY);
    expect(SAVE_RETRY_LIMIT).toBeGreaterThan(1);
  });
});

describe('reset', () => {
  it('清除在途定时器并把次数归零（成功后重新从第一次退避算起）', () => {
    const { clock, runs, scheduler } = createHarness();
    scheduler.schedule();
    scheduler.reset();

    expect(scheduler.pending).toBe(false);
    expect(scheduler.attempt).toBe(0);
    expect(scheduler.nextAttemptAt).toBe(0);
    clock.advance(SAVE_RETRY_MAX_DELAY * 4);
    expect(runs).toHaveLength(0);

    scheduler.schedule();
    expect(clock.pendingDelays()).toEqual([SAVE_RETRY_BASE_DELAY]);
  });
});
