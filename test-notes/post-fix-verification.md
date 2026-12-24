# Post-fix verification

## Changes

- [Router](../electron/services/llmRouter.ts) and [AI IPC](../electron/ipc/aiHandlers.ts): Fast/Smart requests with a missing Groq key or pre-output HTTP 401 attempt configured Gemini, without a Groq rate-limit cooldown. The UI receives a non-blocking key warning; authentication and rate-limit transitions have distinct log labels. If Gemini is unavailable or missing, an error is still reported. Existing cancellation and no-switch-after-partial-output rules remain.
- [Silence trigger](../src/hooks/silenceTrigger.ts), [transcription hook](../src/hooks/useDeepgramStream.ts), and [store](../src/store/useCopilotStore.ts): stalled interim speech can be submitted after the configured pause plus three seconds, with a provisional-text warning. Answer Now requests finalization and uses interim text when the finalization result is empty or takes more than two seconds. A matching late final does not produce a duplicate answer; an older final does not clear a newer interim segment.
- [Transcript UI](../src/components/LiveTranscriptBar.tsx): combined audio consistently states that auto-answer is off and Answer Now is required.
- [App](../src/App.tsx): a failed or cancelled original response with partial text remains visible and is saved as incomplete in history instead of being replaced by the previous answer. The previous answer remains in history.
- [README](../README.md) and focused router, IPC, transcript, store, and renderer tests were updated.

## Results

| Check | Result |
|---|---|
| Groq missing/401 → Gemini | **Mocked pass.** Gemini mock returned text; the request-correlated warning reached the renderer. Authentication did not start Smart rate-limit cooldown. Real status and latency: **not measured**. |
| Real Gemini request | **Not run.** No real provider credentials were accessed and no external provider request was made from this shared environment. Response completeness and latency are **unknown**. |
| Electron startup | **Pass, isolated smoke test.** The built Electron main, preload, and renderer started in a hidden window with isolated user/session data. `getAppInfo` and `getHotkeys` succeeded through the preload/IPC bridge; no uncaught exceptions, renderer errors, failed loads, or stderr were observed during the short run. Global shortcuts were stubbed to avoid affecting other users, so actual shortcut registration and normal visible-window behavior were not verified. |
| Microphone / Deepgram | **Not tested on real hardware.** Mocked tests cover final, stalled-interim, late-final, and combined-mode Answer Now flows; they do not prove real device capture, speech recognition, or answer quality. |
| Automated validation | `npm run typecheck`, `npm test -- --silent` (**251 tests, 28 files**), `npm run build`, and Prettier checks for changed TypeScript files passed. |

These are not end-to-end live-provider results. Gemini access, model availability, rate limits, audio devices, and accuracy can still cause failures.

## Manual checks

Do not share API keys in chat. Provider tests consume quota and can incur charges.

1. On your own machine, open Settings and use **Test Keys & Latency**. This sends synthetic test content to providers; check the Gemini result. For a detailed answer, ask a non-sensitive test question in Deep mode and inspect the complete answer and latency.
2. To exercise real Groq 401 fallback without replacing your existing saved key, use a separate Windows user profile and an isolated app installation/user-data directory. Configure Gemini there and enter an intentionally invalid Groq key. Ask a non-sensitive question in Smart mode. Confirm the Gemini answer and Groq key warning; the console should identify `groq_auth_error -> gemini_fallback`. A missing-key test requires a clean profile with no Groq key in Settings, environment, or `.env`. Restore or remove test credentials only in the isolated profile.
3. For microphone testing, connect and select the intended microphone/headset input, choose **Microphone / headset mic**, and select **Start audio**. Speak a short non-sensitive question. With Auto-answer enabled, check the transcript and generated answer; with Auto-answer off, speak again and select **Answer Now**. Stop audio afterward.
4. For combined mode, stop audio, select **System + microphone**, start audio, play or speak a non-sensitive question, then select **Answer Now**. Confirm that auto-answer remains off and the manual answer appears. Use only audio you have permission to capture.

An unfinished interim transcript can be inaccurate; review it before relying on its answer. The isolated startup test did not use the real saved vault or register operating-system shortcuts.
