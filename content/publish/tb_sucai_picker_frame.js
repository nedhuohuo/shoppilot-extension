/**
 * 千牛跨域素材选图/选视频 iframe 桥接入口（all_frames: true）
 *
 * 运行于：
 * - https://market.m.taobao.com/app/crs-qn/sucai-selector-ng/*
 * - https://sucai.wangpu.taobao.com/videoSelector.htm*
 *
 * 仅在嵌入于发布页子帧（window !== window.top）时激活：
 * 1. 向 background/service_worker.js 注册当前活跃 frameId（绝不接触任何本地 Token）；
 * 2. 监听 MSG.TB_PICKER_SELECT 指令，调用 tb_picker_engine.js 完成目录切换、匹配勾选与确认。
 */

(() => {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL || typeof window === 'undefined') {
    return;
  }
  // 仅在发布页内嵌 iframe 中运行，避免影响独立打开的顶层页面
  if (window === window.top) return;

  const href = String(window.location?.href || '');
  const pickerType = /videoSelector\.htm/i.test(href) ? 'video' : 'pic';

  let enginePromise = null;
  let protocolPromise = null;

  function loadEngine() {
    if (!enginePromise) {
      enginePromise = import(chrome.runtime.getURL('content/publish/tb_picker_engine.js'));
    }
    return enginePromise;
  }

  function loadProtocol() {
    if (!protocolPromise) {
      protocolPromise = import(chrome.runtime.getURL('shared/protocol.js'));
    }
    return protocolPromise;
  }

  async function initPickerFrameBridge() {
    const { MSG } = await loadProtocol();

    const registerFrame = () => {
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
        chrome.runtime.sendMessage(
          { type: MSG.TB_PICKER_REGISTER, pickerType, url: href },
          () => {
            void chrome?.runtime?.lastError;
          },
        );
      } catch {
        // ignore
      }
    };

    registerFrame();

    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || message.type !== MSG.TB_PICKER_SELECT) return false;
      const reqType = message.pickerType === 'video' ? 'video' : 'pic';
      if (reqType !== pickerType) return false;
      if (document.visibilityState === 'hidden') return false;

      (async () => {
        const engine = await loadEngine();
        if (pickerType === 'video') {
          return engine.runSucaiVideoPicker(document, {
            folderName: message.folderName || '',
            targets: Array.isArray(message.targets) ? message.targets : [],
          });
        }
        return engine.runSucaiPicPicker(document, {
          folderName: message.folderName || '',
          targets: Array.isArray(message.targets) ? message.targets : [],
          confirmRequired: Boolean(message.confirmRequired),
          realTimeSelect: Boolean(message.realTimeSelect),
          maxSelect: Number(message.maxSelect || 0),
        });
      })()
        .then((res) => sendResponse(res))
        .catch((err) => {
          sendResponse({
            ok: false,
            selectedCount: 0,
            selected: [],
            missing: Array.isArray(message.targets) ? message.targets : [],
            error: String(err?.message || err),
            reason: `千牛选图帧执行异常: ${String(err?.message || err)}`,
          });
        });

      return true;
    });
  }

  void initPickerFrameBridge();
})();
