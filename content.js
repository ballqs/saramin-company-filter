(function () {
  'use strict';
  const core = globalThis.SaraminFilterCore;
  let state = core.sanitizeState(core.DEFAULT_STATE);
  let loaded = false;
  let scheduled = false;
  let storageGeneration = 0;
  let loadError = false;

  function filterPage() {
    if (!loaded) return { detected: 0, hidden: 0, listDetected: 0, listHidden: 0, extraHidden: 0 };
    return core.applyFilter(document, state);
  }

  function scheduleFilter() {
    if (!loaded || scheduled) return;
    scheduled = true;
    // 연속 AJAX 및 스크롤 로딩도 한 번의 작업으로 묶는다.
    setTimeout(() => {
      scheduled = false;
      filterPage();
    }, 60);
  }

  function observePage() {
    const root = document.documentElement;
    if (!root) {
      document.addEventListener('DOMContentLoaded', observePage, { once: true });
      return;
    }
    const observer = new MutationObserver(scheduleFilter);
    observer.observe(root, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['alt']
    });
    scheduleFilter();
  }

  // 저장된 목록 변경을 새로고침 없이 모든 해당 탭에 반영.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(core.STORAGE_KEY in changes)) return;
    storageGeneration++;
    state = core.sanitizeState(changes[core.STORAGE_KEY].newValue);
    loaded = true;
    loadError = false;
    scheduleFilter();
  });

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || message?.type !== 'SARAMIN_FILTER_STATUS') return;
    respond({ ...filterPage(), loaded, loadError, enabled: state.enabled });
  });

  observePage();
  const firstGeneration = storageGeneration;
  chrome.storage.local.get(core.STORAGE_KEY).then((data) => {
    // 초기 조회 중에 설정 변경 알림이 왔다면 오래된 값으로 덮어쓰지 않는다.
    if (storageGeneration === firstGeneration) {
      state = core.sanitizeState(data[core.STORAGE_KEY]);
      loaded = true;
      scheduleFilter();
    }
  }).catch(() => {
    if (storageGeneration !== firstGeneration) return;
    loadError = true;
    loaded = true;
    state = core.sanitizeState(core.DEFAULT_STATE);
    scheduleFilter();
  });
})();
