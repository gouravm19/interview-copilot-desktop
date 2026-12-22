// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  localStorage.clear()
  vi.resetModules()
})

it('restores speech and answer preferences after reloading the store', async () => {
  vi.resetModules()
  const first = await import('../../src/store/useCopilotStore')
  first.useCopilotStore.getState().setAutoAnswerDelayMs(3000)
  first.useCopilotStore.getState().setAnswerLength('detailed')
  first.useCopilotStore.getState().setEndpointingMs(1000)
  first.useCopilotStore.getState().setUtteranceEndMs(1500)
  vi.resetModules()
  const reloaded = await import('../../src/store/useCopilotStore')
  expect(reloaded.useCopilotStore.getState()).toMatchObject({
    autoAnswerDelayMs: 3000,
    answerLength: 'detailed',
    endpointingMs: 1000,
    utteranceEndMs: 1500,
  })
})
