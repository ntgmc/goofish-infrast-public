// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import type { OptimizeResult } from '../../lib/types'
import { prepareResult } from './formatters'
import ResultBoardV2 from './ResultBoardV2'
import ResultDetail from './ResultDetail'
import InventoryDepletionWarning from './InventoryDepletionWarning'

afterEach(cleanup)

function createResult(): OptimizeResult {
  return {
    author: 'test', title: '测试排班', description: '', buildingType: 243, planTimes: '3 班', raw_results: [],
    plans: [12, 6, 6].map((shift_hours, index) => ({
      name: `第${index + 1}班`, shift_hours,
      rooms: {
        trading: [{ operators: [`贸易${index + 1}`], level: 3, product: 'LMD', efficiency: 200 }],
        hire: [{ operators: [], level: 3 }],
        dormitory: [{ operators: ['宿舍干员'] }, { operators: ['宿舍干员2'] }],
      },
    })),
  }
}

function Board({ result }: { result: OptimizeResult }) {
  const [activePlan, onPlanChange] = useState(0)
  return <ResultBoardV2 prepared={prepareResult(result, result.schedule_mode === 'rotation', result.dormitory_rule === 'maa_pure_autofill', [
    { id: 'char_103_angel', name: '贸易1', own: true, elite: 2, rarity: 6 },
  ])} isRotationMode={result.schedule_mode === 'rotation'} activePlan={activePlan} onPlanChange={onPlanChange} />
}

describe('result board', () => {
  it('loads profession icons when requested', async () => {
    const result = createResult()
    result.plans[0].rooms.trading![0].operators = ['能天使']
    render(<ResultBoardV2 prepared={prepareResult(result, false, false, [
      { id: 'char_103_angel', name: '能天使', own: true, elite: 2, rarity: 6 },
    ])} isRotationMode={false} activePlan={0} onPlanChange={() => undefined} showProfession />)
    expect(await screen.findByAltText('狙击')).toHaveAttribute('src', '/operator-professions/SNIPER.png')
  })

  it('shows one shift with larger portraits, handles image failure and switches shifts', async () => {
    const user = userEvent.setup()
    const { container } = render(<Board result={createResult()} />)
    expect(screen.getAllByRole('tab')).toHaveLength(3)
    expect(screen.getByText('贸易1')).toBeInTheDocument()
    expect(screen.queryByText('贸易2')).not.toBeInTheDocument()
    expect(container.querySelector('img[src^="/webp96/"]')).toHaveAttribute('width', '72')
    expect(container.querySelector('img[src="/assets/products/GOLD.webp"]')).toHaveAttribute('width', '20')
    fireEvent.error(container.querySelector('img[src^="/webp96/"]')!)
    expect(container.querySelector('img[src^="/webp96/"]')).toBeNull()
    expect(screen.getByText('贸易1')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /第2班.*6h/ }))
    expect(screen.getByText('贸易2')).toBeInTheDocument()
    expect(screen.queryByText('贸易1')).not.toBeInTheDocument()
  })

  it('supports arrow, Home and End keys and labels the current shift panel', async () => {
    const user = userEvent.setup()
    render(<Board result={createResult()} />)
    const tabs = screen.getAllByRole('tab')
    tabs[0].focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[1]).toHaveFocus()
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', tabs[1].id)
    expect(screen.getByText('贸易2')).toBeInTheDocument()
    await user.keyboard('{Home}{ArrowLeft}')
    expect(tabs[2]).toHaveFocus()
    expect(screen.getByText('贸易3')).toBeInTheDocument()
    await user.keyboard('{ArrowRight}')
    expect(tabs[0]).toHaveFocus()
    await user.keyboard('{End}')
    expect(tabs[2]).toHaveFocus()
    expect(tabs[0]).toHaveAttribute('tabindex', '-1')
  })

  it('shows empty rooms and only the current shift Fiammetta target and drone assignment', async () => {
    const user = userEvent.setup()
    const result = createResult()
    result.plans[0].Fiammetta = { enable: true, target: '目标1', order: 'pre' }
    result.plans[1].Fiammetta = { enable: true, target: '目标2', order: 'pre' }
    result.plans[0].drones = { enable: true, room: 'trading', index: 1, order: 'pre', mode: 'auto' }
    render(<Board result={result} />)
    expect(screen.getByRole('heading', { name: /办公室.*Lv\.3/ })).toBeInTheDocument()
    expect(screen.getByText('本班暂无干员安排')).toBeInTheDocument()
    expect(screen.getByText('菲亚梅塔 → 目标1')).toBeInTheDocument()
    expect(screen.queryByText(/目标2/)).not.toBeInTheDocument()
    expect(screen.getByText('自动无人机')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /第2班/ }))
    expect(screen.getByText('菲亚梅塔 → 目标2')).toBeInTheDocument()
    expect(screen.queryByText(/目标1/)).not.toBeInTheDocument()
    expect(screen.queryByText('自动无人机')).not.toBeInTheDocument()
  })

  it.each(['maa_autofill', 'maa_pure_autofill', 'rotation', 'manual'] as const)('preserves dormitory behavior in %s mode', (mode) => {
    const result = createResult()
    if (mode === 'rotation') result.schedule_mode = mode
    else result.dormitory_rule = mode === 'manual' ? 'maa_pure_autofill' : mode
    if (mode === 'manual') result.schedule_source = 'manual'
    render(<Board result={result} />)
    if (mode === 'maa_autofill' || mode === 'manual') {
      expect(screen.getByText('宿舍干员')).toBeInTheDocument()
      expect(screen.getByText('宿舍干员2')).toBeInTheDocument()
    } else if (mode === 'maa_pure_autofill') {
      expect(screen.getAllByText('宿舍由 MAA 自动填满')).toHaveLength(1)
      expect(screen.queryByText('宿舍干员')).not.toBeInTheDocument()
    } else {
      expect(screen.queryByRole('heading', { name: /宿舍/ })).not.toBeInTheDocument()
      expect(screen.queryByText('宿舍干员')).not.toBeInTheDocument()
    }
  })

  it.each(['maa_autofill', 'maa_pure_autofill'] as const)('preserves recovery support and cross-station markers in %s', (mode) => {
    const result = createResult()
    result.dormitory_rule = mode
    result.plans[0].rooms.dormitory = [{
      operators: ['逻各斯', '乌尔比安'], cross_station_operators: ['逻各斯', '乌尔比安'],
      recovery_support_operators: ['逻各斯'], autofill: false,
    }]
    result.plans[0].rooms.hire = [{ operators: ['凯尔希·思衡托'], cross_station_operators: ['凯尔希·思衡托'] }]
    result.plans[0].rooms.processing = [{ operators: ['煌'], cross_station_operators: ['煌'] }]
    result.plans[0].rooms.trading = [{ operators: ['深巡', '能天使'], cross_station_operators: ['深巡'] }]
    render(<Board result={result} />)
    expect(screen.getAllByRole('img', { name: '跨站联动' })).toHaveLength(5)
    for (const name of ['凯尔希·思衡托', '煌', '逻各斯', '乌尔比安', '深巡']) {
      const tile = screen.getByText(name, { selector: 'span' }).closest('[data-operator-name]')!
      expect(within(tile as HTMLElement).getByRole('img', { name: '跨站联动' }))
        .toHaveAttribute('title', '与其他房间的干员配合生效，换班时请一并保留配套安排')
    }
    const support = screen.getByRole('img', { name: '恢复支援' })
    expect(support).toHaveAttribute('src', '/building-skills/bskill_dorm_all&one1.png')
    expect(support).toHaveAttribute('title', '专门进驻宿舍，加速同宿舍干员恢复心情')
    expect(screen.queryByText('宿舍由 MAA 自动填满')).not.toBeInTheDocument()
  })

  it('falls back to the first shift for shorter results and handles empty results', async () => {
    const user = userEvent.setup()
    const view = render(<Board result={createResult()} />)
    await user.click(screen.getByRole('tab', { name: /第3班/ }))
    const shorter = createResult()
    shorter.plans = shorter.plans.slice(0, 1)
    shorter.plans[0].name = ' '
    view.rerender(<Board result={shorter} />)
    expect(screen.getByRole('tab', { name: /第 1 班.*12h/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('贸易1')).toBeInTheDocument()
    view.rerender(<Board result={{ ...shorter, plans: [] }} />)
    expect(screen.queryByRole('tab')).not.toBeInTheDocument()
    expect(screen.getByText('暂无可展示的排班总览。')).toBeInTheDocument()
  })
})

it.each(['maa', 'rotation'] as const)('keeps product icons and labels together in %s details', (mode) => {
  const result = createResult()
  result.schedule_mode = mode
  result.plans = result.plans.slice(0, 2)
  result.plans[1].rooms.trading[0].product = 'Orundum'
  const { container } = render(<ResultDetail isRotationMode={mode === 'rotation'} prepared={prepareResult(result, mode === 'rotation', false, [])} />)
  expect(container.querySelectorAll('img[src^="/assets/products/"]')).toHaveLength(mode === 'maa' ? 4 : 2)
  expect(container.querySelector('img[src="/assets/products/GOLD.webp"]')).toBeInTheDocument()
  expect(container.querySelector('img[src="/assets/products/DIAMOND_SHD.webp"]')).toBeInTheDocument()
  expect(screen.getAllByText(mode === 'maa' ? '龙门币' : '龙门币 / 合成玉').length).toBeGreaterThan(0)
})

describe('inventory depletion warnings', () => {
  it('warns immediately for exhausted stock', () => {
    render(<InventoryDepletionWarning result={{ ...createResult(), inventory_warnings: [{ product: 'Pure Gold', days_remaining: 0 }] }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('赤金库存已耗尽')
    expect(screen.getByRole('alert')).toHaveTextContent('请补充库存或调整生产配置')
  })

  it.each([0.5, 7])('warns for saved results with stock running out in %s days', (days) => {
    render(<InventoryDepletionWarning result={{ ...createResult(), intermediate_depletion: [
      { product: 'Pure Gold', stock: days * 40, net_per_day: -40, days_remaining: days },
    ] }} />)
    expect(screen.getByRole('alert')).toHaveTextContent(days < 1 ? '赤金库存不足一天用量' : '赤金库存预计 7 天后耗尽')
  })

  it.each([
    { net_per_day: -40, days_remaining: 8 }, { net_per_day: 0, days_remaining: 0 }, { net_per_day: 40, days_remaining: null },
  ])('omits warnings when consumption is sustainable or stock is sufficient: %j', (balance) => {
    render(<InventoryDepletionWarning result={{ ...createResult(), intermediate_depletion: [
      { product: 'Pure Gold', stock: 320, ...balance },
    ] }} />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
