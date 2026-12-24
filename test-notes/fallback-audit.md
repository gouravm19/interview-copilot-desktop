# Fallback and pipeline audit

## Scope and summary

This is an offline audit of the current, already-modified working tree. **No application code was changed for this audit.** Provider responses, credentials, transcription events, and images were synthetic; no provider was contacted, no real microphone or screen was captured, and no credentials were inspected.

- `npm test`: **240 tests passed in 28 files**.
- `npm run build`: **passed**, including `npm run typecheck`.
- Direct router matrix: **24/30 completed**, **6/30 returned errors**. All six errors were the three missing-key and three invalid-key scenarios; configured Gemini was not attempted in these cases.
- Local transcription simulation reproduced an interim transcript that never becomes an auto-answer after an empty final result, and rapid finalized segments being combined into one submission.
- The Electron GUI, actual startup exceptions, hardware capture, real providers, model availability, real latency, and answer quality remain **unverified**. The successful headless processes did not report uncaught exceptions; that does not prove a clean GUI boot.

The test calls use the router directly, bypassing normal IPC validation, context construction, cancellation, and renderer state. Therefore their results are not an end-to-end pass. The working tree contained unrelated pre-existing modifications before this audit; they were preserved.

## Startup and configuration

The app starts with `npm run dev`; `npm run build` runs typechecking before the Electron/Vite build. The Electron main process creates the window, registers IPC handlers and global shortcuts, and accesses application state ([main](../electron/main.ts)). Launching the normal GUI was avoided on this shared machine because it can register global shortcuts and read user state.

For each provider, a saved Settings vault value takes precedence over the process environment, which takes precedence over `.env` ([key loading](../electron/services/keyVault.ts)). The existence of a saved vault does not establish which keys it contains. Changing `.env` alone may not change the active key. We did not inspect the vault, environment values, account usage, or actual project binding.

## Router stress matrix

The temporary harness ran 25 sequential calls and a five-call concurrent burst through the real `routeStream`, injecting mock generators and matching SDK error types. Each sequential scenario used a fresh cooldown and circuit, so the matrix itself does **not** test state persistence across calls. Short, medium, and long inputs contained 16, 1,100, and 20,020 characters respectively. Mock providers emitted the same fixed 400-character structured string, regardless of input.

| Simulated scenario      | Short | Medium |  Long | Observed provider transition per call             |
| ----------------------- | ----: | -----: | ----: | ------------------------------------------------- |
| Smart success           |  pass |   pass |  pass | Smart succeeds                                    |
| Smart HTTP 429          |  pass |   pass |  pass | Smart → Fast                                      |
| Smart HTTP 413          |  pass |   pass |  pass | Smart → Fast with compact context                 |
| Smart HTTP 503          |  pass |   pass |  pass | Smart → Fast                                      |
| Fast HTTP 429           |  pass |   pass |  pass | Fast → mocked Gemini                              |
| Smart and Fast HTTP 429 |  pass |   pass |  pass | Smart → Fast → mocked Gemini                      |
| Smart HTTP 401          | error |  error | error | Smart → error; Gemini not called                  |
| Missing Groq key        | error |  error | error | Error before any provider call; Gemini not called |

The additional synthetic Smart first-text timeout waited 2.5 seconds, then switched to Fast and completed. In the five-call burst, Smart success, Smart 429, Smart 413, Fast 429, and both-Groq-models 429 all completed through their respective expected mock routes. This direct-router concurrency is **not** application-level parallelism: the IPC layer has one active request and aborts a superseded stream ([IPC](../electron/ipc/aiHandlers.ts)).

### Representative transition and cooldown log

All shown hops were attempt 1; counts are provider calls, not actual network requests.

| Trigger                                   | From → to                                    | Calls | Cooldown / retry behavior                                              |
| ----------------------------------------- | -------------------------------------------- | ----: | ---------------------------------------------------------------------- |
| Smart 429, `retry-after: 1`               | `openai/gpt-oss-120b` → `openai/gpt-oss-20b` |     2 | Smart cooldown recorded for 1 second for that key.                     |
| Smart 413, no quota code or retry header  | Smart → Fast                                 |     2 | Compact context used; this synthetic 413 did not start Smart cooldown. |
| Smart 503                                 | Smart → Fast                                 |     2 | No Smart cooldown from this error.                                     |
| Fast 429                                  | Fast → `mock-gemini`                         |     2 | No Smart cooldown was started in this Fast-mode case.                  |
| Smart 429, then Fast 429, no retry header | Smart → Fast → `mock-gemini`                 |     3 | Smart cooldown defaults to 60 seconds; one attempt per hop.            |
| Smart first-text timeout                  | Smart → Fast                                 |     2 | Timeout after 2.5 seconds; no Smart cooldown.                          |
| Smart 401 / missing key                   | Smart → error / no call → error              | 1 / 0 | No Gemini attempt, despite a configured synthetic Gemini key.          |

The existing router tests separately verify a shared Smart cooldown is observed and then expires, including `retry-after` and the default 60-second duration. They also verify that two qualifying Gemini fallback failures within 60 seconds open its fallback circuit for 45 seconds; Groq 413/429 paths can still try Gemini while the circuit is open ([router tests](../tests/unit/llmRouter.test.ts)). These are mocked, fake-timer tests, not live provider recovery. The screenshot path and manually selected Gemini have separate routing rules. A 413 only creates Smart cooldown when identified as a rate-limit error with a positive usable retry value.

### Mock timing and output size

Among the **24 successful mock calls**, nearest-rank percentiles were:

| Measurement                |     P50 |     P95 |    Maximum |
| -------------------------- | ------: | ------: | ---------: |
| Time to first emitted text | 31.3 ms | 50.1 ms | 2,520.0 ms |
| Total router time          | 34.5 ms | 50.2 ms | 2,525.4 ms |

The maximum is the deliberately injected 2.5-second timeout. The other timings mostly reflect artificial 3–5 ms sleeps and local scheduling. They exclude real network, provider inference, audio, IPC, and UI time, and are **not a latency guarantee**. The six errors are excluded from these percentiles.

All 24 completed calls returned the same **400-character canned answer**, including the expected mock section markers; six returned zero characters and explicit errors. This verifies chunk delivery and marker presence only. It does **not** establish completeness, factual quality, response length for real questions, token-limit behavior, or resume grounding. The long mock input was not submitted through IPC or to a provider.

## Audio and question triggering

The offline harness fed a fake socket a 320-byte zero-filled chunk and synthetic Deepgram `Results` messages, then connected emitted transcript events to the real silence trigger. The trigger delay was artificially set to 40 ms, with messages 5 ms apart; these timings are not the app's configured timings.

| Synthetic input                                      | Observed result                                                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Zero-filled bytes and an empty final transcript      | No transcript event and no question. This is expected for the injected empty result; the bytes were not decoded as actual audio.     |
| Nonempty interim, then empty final                   | One interim event, no question, trigger remains pending with `interimPending=true` after the wait.                                   |
| Two final messages with overlapping start timestamps | Both segments were joined into one submitted question. This does not test real overlapping speech recognition or speaker separation. |
| Three finalized questions 5 ms apart                 | All three were joined into one submission because they arrived within the synthetic silence interval.                                |

The interim case follows from [Deepgram message handling](../electron/services/deepgramService.ts), which discards empty transcript text, and [the trigger](../src/hooks/silenceTrigger.ts), which waits for a nonempty final to clear its interim state. It is a **conditional, reproducible cause** of “transcript but no auto-answer” if the provider sends that event sequence; we did not verify that this occurred in the reported live session. Manual Answer Now requests finalization and can report that no finalized question is ready; reconnect/error clears pending state.

Additionally, **System + microphone** deliberately disables auto-answer and is labeled manual-only in the UI ([source selection](../src/components/LiveTranscriptBar.tsx), [hook](../src/hooks/useDeepgramStream.ts)). If this source was selected, transcription without an automatic answer is expected behavior, not proof of an LLM failure. Other intentional filters include pause, disconnected status, question detection, and duplicate suppression.

Existing fake-socket and hook tests cover reconnect, backpressure, finalization, and stale-session handling. None proves microphone/headphone selection, recorder headers on real reconnects, Deepgram recognition accuracy, overlap/diarization, or real acoustic silence.

## Screenshot and vision checks

Three locally generated 640×360 PNGs—a code editor, a client/API/database diagram, and a valid dark blank image—were passed directly to the real router. A mocked Gemini generator received each exact PNG data URL, the synthetic resume system text, and the question; it returned canned text. All three routing assertions passed. This **did not run** screenshot acquisition, Electron image conversion, the actual Gemini SDK payload construction, OCR, image understanding, or resume-grounded reasoning.

Existing [screen capture tests](../tests/unit/screenCapture.test.ts) mock Electron image APIs and exercise invalid capture handling, resize and JPEG settings. [Image preparation](../electron/utils/screenCapture.ts) rejects a decoded image only when Electron considers it empty; a valid all-black image is not necessarily empty and is not rejected by that check. The app sends images to Gemini rather than using local OCR. Actual code/diagram extraction, blank-image responses, and provider/model availability are unverified.

## What explains zeros or missing answers?

There is **no evidence for one universal root cause**:

1. The supplied earlier Groq logs show HTTP 413/429 rejections, followed in the examples by successful Fast responses. A rejected request can show zero consumed input/output tokens because it was not processed; that is not proof that a successful answer was blank. Account dashboards and project attribution were not independently checked.
2. The six missing/invalid-key simulations emitted zero answer characters because the router explicitly failed rather than invoking Gemini. This is a verified mock failure mode, not proof the user's actual key is invalid.
3. An interim followed by an empty final can leave the question trigger pending indefinitely, as reproduced above. Empty final transcript events alone cannot generate an answer.
4. Combined audio intentionally requires manual submission. A rapid set of finalized segments can also be grouped into one question before submission.
5. Prior shared logs included a Groq `finish_reason: length` at the output limit, which demonstrates a truncated response in that observed case, not necessarily every missing answer. Current code raises an output-limit notice and offers continuation; quality and continuation success were not verified live.
6. On a replacement request failure, the renderer can restore the previous answer, and the IPC layer explicitly reports an error ([renderer](../src/App.tsx), [IPC](../electron/ipc/aiHandlers.ts)). This can make a new partial answer disappear; it is not evidence that all failures are silently swallowed. Continuation failure follows a different path and preserves its partial text.

No evidence from these tests establishes a failed real vision payload, a specific live Deepgram event sequence, or a specific account/key problem as the cause of the reported incident.

## Recommended fixes and follow-up, ranked

1. **High — unblock stale interim state safely.** Define and test how an empty final, utterance-end, or bounded timeout resolves an interim. Do not silently treat uncertain interim text as final; expose an actionable manual path and preserve transcription.
2. **High — make no-auto-answer conditions unmistakable.** Preserve manual-only combined audio unless a safe speaker policy is approved; clearly surface that mode, pending finalization, pause, duplicate/question filtering, and reconnect state. Add focused tests for the reproduced event sequence and rapid finalized utterances.
3. **High — decide credential-failure fallback policy.** If approved, allow a missing or rejected Groq key to route to a configured Gemini key before text is emitted, with bounded attempts and a clear settings diagnostic. Do not hide final failures or expose keys; confirm behavior for absent or invalid Gemini credentials.
4. **Medium — preserve failed replacement output explicitly.** Where a replacement has already produced partial text, retain it as an identifiable incomplete answer or offer recovery rather than silently reverting it to an older answer. Preserve request-ID correlation and avoid mixing streams.
5. **Medium — add consent-based integration diagnostics.** Provide opt-in provider/model connectivity and effective key-_source_ checks without revealing credentials; add isolated Electron startup, real image decode/blank-image, hardware audio, and provider integration tests. Measure live first-text and total latency plus truncation separately; verify selected model availability instead of assuming it.

No fixes above have been applied. Provider-imposed quotas cannot be removed by the application; fallback can also fail or have its own limits.

## Reproduction and limitations

From the repository root, the suite and build were run with `npm test` and `npm run build`. Temporary audit harnesses and generated synthetic images were kept in the current session workspace, not in application source. The direct router matrix and image/audio checks ran using the local `vite-node` runner with that session directory as its root, avoiding repository `.env` loading. The initial matrix run used a mismatched CommonJS SDK error class and was discarded; all numbers above come from the corrected ESM-class run.

The temporary harnesses and generated fixtures were session-scoped and are not included in this repository, so the exact matrix cannot be reproduced from the committed files alone.

The audit did not exercise live quota consumption, real Deepgram/WebSocket services, actual screen capture, image model responses, Electron GUI startup, renderer responsiveness under load, or end-to-end speech-to-answer latency. Those require an explicitly approved isolated environment, test accounts, and user-provided test hardware or fixtures.
