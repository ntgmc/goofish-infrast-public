import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { endfieldRoleSchema, type EndfieldRole } from '../../src/lib/skland-attendance'
import type { LicenseOperator } from '../../src/lib/types'
import { fetchSkland, getDefaultSklandRegion, resolveSklandBindingRegion, SklandConnectorError } from '../skland-transport'
import type { SklandRegion } from '../../shared/skland-region'

const APP_CODE = '4ca99fa6b56cc2ba'
const HYPERGRYPH_BASE = 'https://as.hypergryph.com'
const SKLAND_BASE = 'https://zonai.skland.com'
const SKLAND_USER_AGENT = 'Skland/1.21.0 (com.hypergryph.skland; build:102100065; iOS 17.6.0; ) Alamofire/5.7.1'

export type SklandClientErrorCode = 'credential_invalid' | 'credential_format_invalid' | 'request_failed' | 'account_action_required'
export type SklandClientPublicErrorCode =
  | 'skland_account_data_failed'
  | 'skland_player_data_failed'
  | 'skland_player_data_invalid'
  | 'skland_upstream_http_error'
  | 'skland_connector_unavailable'

export class SklandClientError extends Error {
  constructor(
    readonly code: SklandClientErrorCode,
    message: string,
    readonly httpStatus?: number,
    readonly publicCode?: SklandClientPublicErrorCode,
    readonly retryAfterMs?: number,
    readonly details: { kind?: 'timeout' | 'network' | 'response' | 'upstream'; upstreamCode?: number; stage?: 'refresh' } = {},
  ) {
    super(message)
    this.name = 'SklandClientError'
  }
}

export interface SklandBindingSummary {
  uid: string
  nickname: string
  channel_name: string
}

export interface SklandAccountOption extends SklandBindingSummary {
  is_default: boolean
}

export interface SklandImportSummary extends SklandBindingSummary {
  status: 'imported'
  operator_count: number
  imported_at: string
  intermediate_inventory?: IntermediateInventory
  inventory_synced: boolean
  config_saved: boolean
  inventory_warning?: string
  credential_verified_at?: string | null
  refresh_warning?: string
}

type IntermediateProduct = 'Originium Shard' | 'Pure Gold' | 'Orirock Cube'
export type IntermediateInventory = Record<IntermediateProduct, number> & { LMD?: number }

type SklandImportOptions = {
  region?: SklandRegion
  uid: string
  includeInventory?: boolean
  snapshot?: { game: unknown; inventory?: unknown; fetchedAt: string }
  binding?: SklandBindingSummary
}

type ApiEnvelope = {
  code?: number
  status?: number
  message?: string
  msg?: string
  data?: unknown
  timestamp?: number
}

export async function createHypergryphScan(region: SklandRegion = getDefaultSklandRegion()): Promise<{ scanId: string; scanUrl: string; expiresAt: string }> {
  const data = await fetchJson<ApiEnvelope>(`${HYPERGRYPH_BASE}/general/v1/gen_scan/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json;charset=utf-8' },
    body: JSON.stringify({ appCode: APP_CODE }),
  }, region)
  if (data.status !== 0 || data.msg !== 'OK' || !isRecord(data.data) || typeof data.data.scanId !== 'string') {
    throw new SklandClientError('request_failed', '生成鹰角扫码登录二维码失败，请稍后重试。')
  }
  const scanId = data.data.scanId
  return {
    scanId,
    scanUrl: `hypergryph://scan_login?scanId=${encodeURIComponent(scanId)}`,
    expiresAt: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
  }
}

export async function getScanCode(scanId: string, region: SklandRegion = getDefaultSklandRegion()): Promise<string | null> {
  const url = `${HYPERGRYPH_BASE}/general/v1/scan_status?scanId=${encodeURIComponent(scanId)}`
  const data = await fetchJson<ApiEnvelope>(url, { method: 'GET' }, region)
  if (data.status !== 0) return null
  if (!isRecord(data.data) || typeof data.data.scanCode !== 'string') return null
  return data.data.scanCode
}

export async function getHypergryphTokenByScanCode(scanCode: string, region: SklandRegion = getDefaultSklandRegion()): Promise<string> {
  const data = await fetchJson<ApiEnvelope>(`${HYPERGRYPH_BASE}/user/auth/v1/token_by_scan_code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json;charset=utf-8' },
    body: JSON.stringify({ scanCode }),
  }, region)
  if (data.status !== 0 || data.msg !== 'OK' || !isRecord(data.data) || typeof data.data.token !== 'string') {
    throw new SklandClientError('request_failed', '鹰角扫码授权已确认，但获取登录凭据失败，请重新扫码。')
  }
  return data.data.token
}

export async function getCredByHypergryphToken(token: string, region: SklandRegion = getDefaultSklandRegion()): Promise<string> {
  const oauth = await fetchJson<ApiEnvelope>(`${HYPERGRYPH_BASE}/user/oauth2/v2/grant`, {
    method: 'POST',
    headers: {
      'User-Agent': SKLAND_USER_AGENT,
      'Content-Type': 'application/json;charset=utf-8',
    },
    body: JSON.stringify({ appCode: APP_CODE, type: 0, token }),
  }, region)
  if (oauth.msg !== 'OK' || !isRecord(oauth.data) || typeof oauth.data.code !== 'string') {
    throw new SklandClientError('request_failed', '森空岛授权未完成，请重新扫码。')
  }

  const cred = await fetchJson<ApiEnvelope>(`${SKLAND_BASE}/api/v1/user/auth/generate_cred_by_code`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': SKLAND_USER_AGENT,
    },
    body: JSON.stringify({ kind: 1, code: oauth.data.code }),
  }, region)
  if (cred.message !== 'OK' || !isRecord(cred.data) || typeof cred.data.cred !== 'string') {
    throw new SklandClientError('request_failed', '森空岛凭据生成失败，请重新扫码。')
  }
  return cred.data.cred
}

export async function listSklandArknightsBindingsByCred(cred: string, region: SklandRegion = getDefaultSklandRegion()): Promise<SklandAccountOption[]> {
  return new SklandClient(cred, region).getArknightsBindings()
}

export async function importSklandOperatorsByCred(cred: string, options: SklandImportOptions): Promise<{
  binding: SklandBindingSummary
  operators: LicenseOperator[]
  importedAt: string
  intermediateInventory?: IntermediateInventory
  inventoryWarning?: string
  snapshot: { game: unknown; inventory?: unknown; fetchedAt: string }
}> {
  const selectedUid = stringValue(options.uid)
  if (!selectedUid) throw new Error('缺少要导入的森空岛 UID。')
  let live: SklandClient | undefined
  const client = () => live ??= new SklandClient(cred, options.region)
  const bindings = options.binding ? [options.binding] : await client().getArknightsBindings()
  const binding = bindings.find((candidate) => candidate.uid === selectedUid)
  if (!binding) throw new Error('所选账号已不在森空岛绑定列表中，请重新授权。')
  const playerInfo = options.snapshot ? options.snapshot.game : await client().getGamePlayerInfo(binding.uid)
  const operators = convertSklandCharactersToOperators(playerInfo)
  const inventoryResult = options.includeInventory
    ? await readIntermediateInventoryForImport(options.snapshot
      ? [sklandDefinitions(cred, options.region).getCultivateInfo(), options.snapshot.inventory]
      : [client().getCultivateInfo(), client().getCultivatePlayer(binding.uid)])
    : {}
  const importedAt = options.snapshot?.fetchedAt ?? new Date().toISOString()
  return {
    binding: { uid: binding.uid, nickname: binding.nickname, channel_name: binding.channel_name },
    operators,
    ...inventoryResult,
    importedAt,
    snapshot: { game: playerInfo, inventory: inventoryResult.inventory, fetchedAt: importedAt },
  }
}

async function readIntermediateInventoryForImport(
  inputs: [Promise<unknown>, unknown],
): Promise<{ intermediateInventory?: IntermediateInventory; inventoryWarning?: string; inventory?: unknown }> {
  try {
    const [calInfo, calPlayer] = await Promise.all(inputs)
    return { intermediateInventory: readSklandIntermediateInventory(calInfo, calPlayer), inventory: calPlayer }
  } catch (error) {
    if (error instanceof SklandClientError && (
      error.code === 'credential_invalid' ||
      error.code === 'credential_format_invalid'
    )) {
      throw error
    }
    const message = error instanceof Error ? error.message : '读取森空岛养成库存失败。'
    return { inventoryWarning: message || '读取森空岛养成库存失败。' }
  }
}

export function readSklandIntermediateInventory(calInfo: unknown, calPlayer: unknown): Required<IntermediateInventory> {
  const itemMeta = createItemMeta(unwrapDataRecord(calInfo).items)
  const playerItems = unwrapDataRecord(calPlayer).items
  if (!Array.isArray(playerItems)) throw new SklandClientError('request_failed', '森空岛养成库存为空或格式异常。')

  const inventory: Required<IntermediateInventory> = {
    'Originium Shard': 0,
    'Pure Gold': 0,
    'Orirock Cube': 0,
    LMD: 0,
  }
  for (const raw of playerItems) {
    if (!isRecord(raw)) continue
    const id = stringValue(raw.id ?? raw.itemId)
    const count = numberValue(raw.count ?? raw.have ?? raw.quantity) ?? 0
    if (!id || count <= 0) continue
    const meta = isRecord(itemMeta[id]) ? itemMeta[id] : {}
    const product = identifyIntermediateProduct(id, stringValue(meta.name ?? meta.itemName ?? raw.name ?? raw.itemName))
    if (!product) continue
    inventory[product] = roundInventoryCount((inventory[product] ?? 0) + count)
  }
  return inventory
}

function identifyIntermediateProduct(id: string, name: string): IntermediateProduct | 'LMD' | null {
  if (id === '4001') return 'LMD'
  if (id === '3003') return 'Pure Gold'
  if (id === '30012') return 'Orirock Cube'
  const normalized = name.replace(/\s+/g, '').toLowerCase()
  if (!normalized) return null
  if (normalized.includes('赤金') || normalized.includes('puregold')) return 'Pure Gold'
  if (normalized.includes('源石碎片') || normalized.includes('originiumshard')) return 'Originium Shard'
  if (normalized === '固源岩' || normalized === 'orirockcube') return 'Orirock Cube'
  if (normalized === '龙门币' || normalized === 'lmd') return 'LMD'
  return null
}

export function convertSklandCharactersToOperators(gamePlayerInfo: unknown): LicenseOperator[] {
  const chars = getNestedArray(gamePlayerInfo, ['data', 'chars'])
  const charInfoMap = getNestedRecord(gamePlayerInfo, ['data', 'charInfoMap'])
  if (!chars || chars.length === 0) {
    throw new SklandClientError(
      'request_failed',
      '森空岛返回的干员数据为空，请确认该角色已绑定明日方舟并可在森空岛查看角色资料。',
      undefined,
      'skland_player_data_invalid',
    )
  }

  const operators: LicenseOperator[] = []
  for (const raw of chars) {
    if (!isRecord(raw)) continue
    const id = stringValue(raw.charId ?? raw.id)
    if (!id || !id.startsWith('char_')) continue
    const meta = charInfoMap && isRecord(charInfoMap[id]) ? charInfoMap[id] : null
    const name = stringValue(raw.name ?? meta?.name)
    const elite = numberValue(raw.evolvePhase)
    const rarity = numberValue(meta?.rarity)
    if (!name || elite === null || rarity === null) continue
    operators.push({
      id,
      name,
      own: true,
      elite,
      level: numberValue(raw.level) ?? 0,
      potential: numberValue(raw.potentialRank) ?? 0,
      rarity,
    })
  }

  const uniqueOperators = dedupeSklandOperators(operators)
  if (uniqueOperators.length === 0) {
    throw new SklandClientError(
      'request_failed',
      '森空岛返回了该角色的数据，但未包含可识别的干员；请先在森空岛打开角色资料并确认数据已同步。',
      undefined,
      'skland_player_data_invalid',
    )
  }
  return uniqueOperators.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
}

export function encryptSklandCredential(cred: string): string {
  const keyConfig = getCredentialKeyring()[0]
  const iv = randomBytes(12)
  const key = createHash('sha256').update(keyConfig.secret).digest()
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(cred, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `SKLAND-V2:${keyConfig.id}:` + Buffer.concat([iv, tag, encrypted]).toString('base64')
}

export function decryptSklandCredential(encrypted: string): string {
  const keyring = getCredentialKeyring()
  const v2 = encrypted.match(/^SKLAND-V2:([A-Za-z0-9_-]{1,64}):(.+)$/)
  if (v2) {
    const keyConfig = keyring.find((candidate) => candidate.id === v2[1])
    if (!keyConfig) throw new SklandClientError('credential_format_invalid', '森空岛授权信息无法读取，请重新授权。')
    return decryptCredentialPayload(v2[2], keyConfig.secret)
  }

  const payload = encrypted.startsWith('SKLAND-V1:') ? encrypted.slice('SKLAND-V1:'.length) : ''
  if (!payload) throw new SklandClientError('credential_format_invalid', '森空岛授权信息无效，请重新授权。')
  for (const keyConfig of keyring) {
    try {
      return decryptCredentialPayload(payload, keyConfig.secret)
    } catch {
      // Try the previous key while the rotation window is open.
    }
  }
  throw new SklandClientError('credential_format_invalid', '森空岛授权信息无效，请重新授权。')
}

export function isSklandCredentialCurrent(encrypted: string): boolean {
  const active = getCredentialKeyring()[0]
  return encrypted.startsWith(`SKLAND-V2:${active.id}:`)
}

function decryptCredentialPayload(payload: string, secret: string): string {
  const raw = Buffer.from(payload, 'base64')
  if (raw.length <= 28) throw new SklandClientError('credential_format_invalid', '森空岛授权信息无效，请重新授权。')
  try {
    const iv = raw.subarray(0, 12)
    const tag = raw.subarray(12, 28)
    const encryptedBody = raw.subarray(28)
    const key = createHash('sha256').update(secret).digest()
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(encryptedBody), decipher.final()]).toString('utf8')
  } catch {
    throw new SklandClientError('credential_format_invalid', '森空岛授权信息无效，请重新授权。')
  }
}

export function ensureSklandCredentialSecret(): void {
  getCredentialKeyring()
}

export function generateSklandSign(token: string, path: string, queryOrBody: string, timestamp: string): string {
  const headerForSign = {
    platform: '1',
    timestamp,
    dId: '',
    vName: '1.21.0',
  }
  const source = path + queryOrBody + timestamp + JSON.stringify(headerForSign)
  const hmac = createHmac('sha256', token).update(source, 'utf8').digest('hex')
  // MD5 is mandated by the upstream signing protocol and only wraps an HMAC-SHA256 result.
  return createHash('md5').update(hmac, 'utf8').digest('hex') // nosemgrep: javascript.security.no-weak-cryptographic-hash
}

type PublicDataEntry = { expiresAt: number; retry: boolean; promise: Promise<unknown>; value?: unknown }
const publicData = new Map<string, PublicDataEntry>()

// Only completed public metadata may be reused without selecting a live route.
export function cachedSklandDefinition(region?: SklandRegion, key = 'info') {
  const regions: SklandRegion[] = region === 'hangzhou' ? ['hangzhou', 'guangzhou'] : region ? [region] : ['guangzhou', 'hangzhou', 'local']
  for (const candidate of regions) {
    const cached = publicData.get(`${candidate}:${key}`)
    if (cached && cached.expiresAt > Date.now() && cached.value !== undefined) return cached.value
  }
}

export function sklandDefinitions(cred: string, region?: SklandRegion) {
  let client: Promise<SklandClient> | undefined
  const live = () => client ??= resolveSklandBindingRegion(region).then(route => new SklandClient(cred, route))
  return {
    getCultivateInfo: async () => cachedSklandDefinition(region) ?? (await live()).getCultivateInfo(),
    getCultivateCharacter: async (id: string) => cachedSklandDefinition(region, `character:${id}`) ?? (await live()).getCultivateCharacter(id),
  }
}

async function readPublicSklandData(key: string, load: () => Promise<unknown>, retry = false): Promise<unknown> {
  const current = publicData.get(key)
  if (current && current.expiresAt > Date.now()) {
    try { return await current.promise } catch (error) {
      if (!(error instanceof SklandClientError) || !(error.code.startsWith('credential_') || error.code === 'account_action_required')) throw error
      // Only the requesting account can receive its authorization or verification error.
      if (retry || current.retry) throw new SklandClientError('request_failed', '森空岛通用数据暂时无法读取，请稍后重试。', 503)
      return readPublicSklandData(key, load, true)
    }
  }
  if (publicData.size >= 600) publicData.delete(publicData.keys().next().value!)
  const entry: PublicDataEntry = { expiresAt: Date.now() + 24 * 3600_000, retry, promise: load() }
  publicData.set(key, entry)
  void entry.promise.then(value => { entry.value = value }, () => { if (publicData.get(key) === entry) publicData.delete(key) })
  return entry.promise
}

export class SklandClient {
  private token = ''
  private timestamp = ''
  private tokenRequest: Promise<void> | null = null

  constructor(private readonly cred: string, readonly region: SklandRegion = getDefaultSklandRegion()) {}

  async getArknightsBindings(): Promise<SklandAccountOption[]> {
    const data = await this.getSigned<ApiEnvelope>('/api/v1/game/player/binding')
    if (isCredentialInvalidEnvelope(data)) {
      throw new SklandClientError('credential_invalid', '森空岛授权已失效，请重新授权。')
    }
    if (data.code !== 0 || data.message !== 'OK' || !isRecord(data.data) || !Array.isArray(data.data.list)) {
      throw new SklandClientError(
        'request_failed',
        '读取森空岛绑定角色失败，请确认森空岛内已绑定明日方舟角色后重试。',
        undefined,
        'skland_account_data_failed',
      )
    }
    const accounts: SklandAccountOption[] = []
    const seenUids = new Set<string>()
    for (const item of data.data.list) {
      if (!isRecord(item) || item.appCode !== 'arknights' || !Array.isArray(item.bindingList)) continue
      const bindings = item.bindingList.filter(isRecord)
      const defaultUid = stringValue(item.defaultUid)
      for (const binding of bindings) {
        const bindingUid = stringValue(binding.uid)
        const uid = bindingUid || (bindings.length === 1 ? defaultUid : '')
        if (!uid || seenUids.has(uid)) continue
        const nickname = stringValue(binding.nickName ?? binding.nickname ?? uid) || uid
        const channel = stringValue(binding.channelName).trim() || stringValue(binding.channel).trim()
        seenUids.add(uid)
        accounts.push({
          uid,
          nickname,
          channel_name: channel || '渠道待核实',
          is_default: uid === defaultUid,
        })
      }
    }
    if (accounts.length > 0) {
      return accounts
        .map((account, index) => ({ account, index }))
        .sort((left, right) => Number(right.account.is_default) - Number(left.account.is_default) || left.index - right.index)
        .map(({ account }) => account)
    }
    throw new SklandClientError(
      'request_failed',
      '森空岛账号未找到已绑定的明日方舟角色，请先在森空岛完成角色绑定。',
      undefined,
      'skland_account_data_failed',
    )
  }

  async getGamePlayerInfo(uid: string): Promise<unknown> {
    const query = `uid=${encodeURIComponent(uid)}`
    const data = await this.getSigned<ApiEnvelope>('/api/v1/game/player/info', query)
    if (isCredentialInvalidEnvelope(data)) {
      throw new SklandClientError('credential_invalid', '森空岛授权已失效，请重新授权。')
    }
    if (data.code !== 0 || data.message !== 'OK') {
      throw new SklandClientError(
        'request_failed',
        '森空岛未返回该角色的干员数据，请确认该角色可在森空岛正常查看后重试。',
        undefined,
        'skland_player_data_failed',
      )
    }
    return data
  }

  async getCultivateInfo(): Promise<unknown> {
    return readPublicSklandData(`${this.region}:info`, async () => {
      const data = await this.getSigned<ApiEnvelope>('/api/v1/game/cultivate/info')
      return getEnvelopeData(data, '读取森空岛养成通用数据失败，请稍后重试。')
    })
  }

  async getCultivatePlayer(uid: string): Promise<unknown> {
    const query = `uid=${encodeURIComponent(uid)}`
    const data = await this.getSigned<ApiEnvelope>('/api/v1/game/cultivate/player', query)
    return getEnvelopeData(data, '读取森空岛养成库存失败，请稍后重试。')
  }

  async getCultivateCharacter(characterId: string): Promise<unknown> {
    return readPublicSklandData(`${this.region}:character:${characterId}`, async () => {
      const query = `characterId=${encodeURIComponent(characterId)}`
      const data = await this.getSigned<ApiEnvelope>('/api/v1/game/cultivate/character', query)
      return getEnvelopeData(data, '读取森空岛干员养成材料失败，请稍后重试。')
    })
  }

  async getAttendance(uid: string): Promise<unknown> {
    return getEnvelopeData(await this.getSigned<ApiEnvelope>('/api/v1/game/attendance', `uid=${encodeURIComponent(uid)}&gameId=1`), '读取森空岛签到状态失败，请稍后重试。')
  }

  async attend(uid: string): Promise<unknown> {
    const data = await this.getSigned<ApiEnvelope>('/api/v1/game/attendance', JSON.stringify({ gameId: 1, uid }), 'POST')
    if (data.code !== 0 && /重复签到|已经?签到|签到过了/.test(String(data.message))) return { already: true }
    return getEnvelopeData(data, '森空岛签到失败，请稍后重试。')
  }

  async getEndfieldRoles(): Promise<EndfieldRole[]> {
    const data = getEnvelopeData(await this.getSigned<ApiEnvelope>('/api/v1/game/player/binding'), '读取终末地角色失败，请稍后重试。')
    const list = z.object({ list: z.array(z.object({ appCode: z.string(), bindingList: z.array(z.unknown()) })) }).safeParse(data)
    if (!list.success) throw new SklandClientError('request_failed', '终末地角色列表暂时无法确认，请稍后重试。')
    const roles = new Map<string, EndfieldRole>()
    for (const app of list.data.list.filter((entry) => entry.appCode === 'endfield')) {
      const parsed = z.array(z.object({ gameId: z.number().int().positive(), isDelete: z.boolean().optional(), roles: z.array(endfieldRoleSchema.omit({ gameId: true }).extend({ isBanned: z.boolean().optional() })) })).safeParse(app.bindingList)
      if (!parsed.success) throw new SklandClientError('request_failed', '终末地角色信息暂时无法确认，请稍后重试。')
      for (const binding of parsed.data) {
        if (binding.isDelete) continue
        for (const role of binding.roles) {
          if (!role.isBanned) roles.set(`${binding.gameId}:${role.roleId}:${role.serverId}`, { gameId: binding.gameId, roleId: role.roleId, serverId: role.serverId, nickname: role.nickname, serverName: role.serverName })
        }
      }
    }
    return [...roles.values()]
  }

  async getEndfieldAttendance(role: EndfieldRole): Promise<unknown> {
    return getEnvelopeData(await this.getSigned<ApiEnvelope>('/api/v1/game/endfield/attendance', '', 'GET', { 'sk-game-role': `${role.gameId}_${role.roleId}_${role.serverId}` }), '读取终末地签到状态失败，请稍后重试。')
  }

  async attendEndfield(role: EndfieldRole): Promise<unknown> {
    const data = await this.getSigned<ApiEnvelope>('/api/v1/game/endfield/attendance', '', 'POST', { 'sk-game-role': `${role.gameId}_${role.roleId}_${role.serverId}`, referer: 'https://game.skland.com/', origin: 'https://game.skland.com' })
    if (data.code !== 0 && /重复签到|已经?签到|签到过了/.test(String(data.message))) return { already: true }
    return getEnvelopeData(data, '终末地签到失败，请稍后重试。')
  }

  private async refreshToken(): Promise<void> {
    try {
      const timestamp = `${Math.floor(Date.now() / 1000)}`
      const sign = generateSklandSign('', '/api/v1/auth/refresh', '', timestamp)
      const data = await fetchSklandRefreshToken(timestamp, sign, this.cred, this.baseHeaders(timestamp, sign), this.region)
      const payload = getEnvelopeData(data, '森空岛暂时无法刷新登录状态，请稍后重试。')
      if (!isRecord(payload) || typeof payload.token !== 'string' || !payload.token.trim()) {
        throw new SklandClientError('request_failed', '森空岛登录状态响应异常，请稍后重试。', undefined, undefined, undefined, { kind: 'response' })
      }
      this.token = payload.token
      this.timestamp = stringValue(data.timestamp) || timestamp
    } catch (error) {
      if (error instanceof SklandClientError) error.details.stage = 'refresh'
      throw error
    }
  }

  private async getSigned<T>(path: string, query = '', method: 'GET' | 'POST' = 'GET', headers: Record<string, string> = {}): Promise<T> {
    if (!this.token) {
      this.tokenRequest ??= this.refreshToken().finally(() => { this.tokenRequest = null })
      await this.tokenRequest
    }
    const timestamp = this.timestamp || `${Math.floor(Date.now() / 1000)}`
    const sign = generateSklandSign(this.token, path, query, timestamp)
    const url = `${SKLAND_BASE}${path}${method === 'GET' && query ? `?${query}` : ''}`
    try {
      return await fetchJson<T>(url, {
        method,
        ...(method === 'POST' ? { body: query } : {}),
        headers: {
          ...this.baseHeaders(timestamp, sign),
          cred: this.cred,
          token: this.token,
          ...headers,
        },
      }, this.region)
    } catch (error) {
      if (error instanceof SklandClientError && (error.httpStatus === 401 || error.httpStatus === 403)) {
        throw new SklandClientError('credential_invalid', '森空岛授权已失效，请重新授权。', error.httpStatus, error.publicCode, error.retryAfterMs, error.details)
      }
      throw error
    }
  }

  private baseHeaders(timestamp: string, sign: string): Record<string, string> {
    return {
      'User-Agent': SKLAND_USER_AGENT,
      'Accept-Encoding': 'gzip',
      'Content-Type': 'application/json',
      platform: '1',
      'Accept-Language': 'zh-Hans-CN;q=1.0',
      dId: '',
      vName: '1.21.0',
      language: 'zh-hans-CN',
      sign,
      timestamp,
    }
  }
}

async function fetchSklandRefreshToken(
  timestamp: string,
  sign: string,
  cred: string,
  baseHeaders: Record<string, string>,
  region: SklandRegion,
): Promise<ApiEnvelope> {
  try {
    return await fetchJson<ApiEnvelope>(`${SKLAND_BASE}/api/v1/auth/refresh`, {
      method: 'GET',
      headers: {
        ...baseHeaders,
        cred,
        sign,
        timestamp,
      },
    }, region)
  } catch (error) {
    if (error instanceof SklandClientError && (error.httpStatus === 401 || error.httpStatus === 403)) {
      throw new SklandClientError('credential_invalid', '森空岛授权已失效，请重新授权。', error.httpStatus, error.publicCode, error.retryAfterMs, error.details)
    }
    throw error
  }
}

function readRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined
  const milliseconds = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(milliseconds) && milliseconds > 0 ? Math.min(milliseconds, 24 * 3600_000) : undefined
}

async function fetchJson<T>(url: string, init: RequestInit, region: SklandRegion): Promise<T> {
  const response = await fetchSkland(url, init, region).catch((error: unknown) => {
    if (error instanceof SklandConnectorError) {
      throw new SklandClientError('request_failed', error.message, 503, 'skland_connector_unavailable')
    }
    const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    if (timeout || error instanceof TypeError) {
      throw new SklandClientError('request_failed', timeout ? '连接森空岛超时，请稍后重试。' : '无法连接森空岛，请稍后重试。', undefined, undefined, undefined, { kind: timeout ? 'timeout' : 'network' })
    }
    throw error
  })
  let data: unknown = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (!response.ok) {
    throw new SklandClientError(
      'request_failed',
      `鹰角或森空岛接口返回 HTTP ${response.status}，请稍后重试。`,
      response.status,
      'skland_upstream_http_error',
      readRetryAfter(response.headers.get('Retry-After')),
    )
  }
  if (!isRecord(data)) throw new SklandClientError('request_failed', '鹰角或森空岛接口响应异常，请稍后重试。', undefined, undefined, undefined, { kind: 'response' })
  return data as T
}

interface SklandCredentialKey {
  id: string;
  secret: string;
}

function getCredentialKeyring(): SklandCredentialKey[] {
  const secret = process.env.SKLAND_CREDENTIAL_SECRET?.trim()
  if (!secret || secret.length < 16) {
    throw new Error('SKLAND_CREDENTIAL_SECRET 未配置或长度不足，无法保存森空岛绑定。')
  }
  const activeId = normalizeCredentialKeyId(process.env.SKLAND_CREDENTIAL_KEY_ID, 'active')
  const keys: SklandCredentialKey[] = [{ id: activeId, secret }]
  const previous = process.env.SKLAND_CREDENTIAL_SECRET_PREVIOUS?.trim()
  if (previous && previous.length < 16) {
    throw new Error('SKLAND_CREDENTIAL_SECRET_PREVIOUS 长度不足。')
  }
  if (previous && previous !== secret) {
    const previousId = normalizeCredentialKeyId(process.env.SKLAND_CREDENTIAL_KEY_ID_PREVIOUS, 'previous')
    if (previousId === activeId) throw new Error('SKLAND 凭据当前和前代密钥 ID 不能相同。')
    keys.push({ id: previousId, secret: previous })
  }
  return keys
}

function normalizeCredentialKeyId(value: string | undefined, fallback: string): string {
  const id = value?.trim() || fallback
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('SKLAND 凭据密钥 ID 格式无效。')
  return id
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function getEnvelopeData(envelope: ApiEnvelope, message: string): unknown {
  if (!isRecord(envelope)) throw new SklandClientError('request_failed', message, undefined, undefined, undefined, { kind: 'response' })
  const upstreamCode = typeof envelope.code === 'number' && Number.isFinite(envelope.code) ? envelope.code : undefined
  if (envelope.code !== 0 || envelope.message !== 'OK' || envelope.data === undefined || envelope.data === null) {
    if (['1902', '1903'].includes(String(envelope.code)) || /验证码|账号异常|账户异常|风控/.test(String(envelope.message))) {
      throw new SklandClientError('account_action_required', '森空岛账号需要验证，请前往森空岛处理后重新授权。', undefined, undefined, undefined, { upstreamCode })
    }
    if (isCredentialInvalidEnvelope(envelope)) {
      throw new SklandClientError('credential_invalid', '森空岛授权已失效，请重新授权。', undefined, undefined, undefined, { upstreamCode })
    }
    throw new SklandClientError('request_failed', message, undefined, undefined, undefined, { kind: upstreamCode !== undefined && upstreamCode !== 0 ? 'upstream' : 'response', upstreamCode })
  }
  return envelope.data
}

function isCredentialInvalidEnvelope(envelope: ApiEnvelope): boolean {
  const code = String(envelope.code ?? '').trim()
  const message = String(envelope.message ?? '').trim().toLowerCase()
  return ['401', '403', '10001', '10002', '10003', '10004'].includes(code)
    || /credential|token|unauthori[sz]ed|forbidden|登录|登陆|凭据|认证|授权|过期|失效/.test(message)
}

function stringValue(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function dedupeSklandOperators(operators: LicenseOperator[]): LicenseOperator[] {
  const byKey = new Map<string, LicenseOperator>()
  for (const operator of operators) {
    const key = sklandOperatorDedupKey(operator)
    if (!byKey.has(key)) {
      byKey.set(key, operator)
    }
  }
  return [...byKey.values()]
}

function sklandOperatorDedupKey(operator: LicenseOperator): string {
  const normalizedName = operator.name.replace(/\s+/g, '').toLowerCase()
  if (normalizedName.includes('阿米娅') || operator.id.includes('amiya')) return 'skland:amiya'
  return operator.id
}

function getNestedArray(value: unknown, path: string[]): unknown[] | null {
  let current = value
  for (const key of path) {
    if (!isRecord(current)) return null
    current = current[key]
  }
  return Array.isArray(current) ? current : null
}

function getNestedRecord(value: unknown, path: string[]): Record<string, unknown> | null {
  let current = value
  for (const key of path) {
    if (!isRecord(current)) return null
    current = current[key]
  }
  return isRecord(current) ? current : null
}

function createItemMeta(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) {
    const map: Record<string, unknown> = {}
    for (const item of value) {
      if (!isRecord(item)) continue
      const id = stringValue(item.id ?? item.itemId)
      if (id) map[id] = item
    }
    return map
  }
  if (!isRecord(value)) return {}
  const map: Record<string, unknown> = { ...value }
  for (const item of Object.values(value)) {
    if (!isRecord(item)) continue
    const id = stringValue(item.id ?? item.itemId)
    if (id) map[id] = item
  }
  return map
}

function unwrapDataRecord(value: unknown): Record<string, unknown> {
  const record = isRecord(value) ? value : {}
  return isRecord(record.data) ? record.data : record
}

function roundInventoryCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value * 100) / 100) : 0
}
