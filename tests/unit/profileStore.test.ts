import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProfileStore } from '../../electron/services/profileStore'

const paths: string[] = []
const folders: string[] = []
afterEach(async () => {
  for (const path of paths.splice(0)) await rm(path, { force: true })
  for (const folder of folders.splice(0)) await rmdir(folder)
})

async function store(): Promise<{ instance: ProfileStore; path: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'copilot-profiles-'))
  folders.push(folder)
  const path = join(folder, 'profiles.json')
  paths.push(path)
  return { instance: new ProfileStore(path), path }
}

describe('profile store', () => {
  it('persists active profiles and editable local highlights without inventing evidence', async () => {
    const { instance, path } = await store()
    const initial = await instance.execute({ action: 'list' })
    expect(initial.prompts).toHaveLength(5)
    const value = {
      name: 'Backend',
      targetRole: 'Engineer',
      resumeText: 'Built Java services\nReduced latency 30%',
      jobDescriptionText: 'Backend',
    }
    const created = await instance.execute({ action: 'create-profile', value })
    const profile = created.profiles[0]
    expect(profile.extractedHighlights.techStack).toEqual(['Built Java services'])
    expect(profile.extractedHighlights.achievements).toEqual(['Reduced latency 30%'])
    const edited = {
      ...value,
      extractedHighlights: { ...profile.extractedHighlights, achievements: ['Reviewed metric'] },
    }
    await instance.execute({ action: 'update-profile', id: profile.id, value: edited })
    await instance.execute({ action: 'set-active-profile', id: profile.id })
    const loaded = await new ProfileStore(path).execute({ action: 'list' })
    expect(loaded.activeProfileId).toBe(profile.id)
    expect(loaded.profiles[0].extractedHighlights.achievements).toEqual(['Reviewed metric'])
    const deleted = await instance.execute({ action: 'delete-profile', id: profile.id })
    expect(deleted.activeProfileId).toBeNull()
  })

  it('serializes prompt changes and rejects malformed stored data', async () => {
    const { instance, path } = await store()
    const value = { name: 'Custom', systemInstruction: 'Be brief.', preferredTier: 'fast' as const, isDefault: false }
    await Promise.all([
      instance.execute({ action: 'create-prompt', value }),
      instance.execute({ action: 'create-prompt', value: { ...value, name: 'Second' } }),
    ])
    const loaded = await instance.execute({ action: 'list' })
    expect(loaded.prompts).toHaveLength(7)
    const prompt = loaded.prompts.find((item) => item.name === 'Custom')
    if (!prompt) throw new Error('Prompt missing.')
    await instance.execute({ action: 'set-active-prompt', id: prompt.id })
    const result = await instance.execute({ action: 'delete-prompt', id: prompt.id })
    expect(result.activePromptId).toBeNull()
    await writeFile(path, '{"profiles":42}', 'utf8')
    await expect(instance.execute({ action: 'list' })).rejects.toThrow('Invalid profile store.')
  })
})
