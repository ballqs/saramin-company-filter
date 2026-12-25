const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../filter-core.js');

function mockCard(company, ruleIndex, logo = '') {
  const rule = core.CARD_RULES[ruleIndex];
  const attrs = new Set();
  return {
    attrs,
    company,
    ruleIndex,
    querySelector(selector) {
      if (selector === rule.company && this.company !== null) return { textContent: this.company };
      if (selector === rule.logo && logo) return { getAttribute: () => logo };
      return null;
    },
    hasAttribute(attribute) { return attrs.has(attribute); },
    setAttribute(attribute) { attrs.add(attribute); },
    removeAttribute(attribute) { attrs.delete(attribute); }
  };
}

function mockDocument(initialCards) {
  const cards = initialCards;
  return {
    cards,
    documentElement: {},
    querySelectorAll(selector) {
      if (selector === '[' + core.HIDDEN_ATTR + ']') {
        return cards.filter(card => card.hasAttribute(core.HIDDEN_ATTR));
      }
      const index = core.CARD_RULES.findIndex(rule => rule.card === selector);
      return cards.filter(card => card.ruleIndex === index);
    }
  };
}

test('정규화: 법인 표기와 외부 공백만 정리한다', () => {
  for (const name of ['㈜가상테크', ' (주) 가상테크 ', '가상테크 주식회사', '주식회사 가상테크', '가상테크（주）', '( 주 )가상테크']) {
    assert.equal(core.normalizeName(name), '가상테크');
  }
  assert.equal(core.normalizeName('ABC (주)'), 'ABC');
  assert.equal(core.normalizeName('가상 테크'), '가상 테크');
  assert.equal(core.normalizeName('abc'), 'abc');
  assert.equal(core.normalizeName('주식회사'), '');
});

test('등록 및 중복 방지: 쉼표와 줄바꿈 지원', () => {
  const values = core.splitNames('가상테크, (주)다른회사\n㈜가상테크，  새기업');
  const result = core.mergeNames([], values);
  assert.deepEqual(result.companies, ['가상테크', '(주)다른회사', '새기업']);
  assert.equal(result.added, 3);
  assert.equal(core.mergeNames(result.companies, ['주식회사 가상테크']).added, 0);
});

test('기업명만 완전 일치; 유사 기업 및 빈 값은 비대상', () => {
  const blocked = new Set(['가상테크']);
  assert.equal(core.matchCompany('가상테크 (주)', blocked), true);
  assert.equal(core.matchCompany('가상테크솔루션', blocked), false);
  assert.equal(core.matchCompany('다른 가상테크', blocked), false);
  assert.equal(core.matchCompany('', blocked), false);
  assert.equal(core.matchCompany('가상 테크', blocked), false);
  assert.equal(core.matchCompany('abc', new Set(['ABC'])), false);
});

test('다섯 가지 채용 카드 구조와 로고 대체 처리', () => {
  const rows = core.CARD_RULES.map((_, i) => mockCard('㈜가상테크', i));
  const logo = mockCard(null, 2, '가상테크');
  const other = mockCard('가상테크솔루션', 0);
  const unknown = mockCard(null, 2, '상품 랜덤 이미지');
  const doc = mockDocument([...rows, logo, other, unknown]);
  assert.deepEqual(core.applyFilter(doc, { enabled: true, companies: ['가상테크'] }), {
    detected: 7, hidden: 6, listDetected: 3, listHidden: 2, extraHidden: 4
  });
  assert.ok([...rows, logo].every(card => card.hasAttribute(core.HIDDEN_ATTR)));
  assert.equal(other.hasAttribute(core.HIDDEN_ATTR), false);
  assert.equal(unknown.hasAttribute(core.HIDDEN_ATTR), false);
});

test('활성화/비활성화, 삭제 및 카드 재활용 시 원상복원', () => {
  const card = mockCard('가상테크', 0);
  const doc = mockDocument([card]);
  core.applyFilter(doc, { enabled: true, companies: ['가상테크'] });
  assert.equal(card.hasAttribute(core.HIDDEN_ATTR), true);
  core.applyFilter(doc, { enabled: false, companies: ['가상테크'] });
  assert.equal(card.hasAttribute(core.HIDDEN_ATTR), false);
  core.applyFilter(doc, { enabled: true, companies: ['가상테크'] });
  core.applyFilter(doc, { enabled: true, companies: [] });
  assert.equal(card.hasAttribute(core.HIDDEN_ATTR), false);
  core.applyFilter(doc, { enabled: true, companies: ['가상테크'] });
  card.company = null;
  core.applyFilter(doc, { enabled: true, companies: ['가상테크'] });
  assert.equal(card.hasAttribute(core.HIDDEN_ATTR), false);
});

test('동적으로 추가된 공고도 다음 스캔에서 처리', () => {
  const doc = mockDocument([mockCard('다른회사', 0)]);
  assert.equal(core.applyFilter(doc, { companies: ['가상테크'] }).hidden, 0);
  doc.cards.push(mockCard('가상테크', 1));
  assert.equal(core.applyFilter(doc, { companies: ['가상테크'] }).hidden, 1);
});

test('백업 검사: 유효한 배열과 객체, 비정상·과대 입력 거절', () => {
  assert.deepEqual(core.parseBackup('{"version":1,"companies":["가상테크","㈜가상테크"]}'), ['가상테크']);
  assert.deepEqual(core.parseBackup('["가상테크"]'), ['가상테크']);
  for (const invalid of ['null', '{}', '[""]', '["주식회사"]', '[123]', '{"companies":"문자열"}', 'not json']) {
    assert.throws(() => core.parseBackup(invalid));
  }
  assert.throws(() => core.parseBackup(JSON.stringify(['a'.repeat(121)])));
  assert.equal(core.sanitizeState(null).enabled, true);
});

test('콘텐츠 스크립트: 저장소 변경/DOM 갱신 및 탭 상태 응답', async () => {
  const doc = mockDocument([mockCard('가상테크', 0), mockCard('타사', 1)]);
  let onStorageChange, onMessage, mutate;
  const context = vm.createContext({
    document: doc,
    SaraminFilterCore: core,
    setTimeout,
    MutationObserver: class {
      constructor(fn) { mutate = fn; }
      observe() {}
    },
    chrome: {
      storage: {
        local: { get: async () => ({ [core.STORAGE_KEY]: { companies: ['가상테크'] } }) },
        onChanged: { addListener(fn) { onStorageChange = fn; } }
      },
      runtime: {
        id: 'local-test',
        onMessage: { addListener(fn) { onMessage = fn; } }
      }
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../content.js'), 'utf8'), context);
  await new Promise(resolve => setTimeout(resolve, 85));
  assert.equal(doc.cards[0].hasAttribute(core.HIDDEN_ATTR), true);
  assert.equal(doc.cards[1].hasAttribute(core.HIDDEN_ATTR), false);
  doc.cards.push(mockCard('가상테크', 4));
  mutate();
  await new Promise(resolve => setTimeout(resolve, 85));
  assert.equal(doc.cards[2].hasAttribute(core.HIDDEN_ATTR), true);
  let response;
  onMessage({ type: 'SARAMIN_FILTER_STATUS' }, { id: 'local-test' }, value => { response = value; });
  assert.equal(response.detected, 3);
  assert.equal(response.hidden, 2);
  assert.equal(response.listDetected, 2);
  assert.equal(response.listHidden, 1);
  assert.equal(response.extraHidden, 1);
  onStorageChange({ [core.STORAGE_KEY]: { newValue: { enabled: false, companies: ['가상테크'] } } }, 'local');
  await new Promise(resolve => setTimeout(resolve, 85));
  assert.ok(doc.cards.every(card => !card.hasAttribute(core.HIDDEN_ATTR)));
  onStorageChange({ [core.STORAGE_KEY]: { newValue: { enabled: true, companies: ['타사'] } } }, 'local');
  await new Promise(resolve => setTimeout(resolve, 85));
  assert.equal(doc.cards[1].hasAttribute(core.HIDDEN_ATTR), true);
  assert.equal(doc.cards[0].hasAttribute(core.HIDDEN_ATTR), false);
});
