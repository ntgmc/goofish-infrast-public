import { afterEach, expect, it, vi } from 'vitest'
import { importSklandOperatorsByCred, SklandClient } from './skland-client'

afterEach(() => vi.unstubAllGlobals())

it('keeps a 1902 verification warning on the affected UID during concurrent inventory imports', async () => {
  const requests: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/auth/refresh')) return Response.json({ code: 0, message: 'OK', data: { token: 'fixture' } })
    const cred = new Headers(init.headers).get('cred')!
    requests.push(cred)
    if (cred === 'first') return Response.json({ code: 1902, message: '需要验证' })
    return Response.json({ code: 0, message: 'OK', data: { items: {} } })
  })
  const game = { data: { chars: [{ charId: 'char_002_amiya', evolvePhase: 2 }], charInfoMap: { char_002_amiya: { name: '阿米娅', rarity: 4 } } } }
  const [first, second, third] = await Promise.all(['first', 'second', 'third'].map((cred, index) => {
    const uid = `uid-${index}`
    return importSklandOperatorsByCred(cred, { uid, region: 'local', includeInventory: true,
      binding: { uid, nickname: 'Fixture', channel_name: '官服' },
      snapshot: { game, inventory: { items: [{ id: '3003', count: index + 1 }] }, fetchedAt: new Date().toISOString() } })
  }))
  expect(first.inventoryWarning).toContain('账号需要验证')
  expect(second.inventoryWarning).toBeUndefined()
  expect(third.inventoryWarning).toBeUndefined()
  expect(second.intermediateInventory?.['Pure Gold']).toBe(2)
  expect(third.intermediateInventory?.['Pure Gold']).toBe(3)
  expect(requests).toEqual(['first', 'second'])
})

it.each(['success', 'recovered', 'denied', 'verification', 'unavailable'])('shares public data without sharing authorization failures (%s)', async (mode) => {
  const requests: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const cred = new Headers(init.headers).get('cred')!
    if (url.endsWith('/auth/refresh')) return Response.json({ code: 0, message: 'OK', data: { token: 'fixture' } })
    requests.push(cred)
    if (mode === 'unavailable') return new Response(null, { status: 503 })
    if (mode === 'verification') return Response.json({ code: 1902, message: '需要验证' })
    if (mode === 'denied' || mode === 'recovered' && cred === 'first') return new Response(null, { status: 401 })
    return Response.json({ code: 0, message: 'OK', data: { items: {} } })
  })
  const results = await Promise.allSettled(['first', 'second', 'third'].map((cred) => {
    const client = new SklandClient(cred, 'local')
    return client.getCultivateCharacter(mode)
  }))
  if (mode === 'unavailable') {
    for (const result of results) expect(result).toMatchObject({ status: 'rejected', reason: { code: 'request_failed' } })
  } else {
    const success = { status: 'fulfilled', value: { items: {} } }
    const rejected = { status: 'rejected', reason: { code: mode === 'verification' ? 'account_action_required' : 'credential_invalid' } }
    const bothRejected = mode === 'denied' || mode === 'verification'
    expect(results[0]).toMatchObject(mode === 'success' ? success : rejected)
    expect(results[1]).toMatchObject(bothRejected ? rejected : success)
    expect(results[2]).toMatchObject(bothRejected ? { status: 'rejected', reason: { code: 'request_failed' } } : success)
  }
  expect(requests).toEqual(mode === 'success' || mode === 'unavailable' ? ['first'] : ['first', 'second'])
})
