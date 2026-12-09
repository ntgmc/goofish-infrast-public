// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OptimizeResult } from '../../lib/types'
import ManualScheduleEditor from './ManualScheduleEditor'
import OperatorSkillPreview from './OperatorSkillPreview'

afterEach(() => { cleanup(); localStorage.clear() })

function createResult(): OptimizeResult {
  return {
    author: 'test', title: '测试排班', description: '', buildingType: 243, planTimes: '3 班', raw_results: [],
    plans: [12, 6, 6].map((shift_hours, index) => ({
      name: `第${index + 1}班`, shift_hours,
      rooms: { trading: [{ operators: [`贸易${index + 1}`], level: 3, product: 'LMD', efficiency: 200 }] },
    })),
  }
}

describe('manual schedule interaction and recovery', () => {
  it('uses unlocked skill upgrades for candidate effects and facility filtering while preserving locked assignments', async () => {
    const user = userEvent.setup()
    const result = createResult()
    result.plans[0].rooms.trading[0].operators = ['能天使', '德克萨斯']
    result.plans[0].Fiammetta = { enable: true, target: '德克萨斯', order: 'pre' }
    const operators = [
      { id: 'char_103_angel', name: '能天使', elite: 0, level: 40 },
      { id: 'char_102_texas', name: '德克萨斯', elite: 2, level: 90 },
      { id: 'char_002_amiya', name: '阿米娅', elite: 2, level: 80 },
      { id: 'char_285_medic2', name: 'Lancet-2', elite: 0, level: 20 },
      { id: 'char_151_myrtle', name: '桃金娘', elite: 2, level: 80 },
    ].map((operator) => ({ ...operator, own: true, rarity: 6 }))
    const props = { source: result, operators, profileId: 'skills' }
    const view = render(<ManualScheduleEditor {...props} />, { wrapper: OperatorSkillPreview })
    const editor = within(await screen.findByRole('region', { name: '手动调整排班' }))
    await user.hover(editor.getByRole('button', { name: /编辑 贸易站.*能天使/ }).querySelector('[data-operator-name]')!)
    const preview = await screen.findByRole('tooltip')
    expect(within(preview).getByText('企鹅物流·α')).toBeInTheDocument()
    expect(within(preview).getByText(/订单获取效率\+20%/)).toBeInTheDocument()
    expect(within(preview).getByText(/未解锁/)).toBeInTheDocument()
    await user.click(editor.getByRole('button', { name: /编辑 贸易站.*空位 3/ }))
    const dialog = within(screen.getByRole('dialog'))
    const grid = within(dialog.getByLabelText('选择进驻干员'))
    const candidate = await grid.findByRole('button', { name: '能天使' })
    expect(within(candidate).getByRole('img', { name: '企鹅物流·α' })).toBeInTheDocument()
    expect(within(candidate).getByText(/订单获取效率\+20%/)).toBeInTheDocument()
    expect(grid.queryByRole('button', { name: '德克萨斯' })).not.toBeInTheDocument()
    expect(grid.queryByRole('button', { name: '阿米娅' })).not.toBeInTheDocument()
    view.rerender(<ManualScheduleEditor {...props} operators={operators.map((operator) => operator.name === '能天使' ? { ...operator, elite: 2 } : operator)} />)
    expect(await within(candidate).findByRole('img', { name: '物流专家' })).toBeInTheDocument()
    expect(within(candidate).getByText(/订单获取效率\+35%/)).toBeInTheDocument()
    expect(within(candidate).queryByRole('img', { name: '企鹅物流·α' })).not.toBeInTheDocument()
    act(() => candidate.focus())
    fireEvent.pointerOut(candidate, { relatedTarget: document.body, pointerType: 'mouse' })
    expect(within(await screen.findByRole('tooltip')).getByText('物流专家')).toBeInTheDocument()
    expect(candidate).toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id)
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.selectOptions(dialog.getByRole('combobox', { name: '技能适用设施' }), 'dormitory')
    expect(await grid.findByRole('button', { name: '阿米娅' })).toBeInTheDocument()
    expect(grid.queryByRole('button', { name: 'Lancet-2' })).not.toBeInTheDocument()
    await user.selectOptions(dialog.getByRole('combobox', { name: '技能适用设施' }), '')
    expect(await grid.findByRole('button', { name: 'Lancet-2' })).toBeInTheDocument()
    await user.click(grid.getByRole('button', { name: '阿米娅' }))
    await user.click(dialog.getByRole('button', { name: '完成' }))
    await user.click(editor.getByRole('button', { name: '保存本地草稿' }))
    expect(JSON.parse(localStorage.getItem('manual-schedule:skills')!).plans[0].rooms.trading[0]).toEqual(['能天使', '德克萨斯', '阿米娅'])
    expect(result.plans[0].rooms.trading[0].operators).toEqual(['能天使', '德克萨斯'])
  })

  it('keeps later candidates reachable by keyboard, scrolling and search and saves their assignment', async () => {
    const user = userEvent.setup()
    const result = createResult()
    const operators = Array.from({ length: 70 }, (_, index) => ({
      id: `candidate-${index}`, name: index === 69 ? '阿米娅' : `候选${index + 1}`, own: true, elite: 2, rarity: 6,
    }))
    render(<ManualScheduleEditor source={result} operators={operators} profileId="large-picker" />)
    const editor = within(await screen.findByRole('region', { name: '手动调整排班' }))
    await user.click(editor.getByRole('button', { name: /编辑 贸易站.*空位 2/ }))
    const dialog = within(screen.getByRole('dialog'))
    const grid = dialog.getByLabelText('选择进驻干员')
    await user.selectOptions(dialog.getByRole('combobox', { name: '技能适用设施' }), '')
    const visible = within(grid).getAllByRole('button')
    const lastVisible = visible[visible.length - 1]
    act(() => lastVisible.focus())
    await user.tab()
    expect(document.activeElement).not.toBe(lastVisible)
    expect(grid).toContainElement(document.activeElement as HTMLElement)
    fireEvent.scroll(grid)
    await user.click(within(grid).getByRole('button', { name: '阿米娅' }))
    await user.type(dialog.getByRole('searchbox'), 'amy')
    await waitFor(() => expect(within(grid).queryByRole('button', { name: '候选1' })).not.toBeInTheDocument())
    expect(within(grid).getByRole('button', { name: '阿米娅' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(dialog.getByRole('button', { name: '完成' }))
    await user.click(editor.getByRole('button', { name: '保存本地草稿' }))
    expect(JSON.parse(localStorage.getItem('manual-schedule:large-picker')!).plans[0].rooms.trading[0]).toEqual(['贸易1', '阿米娅', ''])
    expect(result.plans[0].rooms.trading[0].operators).toEqual(['贸易1'])
  })

  it('debounces the latest pinyin query and waits for Chinese composition to finish', async () => {
    const user = userEvent.setup()
    const operators = ['能天使', '阿米娅', '德克萨斯'].map((name) => ({ id: name, name, own: true, elite: 2, rarity: 6 }))
    render(<ManualScheduleEditor source={createResult()} operators={operators} profileId="search-profile" />)
    const editor = await screen.findByRole('region', { name: '手动调整排班' })
    await user.click(within(editor).getByRole('button', { name: /编辑 贸易站.*空位 2/ }))
    const dialog = within(screen.getByRole('dialog'))
    const input = dialog.getByRole('searchbox')
    await user.selectOptions(dialog.getByRole('combobox', { name: '技能适用设施' }), '')
    vi.useFakeTimers()
    try {
      fireEvent.change(input, { target: { value: 'n' } })
      act(() => { vi.advanceTimersByTime(150) })
      fireEvent.change(input, { target: { value: 'nts' } })
      act(() => { vi.advanceTimersByTime(150) })
      expect(dialog.getByRole('button', { name: '阿米娅' })).toBeInTheDocument()
      act(() => { vi.advanceTimersByTime(50) })
      expect(dialog.getByRole('button', { name: '能天使' })).toBeInTheDocument()
      expect(dialog.queryByRole('button', { name: '阿米娅' })).not.toBeInTheDocument()
      fireEvent.change(input, { target: { value: 'AMiY' } })
      act(() => { vi.advanceTimersByTime(200) })
      expect(dialog.getByRole('button', { name: '阿米娅' })).toBeInTheDocument()
      expect(dialog.queryByRole('button', { name: '能天使' })).not.toBeInTheDocument()
      fireEvent.compositionStart(input)
      fireEvent.change(input, { target: { value: '能天' } })
      act(() => { vi.advanceTimersByTime(300) })
      expect(dialog.getByRole('button', { name: '阿米娅' })).toBeInTheDocument()
      fireEvent.compositionEnd(input)
      act(() => { vi.advanceTimersByTime(200) })
      expect(dialog.getByRole('button', { name: '能天使' })).toBeInTheDocument()
      expect(dialog.queryByRole('button', { name: '阿米娅' })).not.toBeInTheDocument()
    } finally { vi.useRealTimers() }
  })

  it('locks targets, edits and restores a separate draft without changing the source', async () => {
    const user = userEvent.setup()
    const result = createResult()
    result.plans[0].Fiammetta = { enable: true, target: '贸易1', order: 'pre' }
    result.plans[0].drones = { enable: true, room: 'trading', index: 1, order: 'pre' }
    const operators = ['贸易1', '贸易2', '贸易3', '新干员'].map((name) => ({ id: name, name, own: true, elite: 2, rarity: 6 }))
    const view = render(<ManualScheduleEditor source={result} operators={operators} profileId="manual-profile" />)
    const editor = within(await screen.findByRole('region', { name: '手动调整排班' }))
    expect(editor.getByText(/修改干员或无人机目标/)).toBeInTheDocument()
    expect(editor.queryByText('200.0%')).not.toBeInTheDocument()
    await user.click(editor.getByRole('button', { name: /编辑 贸易站.*空位 3/ }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('button', { name: '贸易1' })).toBeDisabled()
    expect(dialog.getByRole('button', { name: '贸易1' }).querySelector('img')).not.toBeNull()
    expect(dialog.getByRole('button', { name: '空位 3' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(dialog.getByRole('button', { name: '新干员' }))
    await user.click(dialog.getByRole('button', { name: '完成' }))
    expect(editor.getByText('新干员')).toBeInTheDocument()
    await user.click(editor.getByRole('button', { name: /编辑 贸易站.*新干员/ }))
    const reopened = within(screen.getByRole('dialog'))
    expect(reopened.getAllByRole('button', { name: '新干员' })[0]).toHaveAttribute('aria-pressed', 'true')
    await user.click(reopened.getByRole('button', { name: '完成' }))
    await user.click(editor.getByRole('button', { name: '保存本地草稿' }))
    expect(JSON.parse(localStorage.getItem('manual-schedule:manual-profile')!).plans[0].rooms.trading[0]).toEqual(['贸易1', '', '新干员'])
    expect(result.plans[0].rooms.trading[0].operators).toEqual(['贸易1'])
    view.unmount()
    render(<ManualScheduleEditor source={result} operators={operators} profileId="manual-profile" />)
    const restored = within(await screen.findByRole('region', { name: '手动调整排班' }))
    await user.click(restored.getByRole('button', { name: '恢复已保存草稿' }))
    expect(restored.getByText('新干员')).toBeInTheDocument()
  })
})
