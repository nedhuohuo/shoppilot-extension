/**
 * 同店铺串行调度器与不可自动解除的全局被动风控熔断状态机
 *
 * 当前半自动模式策略：
 * - 已移除主动速率限流（无随机抖动等待、无 10s/30s 窗口阻塞），所有本地 DOM 读写与平台交互均即时执行；
 * - 同平台/同店铺动作仍保持单通道串行，避免页面弹窗/表单状态并发冲突；
 * - 熔断器：tripBreaker 立即中断排队中的任务并阻断后续调用；严禁自动恢复，仅允许人工调用 resetBreakerManual。
 */

export const RISK_TIER = Object.freeze({
  LOCAL_DOM: 'LOCAL_DOM',
  API_TRIGGER: 'API_TRIGGER',
});

export const DEFAULT_POLICY = Object.freeze({
  jitterMinMs: 0,
  jitterMaxMs: 0,
  windows: Object.freeze([]),
});

const GLOBAL_SHOP_KEY = '__global__';

export class RiskBreakerError extends Error {
  constructor(shopKey, reason = 'risk_breaker_open') {
    super(`风控熔断已触发 [${shopKey}]: ${reason}`);
    this.name = 'RiskBreakerError';
    this.code = 'RISK_BREAKER_OPEN';
    this.shopKey = String(shopKey || 'default');
    this.reason = String(reason || 'risk_breaker_open');
  }
}

function normalizeShopKey(shopKey, fallback = 'default') {
  const s = String(shopKey ?? '').trim();
  return s || fallback;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

export class RiskGate {
  constructor({
    jitterMinMs = DEFAULT_POLICY.jitterMinMs,
    jitterMaxMs = DEFAULT_POLICY.jitterMaxMs,
    windows = DEFAULT_POLICY.windows,
    nowFn = () => Date.now(),
    sleepFn = defaultSleep,
    randomFn = () => Math.random(),
    defaultShopKey = 'default',
    onStateChange = null,
  } = {}) {
    if (jitterMinMs < 0 || jitterMaxMs < jitterMinMs) {
      throw new RangeError(`无效抖动范围: [${jitterMinMs}, ${jitterMaxMs}]`);
    }
    this.jitterMinMs = Number(jitterMinMs);
    this.jitterMaxMs = Number(jitterMaxMs);
    this.windows = Array.isArray(windows)
      ? windows
          .map((w) => {
            const windowMs = Number(w.windowMs ?? (w.seconds ? w.seconds * 1000 : 0));
            const maxTriggers = Number(w.maxTriggers ?? w.max_triggers ?? 0);
            if (windowMs <= 0 || maxTriggers <= 0) return null;
            return Object.freeze({ windowMs, maxTriggers });
          })
          .filter(Boolean)
      : [];
    this.maxWindowMs = this.windows.length > 0 ? Math.max(...this.windows.map((w) => w.windowMs)) : 30000;
    this.nowFn = nowFn;
    this.sleepFn = sleepFn;
    this.randomFn = randomFn;
    this.defaultShopKey = normalizeShopKey(defaultShopKey, 'default');
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : null;

    /** @type {Map<string, { queueTail: Promise<void>, queueLength: number, timestamps: number[], broken: boolean, breakReason: string, brokenAt: number | null, nextAllowedAt: number, waiters: Set<(err: Error) => void> }>} */
    this._shops = new Map();
  }

  _getShopState(shopKey) {
    const key = normalizeShopKey(shopKey, this.defaultShopKey);
    let state = this._shops.get(key);
    if (!state) {
      state = {
        queueTail: Promise.resolve(),
        queueLength: 0,
        timestamps: [],
        broken: false,
        breakReason: '',
        brokenAt: null,
        nextAllowedAt: 0,
        waiters: new Set(),
      };
      this._shops.set(key, state);
    }
    return { key, state };
  }

  _emitState(shopKey) {
    if (this.onStateChange) {
      try {
        this.onStateChange(this.getMetrics(shopKey));
      } catch {
        // 避免监听回调异常破坏调度器
      }
    }
  }

  _checkBreaker(shopKey, { checkAnyIfOmitted = false } = {}) {
    const globalState = this._shops.get(GLOBAL_SHOP_KEY);
    if (globalState?.broken) {
      throw new RiskBreakerError(GLOBAL_SHOP_KEY, globalState.breakReason);
    }
    if (shopKey !== undefined && shopKey !== null && String(shopKey).trim() !== '') {
      const { key, state } = this._getShopState(shopKey);
      if (state.broken) {
        throw new RiskBreakerError(key, state.breakReason);
      }
      return;
    }
    if (checkAnyIfOmitted) {
      for (const [key, state] of this._shops.entries()) {
        if (state.broken) {
          throw new RiskBreakerError(key, state.breakReason);
        }
      }
    }
  }

  _pruneTimestamps(state, now) {
    const cutoff = now - this.maxWindowMs;
    let firstKeep = 0;
    while (firstKeep < state.timestamps.length && state.timestamps[firstKeep] <= cutoff) {
      firstKeep += 1;
    }
    if (firstKeep > 0) {
      state.timestamps.splice(0, firstKeep);
    }
  }

  /**
   * 计算满足所有滚动窗口的最早可执行时间（t）：
   * 语义：对每个窗口 (t - windowMs, t]，要求已有触发数 + 1 <= maxTriggers。
   */
  _earliestWindowSlot(timestamps, candidateTime) {
    let slot = candidateTime;
    // 最多迭代窗口数次即可收敛（推迟 slot 只会减少窗口内计数）
    for (let pass = 0; pass <= this.windows.length; pass += 1) {
      let advanced = false;
      for (const { windowMs, maxTriggers } of this.windows) {
        const lowerBound = slot - windowMs;
        // 统计 (lowerBound, slot] 内的触发时间戳（timestamps 单调非降序）
        const inWindow = timestamps.filter((ts) => ts > lowerBound && ts <= slot);
        if (inWindow.length >= maxTriggers) {
          // 需至少令 inWindow.length - maxTriggers + 1 条记录滑出左开边界
          const expireIndex = inWindow.length - maxTriggers;
          const needed = inWindow[expireIndex] + windowMs;
          if (needed > slot) {
            slot = needed;
            advanced = true;
          }
        }
      }
      if (!advanced) break;
    }
    return slot;
  }

  _sampleJitterMs() {
    const raw = Number(this.randomFn());
    const u = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.5;
    return this.jitterMinMs + u * (this.jitterMaxMs - this.jitterMinMs);
  }

  async _cancellableSleep(state, ms) {
    if (ms <= 0) return;
    let abortWaiter = null;
    const cancelPromise = new Promise((_, reject) => {
      abortWaiter = reject;
      state.waiters.add(abortWaiter);
    });
    // 防止未消费的 rejection 警告
    cancelPromise.catch(() => {});

    const timerPromise = Promise.resolve().then(() => this.sleepFn(ms));
    try {
      await Promise.race([timerPromise, cancelPromise]);
    } finally {
      if (abortWaiter) state.waiters.delete(abortWaiter);
    }
  }

  /**
   * L1 (LOCAL_DOM)：本地 DOM 快速执行，不引入限流等待，仅校验风控熔断态。
   */
  async runLocalDom(fn, shopKey) {
    if (typeof fn !== 'function') {
      throw new TypeError('runLocalDom 需要传入函数');
    }
    this._checkBreaker(shopKey, { checkAnyIfOmitted: true });
    return await fn({
      tier: RISK_TIER.LOCAL_DOM,
      shopKey: shopKey ? normalizeShopKey(shopKey, this.defaultShopKey) : this.defaultShopKey,
      triggeredAt: this.nowFn(),
    });
  }

  /**
   * 平台交互单通道串行执行（无主动限流阻塞，仅校验被动风控熔断态）。
   */
  runApiTrigger(shopKey, fn) {
    if (typeof fn !== 'function') {
      return Promise.reject(new TypeError('runApiTrigger 需要传入函数'));
    }
    const { key, state } = this._getShopState(shopKey);
    try {
      this._checkBreaker(key);
    } catch (err) {
      return Promise.reject(err);
    }

    state.queueLength += 1;
    this._emitState(key);

    const runTask = async () => {
      try {
        // 派发前复核：绝不在熔断态派发
        this._checkBreaker(key);
        const dispatchTime = this.nowFn();
        this._pruneTimestamps(state, dispatchTime);
        state.timestamps.push(dispatchTime);
        state.nextAllowedAt = 0;
        this._emitState(key);

        return await fn({
          tier: RISK_TIER.API_TRIGGER,
          shopKey: key,
          triggeredAt: dispatchTime,
          metrics: this.getMetrics(key),
        });
      } finally {
        state.queueLength = Math.max(0, state.queueLength - 1);
        if (state.queueLength === 0) {
          state.nextAllowedAt = 0;
        }
        this._emitState(key);
      }
    };

    // 同店铺严格串行链，单个任务失败不阻塞后续队列
    const resultPromise = state.queueTail.then(runTask, runTask);
    state.queueTail = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }

  /**
   * 立即拉响指定店铺（或全局）风控熔断：
   * - 中断所有等待中的 L2 任务
   * - 阻断后续所有 L1/L2 调用
   * - 绝不自动解除，只能由人工显式调用 resetBreakerManual
   */
  tripBreaker(shopKey, reason = 'risk_signal_detected') {
    const { key, state } = this._getShopState(shopKey);
    state.broken = true;
    state.breakReason = String(reason || 'risk_signal_detected');
    state.brokenAt = this.nowFn();
    state.nextAllowedAt = 0;

    const err = new RiskBreakerError(key, state.breakReason);
    for (const rejectWaiter of Array.from(state.waiters)) {
      rejectWaiter(err);
    }
    state.waiters.clear();
    this._emitState(key);
    return this.getMetrics(key);
  }

  /**
   * 仅限人工处理完验证码/滑块/重新登录后显式调用解除熔断。
   */
  resetBreakerManual(shopKey) {
    const { key, state } = this._getShopState(shopKey);
    state.broken = false;
    state.breakReason = '';
    state.brokenAt = null;
    this._emitState(key);
    return this.getMetrics(key);
  }

  isBroken(shopKey) {
    const globalState = this._shops.get(GLOBAL_SHOP_KEY);
    if (globalState?.broken) return true;
    if (shopKey !== undefined && shopKey !== null && String(shopKey).trim() !== '') {
      const { state } = this._getShopState(shopKey);
      return state.broken;
    }
    for (const state of this._shops.values()) {
      if (state.broken) return true;
    }
    return false;
  }

  getMetrics(shopKey) {
    const { key, state } = this._getShopState(shopKey);
    const now = this.nowFn();
    this._pruneTimestamps(state, now);

    const last10sCount = state.timestamps.filter((ts) => ts > now - 10000 && ts <= now).length;
    const last30sCount = state.timestamps.filter((ts) => ts > now - 30000 && ts <= now).length;
    const windowSlot = this._earliestWindowSlot(state.timestamps, now);
    const windowCooldown = Math.max(0, windowSlot - now);
    const activeWaitCooldown = state.nextAllowedAt > now ? state.nextAllowedAt - now : 0;

    const globalState = this._shops.get(GLOBAL_SHOP_KEY);
    const broken = Boolean(state.broken || globalState?.broken);
    const breakReason = state.broken
      ? state.breakReason
      : (globalState?.broken ? globalState.breakReason : '');

    return {
      shopKey: key,
      last10sCount,
      last30sCount,
      cooldownMs: 0,
      broken,
      breakReason,
      brokenAt: state.broken ? state.brokenAt : (globalState?.brokenAt ?? null),
      queueLength: state.queueLength,
    };
  }
}
