import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import type {
  ExtractedHighlights,
  ModelTier,
  ProfileCommand,
  ProfileData,
  ProfileInput,
  PromptInput,
} from '../../src/types/ipc'

const templates: Array<Omit<PromptInput, 'isDefault'>> = [
  {
    name: 'Concise + Work Metric',
    systemInstruction: 'Give a concise answer and cite a relevant verified work metric when available.',
    preferredTier: 'smart',
  },
  {
    name: 'STAR Behavioral Story',
    systemInstruction: 'Use Situation, Task, Action and Result, based only on the supplied experience.',
    preferredTier: 'smart',
  },
  {
    name: 'System Design & Trade-offs',
    systemInstruction: 'Explain architecture, trade-offs, failure modes and scaling.',
    preferredTier: 'deep',
  },
  {
    name: 'Coding Optimal + Complexity',
    systemInstruction: 'Explain an optimal solution, complexity and edge cases.',
    preferredTier: 'smart',
  },
  {
    name: 'Executive Summary',
    systemInstruction: 'Provide a concise executive summary and practical recommendations.',
    preferredTier: 'fast',
  },
]

export function extractHighlights(text: string): ExtractedHighlights {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const matching = (pattern: RegExp) => lines.filter((line) => pattern.test(line))
  return {
    techStack: matching(
      /\b(?:java|python|typescript|javascript|sql|aws|azure|gcp|docker|kubernetes|react|node\.?js|postgresql|mysql|redis|kafka|spring)\b/i,
    ),
    companiesAndRoles: matching(/\b(?:engineer|developer|architect|company|corporation|inc\.|ltd\.|manager)\b/i),
    achievements: matching(/(?:\b\d+(?:\.\d+)?\s*(?:%|percent|ms|seconds?|hours?|x\b|million|billion)|[$£€]\s*\d)/i),
    projects: matching(/\b(?:project|built|designed|implemented|developed|architected)\b/i),
  }
}

function isTier(value: unknown): value is ModelTier {
  return value === 'fast' || value === 'smart' || value === 'deep'
}

function profileInput(value: unknown): ProfileInput {
  if (!value || typeof value !== 'object') throw new Error('Invalid profile.')
  const input = value as Record<string, unknown>
  for (const key of ['name', 'targetRole', 'resumeText', 'jobDescriptionText']) {
    if (typeof input[key] !== 'string') throw new Error(`Invalid profile ${key}.`)
  }
  if (!(input.name as string).trim()) throw new Error('Profile name is required.')
  if (input.extractedHighlights !== undefined) {
    const highlights = input.extractedHighlights
    if (!highlights || typeof highlights !== 'object') throw new Error('Invalid profile highlights.')
    for (const key of ['techStack', 'companiesAndRoles', 'achievements', 'projects']) {
      const entries = (highlights as Record<string, unknown>)[key]
      if (!Array.isArray(entries) || !entries.every((entry: unknown) => typeof entry === 'string')) {
        throw new Error(`Invalid profile highlights: ${key}.`)
      }
    }
  }
  return {
    name: input.name as string,
    targetRole: input.targetRole as string,
    resumeText: input.resumeText as string,
    jobDescriptionText: input.jobDescriptionText as string,
    extractedHighlights: input.extractedHighlights as ExtractedHighlights | undefined,
  }
}

function promptInput(value: unknown): PromptInput {
  if (!value || typeof value !== 'object') throw new Error('Invalid prompt.')
  const input = value as Record<string, unknown>
  if (
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    typeof input.systemInstruction !== 'string' ||
    !input.systemInstruction.trim() ||
    !isTier(input.preferredTier) ||
    typeof input.isDefault !== 'boolean'
  ) {
    throw new Error('Invalid prompt.')
  }
  return {
    name: input.name,
    systemInstruction: input.systemInstruction,
    preferredTier: input.preferredTier,
    isDefault: input.isDefault,
  }
}

function initialData(): ProfileData {
  return {
    profiles: [],
    prompts: templates.map((template) => ({ ...template, id: randomUUID(), isDefault: true })),
    activeProfileId: null,
    activePromptId: null,
  }
}

export class ProfileStore {
  private queue: Promise<void> = Promise.resolve()
  private readonly path: string
  constructor(path: string) {
    this.path = path
  }

  private async read(): Promise<ProfileData> {
    let raw: string
    try {
      raw = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return initialData()
      throw error
    }
    const data: unknown = JSON.parse(raw)
    if (!data || typeof data !== 'object') throw new Error('Invalid profile store.')
    const value = data as ProfileData
    if (
      !Array.isArray(value.profiles) ||
      !Array.isArray(value.prompts) ||
      !(value.activeProfileId === null || typeof value.activeProfileId === 'string') ||
      !(value.activePromptId === null || typeof value.activePromptId === 'string')
    ) {
      throw new Error('Invalid profile store.')
    }
    for (const profile of value.profiles) {
      profileInput(profile)
      if (typeof profile.id !== 'string' || typeof profile.updatedAt !== 'string' || !profile.extractedHighlights)
        throw new Error('Invalid stored profile.')
    }
    for (const prompt of value.prompts) {
      promptInput(prompt)
      if (typeof prompt.id !== 'string') throw new Error('Invalid stored prompt.')
    }
    if (
      (value.activeProfileId && !value.profiles.some((profile) => profile.id === value.activeProfileId)) ||
      (value.activePromptId && !value.prompts.some((prompt) => prompt.id === value.activePromptId))
    ) {
      throw new Error('Invalid active profile or prompt.')
    }
    return value
  }

  execute(command: ProfileCommand): Promise<ProfileData> {
    const operation = this.queue.then(async () => {
      if (!command || typeof command !== 'object' || typeof command.action !== 'string')
        throw new Error('Invalid profile command.')
      const data = await this.read()
      switch (command.action) {
        case 'list':
          break
        case 'create-profile':
        case 'update-profile': {
          const value = profileInput(command.value)
          const id = command.action === 'create-profile' ? randomUUID() : command.id
          const index = data.profiles.findIndex((profile) => profile.id === id)
          if (command.action === 'update-profile' && index < 0) throw new Error('Profile not found.')
          const profile = {
            ...value,
            id,
            extractedHighlights: value.extractedHighlights ?? extractHighlights(value.resumeText),
            updatedAt: new Date().toISOString(),
          }
          if (index < 0) data.profiles.push(profile)
          else data.profiles[index] = profile
          break
        }
        case 'delete-profile':
          if (!data.profiles.some((profile) => profile.id === command.id)) throw new Error('Profile not found.')
          data.profiles = data.profiles.filter((profile) => profile.id !== command.id)
          if (data.activeProfileId === command.id) data.activeProfileId = null
          break
        case 'set-active-profile':
          if (command.id !== null && !data.profiles.some((profile) => profile.id === command.id))
            throw new Error('Profile not found.')
          data.activeProfileId = command.id
          break
        case 'create-prompt':
        case 'update-prompt': {
          const value = promptInput(command.value)
          const id = command.action === 'create-prompt' ? randomUUID() : command.id
          const index = data.prompts.findIndex((prompt) => prompt.id === id)
          if (command.action === 'update-prompt' && index < 0) throw new Error('Prompt not found.')
          const prompt = { ...value, id }
          if (index < 0) data.prompts.push(prompt)
          else data.prompts[index] = prompt
          break
        }
        case 'delete-prompt':
          if (!data.prompts.some((prompt) => prompt.id === command.id)) throw new Error('Prompt not found.')
          data.prompts = data.prompts.filter((prompt) => prompt.id !== command.id)
          if (data.activePromptId === command.id) data.activePromptId = null
          break
        case 'set-active-prompt':
          if (command.id !== null && !data.prompts.some((prompt) => prompt.id === command.id))
            throw new Error('Prompt not found.')
          data.activePromptId = command.id
          break
        default:
          throw new Error('Invalid profile command.')
      }
      // Persist the seeded templates even when the first operation is a read.
      const temporaryPath = `${this.path}.${randomUUID()}.tmp`
      try {
        await writeFile(temporaryPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
        await rename(temporaryPath, this.path)
      } catch (error) {
        try {
          await unlink(temporaryPath)
        } catch (cleanupError) {
          if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT')
            console.error('Unable to remove temporary profile file.', cleanupError)
        }
        throw error
      }
      return data
    })
    this.queue = operation.then(
      () => undefined,
      () => undefined,
    )
    return operation
  }
}
