import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mocks = vi.hoisted(() => ({
  folder: '',
  available: vi.fn(() => true),
  encrypt: vi.fn((value: string) => Buffer.from(`encrypted:${value}`)),
  decrypt: vi.fn((value: Buffer) => value.toString().replace(/^encrypted:/, '')),
}))

vi.mock('electron', () => ({
  app: { getPath: () => mocks.folder, getAppPath: () => mocks.folder, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: mocks.available,
    encryptString: mocks.encrypt,
    decryptString: mocks.decrypt,
    getSelectedStorageBackend: () => 'gnome_libsecret',
  },
}))

import { loadProviderKeys, saveProviderKeys } from '../../electron/services/keyVault'

describe('provider key vault', () => {
  beforeEach(async () => {
    mocks.folder = await mkdtemp(join(tmpdir(), 'interview-vault-'))
    mocks.available.mockReturnValue(true)
    mocks.encrypt.mockClear()
    mocks.decrypt.mockClear()
    vi.stubEnv('GROQ_API_KEY', '')
    vi.stubEnv('GEMINI_API_KEY', '')
    vi.stubEnv('GEMINI_MODEL', '')
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(join(mocks.folder, 'provider-keys.json'), { force: true })
    await rm(join(mocks.folder, '.env'), { force: true })
    await rmdir(mocks.folder)
  })

  it('encrypts saved keys and preserves an existing key during partial updates', async () => {
    await saveProviderKeys({ groqApiKey: 'secret-one' })
    await saveProviderKeys({ geminiApiKey: 'secret-two', deepgramApiKey: 'secret-three' })
    const stored = await readFile(join(mocks.folder, 'provider-keys.json'), 'utf8')
    expect(stored).not.toContain('secret-one')
    expect(stored).not.toContain('secret-two')
    expect(stored).not.toContain('secret-three')
    expect(mocks.encrypt).toHaveBeenCalledWith('secret-one')
    expect(await loadProviderKeys()).toMatchObject({
      groqKey: 'secret-one',
      geminiKey: 'secret-two',
      deepgramKey: 'secret-three',
    })
    await saveProviderKeys({ groqApiKey: null })
    expect((await loadProviderKeys()).groqKey).toBeUndefined()
  })

  it('uses the local env fallback and refuses insecure key saving', async () => {
    await writeFile(join(mocks.folder, '.env'), 'GEMINI_API_KEY=env-key\nGEMINI_MODEL=custom-model\n')
    expect(await loadProviderKeys()).toMatchObject({ geminiKey: 'env-key', geminiModel: 'custom-model' })
    mocks.available.mockReturnValue(false)
    await expect(saveProviderKeys({ groqApiKey: 'secret' })).rejects.toThrow('Secure key storage is unavailable')
    expect(mocks.encrypt).not.toHaveBeenCalled()
  })
})
