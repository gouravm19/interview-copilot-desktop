// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ProfileSettings } from '../../src/components/ProfileSettings'
import type { ProfileCommand, ProfileData } from '../../src/types/ipc'

beforeEach(() => vi.stubGlobal('React', React))
afterEach(() => {
  cleanup()
  delete window.copilotAPI
  vi.unstubAllGlobals()
})

it('duplicates profiles and prompts with their saved content', async () => {
  const data: ProfileData = {
    profiles: [
      {
        id: 'p',
        name: 'Backend',
        targetRole: 'Engineer',
        resumeText: 'Built a cache',
        jobDescriptionText: 'Role',
        extractedHighlights: {
          techStack: [],
          companiesAndRoles: [],
          achievements: ['30%'],
          projects: ['Built a cache'],
        },
        updatedAt: '',
      },
    ],
    prompts: [
      { id: 't', name: 'Design', systemInstruction: 'Discuss trade-offs', preferredTier: 'deep', isDefault: true },
    ],
    activeProfileId: null,
    activePromptId: null,
  }
  const manageProfiles = vi.fn(async (command: ProfileCommand) => {
    if (command.action === 'create-profile')
      return {
        ...data,
        profiles: [
          ...data.profiles,
          {
            ...data.profiles[0],
            ...command.value,
            extractedHighlights: data.profiles[0].extractedHighlights,
            id: 'p2',
          },
        ],
      }
    if (command.action === 'create-prompt')
      return { ...data, prompts: [...data.prompts, { ...command.value, id: 't2' }] }
    return data
  })
  Object.defineProperty(window, 'copilotAPI', { configurable: true, value: { manageProfiles } })
  render(<ProfileSettings data={data} onDataChange={vi.fn()} onNotice={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('Profile'), { target: { value: 'p' } })
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate profile' }))
  await waitFor(() =>
    expect(manageProfiles).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'create-profile',
        value: expect.objectContaining({
          name: 'Backend (copy)',
          resumeText: 'Built a cache',
          extractedHighlights: data.profiles[0].extractedHighlights,
        }),
      }),
    ),
  )
  fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: 't' } })
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate prompt' }))
  await waitFor(() =>
    expect(manageProfiles).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'create-prompt',
        value: expect.objectContaining({
          name: 'Design (copy)',
          systemInstruction: 'Discuss trade-offs',
          isDefault: false,
        }),
      }),
    ),
  )
})
