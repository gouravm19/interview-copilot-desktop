import { useState } from 'react'
import type {
  ExtractedHighlights,
  ModelTier,
  ProfileCommand,
  ProfileData,
  ProfileInput,
  PromptInput,
} from '../types/ipc'

const emptyProfile = (): ProfileInput => ({ name: '', targetRole: '', resumeText: '', jobDescriptionText: '' })
const emptyPrompt = (): PromptInput => ({ name: '', systemInstruction: '', preferredTier: 'smart', isDefault: false })
const highlightFields: [keyof ExtractedHighlights, string][] = [
  ['techStack', 'Tech stack'],
  ['companiesAndRoles', 'Companies and roles'],
  ['achievements', 'Quantified achievements'],
  ['projects', 'Projects'],
]

export function ProfileSettings({
  onNotice,
  data,
  onDataChange,
}: {
  onNotice(message: string): void
  data: ProfileData | null
  onDataChange(data: ProfileData): void
}) {
  const [profileId, setProfileId] = useState('')
  const [profile, setProfile] = useState<ProfileInput>(emptyProfile)
  const [promptId, setPromptId] = useState('')
  const [prompt, setPrompt] = useState<PromptInput>(emptyPrompt)

  const execute = async (command: ProfileCommand) => {
    if (!window.copilotAPI) throw new Error('Profiles require the desktop app.')
    const result = await window.copilotAPI.manageProfiles(command)
    onDataChange(result)
    return result
  }
  const run = (action: () => Promise<void>) => {
    void action().catch((error: unknown) =>
      onNotice(error instanceof Error ? error.message : 'Profile operation failed.'),
    )
  }
  const chooseProfile = (id: string, source = data) => {
    setProfileId(id)
    const item = source?.profiles.find((value) => value.id === id)
    setProfile(
      item
        ? {
            name: item.name,
            targetRole: item.targetRole,
            resumeText: item.resumeText,
            jobDescriptionText: item.jobDescriptionText,
            extractedHighlights: item.extractedHighlights,
          }
        : emptyProfile(),
    )
  }
  const choosePrompt = (id: string, source = data) => {
    setPromptId(id)
    const item = source?.prompts.find((value) => value.id === id)
    setPrompt(
      item
        ? {
            name: item.name,
            systemInstruction: item.systemInstruction,
            preferredTier: item.preferredTier,
            isDefault: item.isDefault,
          }
        : emptyPrompt(),
    )
  }
  const importDocument = (field: 'resumeText' | 'jobDescriptionText') =>
    run(async () => {
      if (!window.copilotAPI) throw new Error('Import requires the desktop app.')
      const text = await window.copilotAPI.importProfileDocument()
      if (text !== null)
        setProfile((current) => ({
          ...current,
          [field]: text,
          extractedHighlights: field === 'resumeText' ? undefined : current.extractedHighlights,
        }))
    })

  return (
    <div className="settings-group">
      <h3>RESUME PROFILES</h3>
      <p className="settings-help">
        Profiles and prompts are stored locally as unencrypted JSON. Highlights are extracted locally when you save;
        review and edit them.
      </p>
      <label>
        Profile
        <select value={profileId} onChange={(event) => chooseProfile(event.target.value)}>
          <option value="">New profile</option>
          {data?.profiles.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
              {item.id === data.activeProfileId ? ' (active)' : ''}
            </option>
          ))}
        </select>
      </label>
      <label>
        Name
        <input value={profile.name} onChange={(event) => setProfile({ ...profile, name: event.target.value })} />
      </label>
      <label>
        Target role
        <input
          value={profile.targetRole}
          onChange={(event) => setProfile({ ...profile, targetRole: event.target.value })}
        />
      </label>
      <label>
        Resume text
        <textarea
          rows={4}
          value={profile.resumeText}
          onChange={(event) =>
            setProfile({ ...profile, resumeText: event.target.value, extractedHighlights: undefined })
          }
        />
      </label>
      <button className="secondary-button" onClick={() => importDocument('resumeText')}>
        Import resume
      </button>
      <label>
        Job description
        <textarea
          rows={4}
          value={profile.jobDescriptionText}
          onChange={(event) => setProfile({ ...profile, jobDescriptionText: event.target.value })}
        />
      </label>
      <button className="secondary-button" onClick={() => importDocument('jobDescriptionText')}>
        Import job description
      </button>
      {profile.extractedHighlights &&
        highlightFields.map(([key, label]) => (
          <label key={key}>
            {label} (one line per item)
            <textarea
              rows={3}
              value={profile.extractedHighlights?.[key].join('\n') ?? ''}
              onChange={(event) => {
                const highlights = profile.extractedHighlights
                if (highlights)
                  setProfile({
                    ...profile,
                    extractedHighlights: { ...highlights, [key]: event.target.value.split('\n') },
                  })
              }}
            />
          </label>
        ))}
      <div className="capture-buttons">
        <button
          onClick={() =>
            run(async () => {
              const previous = new Set(data?.profiles.map((item) => item.id))
              const result = await execute(
                profileId
                  ? { action: 'update-profile', id: profileId, value: profile }
                  : { action: 'create-profile', value: profile },
              )
              chooseProfile(profileId || result.profiles.find((item) => !previous.has(item.id))?.id || '', result)
              onNotice('Profile saved. Review the extracted highlights.')
            })
          }
        >
          Save profile
        </button>
        <button
          disabled={!profileId}
          onClick={() =>
            run(async () => {
              await execute({ action: 'set-active-profile', id: profileId })
              onNotice('Active profile selected.')
            })
          }
        >
          Use profile
        </button>
        <button
          disabled={!data?.activeProfileId}
          onClick={() =>
            run(async () => {
              await execute({ action: 'set-active-profile', id: null })
              onNotice('Active profile cleared.')
            })
          }
        >
          Clear active
        </button>
        <button
          disabled={!profileId}
          onClick={() =>
            run(async () => {
              const previous = new Set(data?.profiles.map((item) => item.id))
              const result = await execute({
                action: 'create-profile',
                value: { ...profile, name: `${profile.name} (copy)` },
              })
              chooseProfile(result.profiles.find((item) => !previous.has(item.id))?.id || '', result)
              onNotice('Profile duplicated.')
            })
          }
        >
          Duplicate profile
        </button>
        <button
          disabled={!profileId}
          onClick={() =>
            run(async () => {
              await execute({ action: 'delete-profile', id: profileId })
              chooseProfile('')
              onNotice('Profile deleted.')
            })
          }
        >
          Delete profile
        </button>
      </div>
      <h3>CUSTOM PROMPTS</h3>
      <label>
        Prompt
        <select value={promptId} onChange={(event) => choosePrompt(event.target.value)}>
          <option value="">New prompt</option>
          {data?.prompts.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
              {item.id === data.activePromptId ? ' (active)' : ''}
            </option>
          ))}
        </select>
      </label>
      <label>
        Prompt name
        <input value={prompt.name} onChange={(event) => setPrompt({ ...prompt, name: event.target.value })} />
      </label>
      <label>
        Instructions
        <textarea
          rows={4}
          value={prompt.systemInstruction}
          onChange={(event) => setPrompt({ ...prompt, systemInstruction: event.target.value })}
        />
      </label>
      <label>
        Preferred tier
        <select
          value={prompt.preferredTier}
          onChange={(event) => setPrompt({ ...prompt, preferredTier: event.target.value as ModelTier })}
        >
          <option value="fast">Fast</option>
          <option value="smart">Smart</option>
          <option value="deep">Deep</option>
        </select>
      </label>
      <div className="capture-buttons">
        <button
          onClick={() =>
            run(async () => {
              const previous = new Set(data?.prompts.map((item) => item.id))
              const result = await execute(
                promptId
                  ? { action: 'update-prompt', id: promptId, value: prompt }
                  : { action: 'create-prompt', value: prompt },
              )
              choosePrompt(promptId || result.prompts.find((item) => !previous.has(item.id))?.id || '', result)
              onNotice('Prompt saved.')
            })
          }
        >
          Save prompt
        </button>
        <button
          disabled={!promptId}
          onClick={() =>
            run(async () => {
              await execute({ action: 'set-active-prompt', id: promptId })
              onNotice('Active prompt selected.')
            })
          }
        >
          Use prompt
        </button>
        <button
          disabled={!data?.activePromptId}
          onClick={() =>
            run(async () => {
              await execute({ action: 'set-active-prompt', id: null })
              onNotice('Active prompt cleared.')
            })
          }
        >
          Clear active
        </button>
        <button
          disabled={!promptId}
          onClick={() =>
            run(async () => {
              const previous = new Set(data?.prompts.map((item) => item.id))
              const result = await execute({
                action: 'create-prompt',
                value: { ...prompt, name: `${prompt.name} (copy)`, isDefault: false },
              })
              choosePrompt(result.prompts.find((item) => !previous.has(item.id))?.id || '', result)
              onNotice('Prompt duplicated.')
            })
          }
        >
          Duplicate prompt
        </button>
        <button
          disabled={!promptId}
          onClick={() =>
            run(async () => {
              await execute({ action: 'delete-prompt', id: promptId })
              choosePrompt('')
              onNotice('Prompt deleted.')
            })
          }
        >
          Delete prompt
        </button>
      </div>
    </div>
  )
}
