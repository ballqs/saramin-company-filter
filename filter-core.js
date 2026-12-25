/* 공통 설정 및 필터 로직. 외부 의존성 없음. */
(function (root, factory) {
  const core = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = core;
  } else {
    root.SaraminFilterCore = core;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_KEY = 'saraminCompanyFilter';
  const DEFAULT_STATE = Object.freeze({ enabled: true, companies: [] });
  const HIDDEN_ATTR = 'data-saramin-local-filter-hidden';
  const MAX_COMPANIES = 1000;
  const MAX_NAME_LENGTH = 120;

  function normalizeName(value) {
    if (typeof value !== 'string') return '';
    // 브라우저가 표시하는 공백과 회사명 앞뒤의 법인 표기만 정리한다.
    // 내부 공백, 영문 대소문자 및 다른 글자는 유지하며, 비교는 정확히 일치(===).
    const name = cleanName(value.normalize('NFC').replace(/[\u200b-\u200d\ufeff]/gu, ''));
    const legalPrefix = /^(?:㈜|㈲|[（(]\s*[주유]\s*[)）]|주식회사|유한책임회사|유한회사)\s*/u;
    const legalSuffix = /\s*(?:㈜|㈲|[（(]\s*[주유]\s*[)）]|주식회사|유한책임회사|유한회사)$/u;
    return name.replace(legalPrefix, '').replace(legalSuffix, '').trim();
  }

  function cleanName(value) {
    return typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ') : '';
  }

  function uniqueNames(values) {
    const seen = new Set();
    const result = [];
    if (!Array.isArray(values)) return result;
    for (const value of values) {
      const name = cleanName(value);
      const key = normalizeName(name);
      if (!key || name.length > MAX_NAME_LENGTH || seen.has(key)) continue;
      seen.add(key);
      result.push(name);
      if (result.length === MAX_COMPANIES) break;
    }
    return result;
  }

  function sanitizeState(value) {
    return {
      enabled: value?.enabled !== false,
      companies: uniqueNames(value?.companies)
    };
  }

  function splitNames(value) {
    return typeof value === 'string' ? value.split(/[,，\r\n]+/u).map(cleanName).filter(Boolean) : [];
  }

  function mergeNames(existing, incoming) {
    const current = uniqueNames(existing);
    const candidates = uniqueNames(incoming);
    const merged = uniqueNames([...current, ...candidates]);
    return { companies: merged, added: merged.length - current.length };
  }

  function matchCompany(company, blocked) {
    const normalized = normalizeName(company);
    return !!normalized && blocked.has(normalized);
  }

  // 2026-12-25 확인한 사람인 PC 채용정보 및 통합검색 DOM.
  // 확실한 기업명 요소가 없으면 숨기지 않는다.
  const CARD_RULES = [
    {
      kind: 'list',
      card: '#default_list_wrap .list_item[id^="rec-"]',
      company: '.company_nm .str_tit'
    },
    {
      kind: 'list',
      card: '#recruit_info_list .item_recruit, .recruit_info_list .item_recruit',
      company: '.area_corp .corp_name'
    },
    {
      kind: 'extra',
      card: 'li[id^="grand_link_"], li[id^="premium_link_"], li[id^="focus_link_"]',
      company: '.corp',
      logo: '.logo img[alt]'
    },
    {
      kind: 'extra',
      card: '.swiper-slide.item',
      company: 'a[href*="/zf_user/jobs/relay/view"] .corp'
    },
    {
      kind: 'extra',
      card: '[id^="keyword_tab_panel"] li.swiper-slide',
      company: '.list_curation_slide .company_name'
    }
  ];

  function findCompany(card, rule) {
    const element = card.querySelector(rule.company);
    const text = cleanName(element?.textContent);
    if (text) return text;
    if (rule.logo) {
      const alt = cleanName(card.querySelector(rule.logo)?.getAttribute('alt'));
      // 회사 로고가 없고 일반 대체 이미지인 경우 오탐 방지.
      if (alt && !/^(?:logo|상품 랜덤 이미지|회사 로고|기업 로고)$/iu.test(alt)) {
        return alt;
      }
    }
    return '';
  }

  function collectCards(doc) {
    const cards = new Map();
    for (const rule of CARD_RULES) {
      for (const card of doc.querySelectorAll(rule.card)) {
        if (cards.has(card)) continue;
        const company = findCompany(card, rule);
        if (company) cards.set(card, { company, kind: rule.kind });
      }
    }
    return cards;
  }

  function applyFilter(doc, rawState) {
    const state = sanitizeState(rawState);
    const blocked = new Set(state.companies.map(normalizeName));
    const cards = collectCards(doc);
    let hidden = 0;
    let listDetected = 0;
    let listHidden = 0;

    for (const [card, { company, kind }] of cards) {
      if (kind === 'list') listDetected++;
      const shouldHide = state.enabled && matchCompany(company, blocked);
      if (shouldHide) {
        if (!card.hasAttribute(HIDDEN_ATTR)) card.setAttribute(HIDDEN_ATTR, '');
        hidden++;
        if (kind === 'list') listHidden++;
      } else if (card.hasAttribute(HIDDEN_ATTR)) {
        card.removeAttribute(HIDDEN_ATTR);
      }
    }

    // AJAX로 카드가 재활용되거나 식별 요소가 사라질 때는 안전하게 다시 노출.
    for (const card of doc.querySelectorAll('[' + HIDDEN_ATTR + ']')) {
      if (!cards.has(card)) card.removeAttribute(HIDDEN_ATTR);
    }
    return { detected: cards.size, hidden, listDetected, listHidden, extraHidden: hidden - listHidden };
  }

  function parseBackup(raw) {
    const value = JSON.parse(raw);
    const names = Array.isArray(value) ? value : value?.companies;
    if (!Array.isArray(names) || names.length > MAX_COMPANIES ||
        names.some(name => typeof name !== 'string' || !normalizeName(name) ||
          cleanName(name).length > MAX_NAME_LENGTH)) {
      throw new Error('올바른 기업 목록 JSON 파일이 아닙니다.');
    }
    return uniqueNames(names);
  }

  return {
    STORAGE_KEY,
    DEFAULT_STATE,
    HIDDEN_ATTR,
    MAX_COMPANIES,
    MAX_NAME_LENGTH,
    normalizeName,
    cleanName,
    uniqueNames,
    sanitizeState,
    splitNames,
    mergeNames,
    matchCompany,
    CARD_RULES,
    collectCards,
    applyFilter,
    parseBackup
  };
});
