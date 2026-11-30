/**
 * AI 店铺经营分析 Service Worker 消息处理器（仅限扩展自身工作台调用，严禁第三方网页访问）。
 */

import { API_ENDPOINTS, MSG } from '../shared/protocol.js';

const COMPLETENESS_KEYS = Object.freeze(['shop_key', 'start', 'end', 'scene']);

function pickQuery(payload = {}, allowedKeys = COMPLETENESS_KEYS) {
  const out = {};
  for (const key of allowedKeys) {
    const v = payload[key];
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      out[key] = String(v).trim();
    }
  }
  return out;
}

export function isFirstPartyAnalyticsSender(sender, extensionPrefix) {
  const senderUrl = String(sender?.url || '');
  const tabUrl = String(sender?.tab?.url || '');
  return Boolean(
    extensionPrefix &&
      senderUrl.startsWith(extensionPrefix) &&
      (!tabUrl || tabUrl.startsWith(extensionPrefix)),
  );
}

export function createAnalyticsMessageHandlers({
  bridge,
  getExtensionPrefix = () => (typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('') : ''),
} = {}) {
  if (!bridge) throw new Error('createAnalyticsMessageHandlers 需要 bridge');
  const assertSender = (sender) => {
    if (!isFirstPartyAnalyticsSender(sender, getExtensionPrefix())) {
      throw new Error('仅允许扩展工作台访问 AI 店铺经营分析');
    }
  };

  return {
    [MSG.ANALYTICS_COMPLETENESS]: async (payload, sender) => {
      assertSender(sender);
      return bridge.requestJson(API_ENDPOINTS.analyticsCompleteness, {
        method: 'GET',
        query: pickQuery(payload, COMPLETENESS_KEYS),
      });
    },

    [MSG.ANALYTICS_CHAT]: async (payload, sender) => {
      assertSender(sender);
      const body = {
        shop_key: String(payload?.shop_key || '').trim(),
        question: String(payload?.question || '').trim(),
        scene: String(payload?.scene || 'free').trim(),
      };
      if (payload?.start) body.start = String(payload.start).trim();
      if (payload?.end) body.end = String(payload.end).trim();
      if (payload?.include_pending !== undefined && payload?.include_pending !== null) {
        body.include_pending = payload.include_pending;
      }
      if (payload?.conversation_key) body.conversation_key = String(payload.conversation_key).trim();
      if (Array.isArray(payload?.history) && payload.history.length) {
        body.history = payload.history.slice(-12);
      }
      return bridge.requestJson(API_ENDPOINTS.analyticsChat, {
        method: 'POST',
        body,
      });
    },
  };
}
