import assert from 'node:assert/strict'
import test from 'node:test'
import { renderPrice, tableCell } from './product-catalog-lib.mjs'
import catalog from '../product/catalog.json' with { type: 'json' }

test('keeps retired schedule pricing out of the current offers', () => {
  const page = renderPrice(catalog)
  assert.match(page, /已退役的按次排班/)
  assert.ok(page.includes(catalog.policies.metered_billing.pricing_version))
  assert.doesNotMatch(page.split('## 已退役')[0], /积分单次|积分\/成功/)
  assert.doesNotMatch(page, /可购买.*积分场景对比包/)
})

test('escapes Markdown table control characters without interpreting inline code', () => {
  assert.equal(tableCell('A | B\\C\r\n`code`'), 'A \\| B\\\\C<br>`code`')
})
