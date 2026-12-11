import { describe, expect, it } from 'vitest'
import { filterSearch, matchesSearch } from './search'

describe('shared search matching', () => {
  it.each([
    ['六星干员调用凭证', '调用', true],
    ['六星干员调用凭证', 'liuxing', true],
    ['六星干员调用凭证', 'GYDYPZ', true],
    ['六星干员调用凭证 可选银灰', '  lx  yh ', true],
    ['能天使', 'nengtianshi', true],
    ['能天使', 'nts', true],
    ['阿米娅', 'AMiY', true],
    ['重庆', 'chongqing', true],
    ['绿野', 'lv', true],
    ['PRTS 作业 main_1001', 'prts 作业 main_1001', true],
    ['干员4', 'ganyuan4', true],
    ['干员5', 'GY5', true],
    ['六星干员调用凭证·2026', 'liuxing2026', true],
    ['干员5', '5gy', false],
    ['库存\n升级', 'kucun 升级', true],
    ['任意文字', '   ', true],
    ['六星干员调用凭证', 'lx 不存在', false],
    ['doc@example.test ID_123', 'example.test id_123', true],
    ['普通档案', '%', false],
    ['普通档案', '_', false],
    ['普通档案', '\\', false],
    ['100% 完成_备份', '% _', true],
  ])('matches %j against %j: %s', (text, query, expected) => {
    expect(matchesSearch(text, query)).toBe(expected)
    expect(filterSearch([text], query, (value) => value)).toEqual(expected ? [text] : [])
  })

  it('returns an independent array without reading text for an empty query', () => {
    const items = [{ name: '银灰' }, { name: '能天使' }]
    const result = filterSearch(items, ' \n\t ', () => { throw new Error('empty search must not read text') })
    expect(result).toEqual(items)
    expect(result).not.toBe(items)
    result.reverse()
    expect(items.map((item) => item.name)).toEqual(['银灰', '能天使'])
  })

  it('preserves literal, whitespace and accent matching when pruning mixed queries', () => {
    const texts = ['干员4', '干员 4', '干员5', '六星·2 0 2 6', '六星2026', '六星20\u030126', 'PRTS main _ 1 0 0 1', 'PRTS main_1001', 'doc @ exámple . test', '100 % 完成 _ 备份', 'no - matching - operator', '普通档案', '']
    for (const query of ['ganyuan4', 'ganyuan5', 'liuxing2026', 'lx 2026', '2026', 'main_1001', 'prts main_1001', 'doc@example.test', 'exámple.test', '% _', 'no-matching-operator', '4gy', '20\u030126']) {
      expect(filterSearch(texts, query, (text) => text), query).toEqual(texts.filter((text) => matchesSearch(text, query)))
    }
  })

  it('preserves result order, object identity and mixed-query semantics when batching pinyin matches', () => {
    const items = ['干员4', '干员5', '六星干员调用凭证·2026', '重庆', '绿野', 'lüye', '普通档案', 'PRTS 作业 main_1001', '阿米娅', '能天使', 'doc@example.test ID_123']
      .map((name, index) => ({ name, id: index }))
    const original = [...items]
    for (const query of ['ganyuan4', 'GY5', '5gy', 'liuxing2026', 'lx 2026', 'lü', 'lǜ', 'chongqing', 'prts 作业 main_1001', 'no-matching-operator', 'ID_123', 'amiya', '', '   ']) {
      const expected = items.filter((item) => matchesSearch(item.name, query))
      const actual = filterSearch(items, query, (item) => item.name)
      expect(actual, query).toEqual(expected)
      actual.forEach((item, index) => expect(item).toBe(expected[index]))
    }
    expect(items).toEqual(original)
  })
})
