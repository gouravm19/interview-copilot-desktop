import { app, safeStorage } from 'electron'
import { parse } from 'dotenv'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { SettingsUpdate } from '../../src/types/ipc'

interface EncryptedKeys {
  groq?: string
  gemini?: string
  deepgram?: string
}

function secureStorageAvailable(): boolean {
  return (
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  )
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function readVault(): Promise<EncryptedKeys> {
  const contents = await readOptional(join(app.getPath('userData'), 'provider-keys.json'))
  if (contents === undefined) return {}
  const parsed: unknown = JSON.parse(contents)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('Stored provider keys are invalid.')
  const vault = parsed as Record<string, unknown>
  if (
    (vault.groq !== undefined && typeof vault.groq !== 'string') ||
    (vault.gemini !== undefined && typeof vault.gemini !== 'string') ||
    (vault.deepgram !== undefined && typeof vault.deepgram !== 'string')
  ) {
    throw new Error('Stored provider keys are invalid.')
  }
  return {
    groq: typeof vault.groq === 'string' ? vault.groq : undefined,
    gemini: typeof vault.gemini === 'string' ? vault.gemini : undefined,
    deepgram: typeof vault.deepgram === 'string' ? vault.deepgram : undefined,
  }
}

export async function saveProviderKeys(update: SettingsUpdate): Promise<void> {
  if (!secureStorageAvailable()) throw new Error('Secure key storage is unavailable on this system.')
  const vault = await readVault()
  for (const [field, key] of [
    ['groqApiKey', 'groq'],
    ['geminiApiKey', 'gemini'],
    ['deepgramApiKey', 'deepgram'],
  ] as const) {
    const value = update[field]
    if (value === undefined) continue
    if (value === null) {
      delete vault[key]
    } else {
      if (typeof value !== 'string' || !value.trim() || value.length > 4096)
        throw new Error('API keys must be nonempty strings.')
      vault[key] = safeStorage.encryptString(value.trim()).toString('base64')
    }
  }
  const directory = app.getPath('userData')
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'provider-keys.json')
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(vault), { mode: 0o600 })
  try {
    await rename(temporary, path)
  } catch (error) {
    try {
      await unlink(temporary)
    } catch (cleanupError) {
      console.error('Unable to remove temporary encrypted key file.', cleanupError)
    }
    throw error
  }
}

export async function loadProviderKeys(): Promise<{
  groqKey?: string
  geminiKey?: string
  deepgramKey?: string
  geminiModel?: string
  geminiFallbackModel?: string
}> {
  const vault = await readVault()
  const envFile = join(app.isPackaged ? app.getPath('userData') : app.getAppPath(), '.env')
  const contents = await readOptional(envFile)
  const env = contents === undefined ? {} : parse(contents)
  if ((vault.groq || vault.gemini || vault.deepgram) && !secureStorageAvailable()) {
    throw new Error('Secure key storage is unavailable on this system.')
  }
  const decrypt = (value: string | undefined) =>
    value ? safeStorage.decryptString(Buffer.from(value, 'base64')) : undefined
  return {
    groqKey: decrypt(vault.groq) || process.env.GROQ_API_KEY || env.GROQ_API_KEY || undefined,
    geminiKey: decrypt(vault.gemini) || process.env.GEMINI_API_KEY || env.GEMINI_API_KEY || undefined,
    deepgramKey: decrypt(vault.deepgram) || process.env.DEEPGRAM_API_KEY || env.DEEPGRAM_API_KEY || undefined,
    geminiModel: process.env.GEMINI_MODEL || env.GEMINI_MODEL || undefined,
    geminiFallbackModel: process.env.GEMINI_FALLBACK_MODEL || env.GEMINI_FALLBACK_MODEL || undefined,
  }
}
