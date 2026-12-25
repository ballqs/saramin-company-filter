(function () {
  'use strict';
  const core = globalThis.SaraminFilterCore;
  const $ = id => document.getElementById(id);
  const ui = {
    enabled: $('enabled'), count: $('company-count'), hidden: $('hidden-count'),
    page: $('page-status'), addForm: $('add-form'), input: $('new-company'),
    add: $('add-button'), search: $('list-search'), list: $('company-list'),
    empty: $('empty-state'), notice: $('notice'), backup: $('export-button'),
    import: $('import-button'), importFile: $('import-file')
  };

  let state = core.sanitizeState(core.DEFAULT_STATE);
  let ready = false;
  let busy = false;
  let statusRequest = 0;
  let storageGeneration = 0;

  function setNotice(message, error = false) {
    ui.notice.textContent = message;
    ui.notice.classList.toggle('error', error);
  }

  function setControls() {
    const disabled = !ready || busy;
    for (const control of [ui.enabled, ui.input, ui.add, ui.search, ui.backup, ui.import]) {
      control.disabled = disabled;
    }
    for (const button of ui.list.querySelectorAll('button')) button.disabled = disabled;
  }

  function renderList() {
    const query = core.normalizeName(ui.search.value);
    const visible = state.companies.filter(name => !query || core.normalizeName(name).includes(query));
    const fragment = document.createDocumentFragment();

    for (const name of visible) {
      const row = document.createElement('li');
      row.className = 'company-row';
      const label = document.createElement('span');
      label.className = 'company-name';
      label.textContent = name;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'remove';
      button.textContent = '삭제';
      button.setAttribute('aria-label', name + ' 제외 해제');
      button.disabled = busy || !ready;
      button.addEventListener('click', () => removeCompany(name));
      row.append(label, button);
      fragment.append(row);
    }
    ui.list.replaceChildren(fragment);
    ui.empty.hidden = visible.length > 0;
    ui.empty.textContent = state.companies.length ? '일치하는 등록 기업이 없습니다.' : '등록한 기업이 없습니다.';
    ui.count.textContent = String(state.companies.length);
    setControls();
  }

  function render() {
    ui.enabled.checked = state.enabled;
    renderList();
  }

  async function refreshPageStatus() {
    const request = ++statusRequest;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('활성 탭 없음');
      const response = await chrome.tabs.sendMessage(tab.id, { type: 'SARAMIN_FILTER_STATUS' });
      if (request !== statusRequest) return;
      if (response?.loadError) {
        ui.hidden.textContent = '—';
        ui.page.textContent = '페이지 설정을 불러오지 못했습니다. 새로고침해 주세요.';
      } else if (!response?.loaded) {
        ui.hidden.textContent = '—';
        ui.page.textContent = '필터 초기화 중…';
      } else {
        ui.hidden.textContent = String(response.listHidden);
        const visible = response.listDetected - response.listHidden;
        const extra = response.extraHidden > 0 ? ' · 추천·광고 ' + response.extraHidden + '개 숨김' : '';
        ui.page.textContent = response.enabled
          ? (response.detected ? '현재 목록 ' + visible + '/' + response.listDetected + '개 표시' + extra : '감지된 채용공고가 없습니다.')
          : '필터가 꺼져 있어 모든 공고가 표시됩니다.';
      }
    } catch {
      if (request !== statusRequest) return;
      ui.hidden.textContent = '—';
      ui.page.textContent = '사람인 채용 검색 페이지에서 확인할 수 있습니다.';
    }
  }

  async function save(next, success) {
    if (!ready || busy) return false;
    busy = true;
    setControls();
    try {
      const checked = core.sanitizeState(next);
      await chrome.storage.local.set({ [core.STORAGE_KEY]: checked });
      state = checked;
      render();
      setNotice(success);
      // 저장 알림과 콘텐츠 스크립트의 처리가 반영될 시간을 둔다.
      setTimeout(refreshPageStatus, 120);
      return true;
    } catch {
      render();
      setNotice('설정을 저장하지 못했습니다. 다시 시도해 주세요.', true);
      return false;
    } finally {
      busy = false;
      setControls();
    }
  }

  async function removeCompany(name) {
    const key = core.normalizeName(name);
    await save({
      ...state,
      companies: state.companies.filter(item => core.normalizeName(item) !== key)
    }, name + ' 제외가 해제되었습니다.');
  }

  ui.addForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const incoming = core.splitNames(ui.input.value);
    if (!incoming.length) {
      setNotice('기업명을 입력해 주세요.', true);
      ui.input.focus();
      return;
    }
    if (incoming.some(name => !core.normalizeName(name) || name.length > core.MAX_NAME_LENGTH)) {
      setNotice('기업명은 1~120자로 입력해 주세요.', true);
      return;
    }
    const combined = core.mergeNames(state.companies, incoming);
    if (!combined.added) {
      setNotice(state.companies.length >= core.MAX_COMPANIES ? '최대 1,000개까지 등록할 수 있습니다.' : '이미 등록된 기업입니다.', true);
      return;
    }
    if (await save({ ...state, companies: combined.companies }, combined.added + '개 기업을 등록했습니다.')) {
      ui.input.value = '';
      ui.input.focus();
    }
  });

  ui.enabled.addEventListener('change', async () => {
    const enabled = ui.enabled.checked;
    await save({ ...state, enabled }, enabled ? '필터를 켰습니다.' : '필터를 껐습니다.');
  });

  ui.search.addEventListener('input', renderList);

  ui.backup.addEventListener('click', () => {
    try {
      const payload = JSON.stringify({ version: 1, companies: state.companies }, null, 2);
      const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'saramin-company-filter-backup.json';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setNotice('백업 파일을 다운로드했습니다.');
    } catch {
      setNotice('백업 파일을 만들지 못했습니다.', true);
    }
  });

  ui.import.addEventListener('click', () => ui.importFile.click());
  ui.importFile.addEventListener('change', async () => {
    const file = ui.importFile.files[0];
    if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw new Error('1MB 이하의 백업 파일만 가져올 수 있습니다.');
      const incoming = core.parseBackup(await file.text());
      const combined = core.mergeNames(state.companies, incoming);
      if (!combined.added) {
        setNotice('새로 추가할 기업이 없습니다.');
        return;
      }
      await save({ ...state, companies: combined.companies }, combined.added + '개 기업을 기존 목록에 합쳤습니다.');
    } catch (error) {
      setNotice(error instanceof SyntaxError ? '올바른 JSON 파일이 아닙니다.' : (error.message || '백업을 읽지 못했습니다.'), true);
    } finally {
      ui.importFile.value = '';
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(core.STORAGE_KEY in changes)) return;
    storageGeneration++;
    state = core.sanitizeState(changes[core.STORAGE_KEY].newValue);
    render();
  });

  async function init() {
    try {
      const generation = storageGeneration;
      const data = await chrome.storage.local.get(core.STORAGE_KEY);
      if (generation === storageGeneration) state = core.sanitizeState(data[core.STORAGE_KEY]);
      ready = true;
      render();
    } catch {
      setNotice('저장된 기업 목록을 불러올 수 없습니다.', true);
    }
    await refreshPageStatus();
  }

  init();
  setInterval(refreshPageStatus, 1000);
})();
