import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function requireEnv(name: string): string {
  const value = readOptionalEnv(name)
  if (!value) throw new Error(`${name} is not configured`)
  return value
}

function readOptionalEnv(name: string): string | undefined {
  const value = process.env[name] || readLocalEnv(name)
  const normalized = value?.trim()
  return normalized || undefined
}

export function getSecretKeyring(name: string): string[] {
  const active = requireEnv(name)
  const previous = readOptionalEnv(`${name}_PREVIOUS`)
  return previous && previous !== active ? [active, previous] : [active]
}

function readLocalEnv(name: string): string | undefined {
  const envPath = join(process.cwd(), '.env')
  if (!existsSync(envPath)) return undefined
  const content = readFileSync(envPath, 'utf8')
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
    if (!match || match[1] !== name) continue
    return match[2].replace(/^["']|["']$/g, '')
  }
  return undefined
}
