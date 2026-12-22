# WiseEngage Interview Copilot

A Windows-first Electron and React desktop starter for interview preparation.

## Requirements

- Node.js 22 or newer
- npm

## Run locally

```powershell
npm install
npm run dev
```

## Checks and packaging

```powershell
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npm run package:win
```

Run `npm run format` to format supported source and configuration files, including the standalone Java sample, and `npm run lint:fix` to apply safe lint fixes. Generated output, dependencies, lockfiles, and environment files are excluded from formatting. The Java sample is not part of the TypeScript application and is not typechecked or tested by its npm scripts.

The Windows NSIS installer is written to `release/`. Packaging must be run on Windows.

## Compare API speed

The separate terminal tester compares NVIDIA Kimi K3.1 Pro with Groq Fast and Smart. It requires Node.js 22.18 or newer:

```powershell
npm run benchmark:api
```

Revoke any exposed NVIDIA keys before creating a replacement. Run the command in an interactive terminal and enter NVIDIA and Groq keys at the hidden prompts. Keys are not saved or read from the app or `.env`. The tester sends the same fixed, non-sensitive text question to each provider three times (nine requests total); those calls may consume quota or incur charges under your plans. It does not send audio, screenshots, resume profiles, or job descriptions. It reports time to first visible answer text and full stream completion, plus successful-run medians; it does not measure speech-to-text, accuracy, or token quota. Settings and providers differ from the main app, so results are indicative, not a guarantee of application speed. Model availability, rate limits, and network load can change results.

## Current status

The app supports typed questions, microphone or Windows system-audio transcription, streamed answers, screenshot analysis, profiles and prompts, and manual meeting exports. Installer signing is not configured.

## AI setup

Open **Settings** in the desktop app and save a Groq API key, a Gemini API key, and a Deepgram API key. Keys are encrypted with Electron `safeStorage` in the application's user-data directory; saving is refused if secure storage is unavailable. Blank settings fields leave existing keys unchanged. As a fallback, environment variables or a `.env` file can provide keys: use the project root during development, or the Electron user-data directory for a packaged app. Stored keys take precedence over environment variables, which take precedence over `.env`. The `.env` file is plain text; protect it accordingly.

Choose **Fast** (`openai/gpt-oss-20b`), **Smart** (`openai/gpt-oss-120b`), or **Deep** (`gemini-3.6-flash`, falling back to `gemini-4-hydrogen`) in the header. Selecting a prompt sets its preferred tier; the header can override it. For live text questions, Smart tries Groq Fast once before Gemini if Smart hits a 2.5-second first-text timeout, connection timeout, HTTP 429 or 5xx. It also tries Fast after HTTP 413 if the profile and previous answers can be shortened; it will not resend an oversized payload unchanged. Fast/Smart can then fall back to Gemini for retryable Groq failures when a Gemini key is configured. Recovery is labeled **Groq Fast recovery** or **Gemini fallback**, and the notice gives the reason. These attempts can consume additional quota or incur charges.

Live Gemini fallback waits at most 5.5 seconds for first text and does not retry another Gemini model after HTTP 503 or a timeout. Two fallback 503s/timeouts within 60 seconds open a 45-second, in-memory cooldown; Groq is still tried, but Gemini fallback fails fast until the cooldown expires. Deep text requests can switch to Groq Fast on Gemini 429/5xx errors or after 6.5 seconds without text, when a Groq key is configured; the answer is marked **Groq Fast fallback**. Text recovery does not switch after partial output or cancellation. Screenshots and meeting summaries do not use the live Gemini fallback cooldown; screenshots remain Gemini-only and use `gemini-3.5-flash-lite`, then `gemini-3.6-flash`, then `gemini-3.8-flash` on retryable failures. Deepening a screenshot starts with `gemini-3.6-flash`, followed by `gemini-3.8-flash` and `gemini-3.5-flash-lite`. Groq-fallback Gemini models can be overridden with `GEMINI_MODEL` and `GEMINI_FALLBACK_MODEL`; those variables do not change the screenshot chains. Model access depends on provider availability and your account.

Groq requests use low reasoning effort and keep the system instructions and profile as a stable prefix; conversation context and the current question follow separately. Provider caching and reduced quota usage are not guaranteed. On Smart HTTP 429, the app cools that model down for the provider's `retry-after` seconds, or 60 seconds when absent or invalid. On a Smart HTTP 413 with `rate_limit_exceeded`, it also uses a valid positive `retry-after` for cooldown; other 413 errors do not start a cooldown. Subsequent live Smart questions start with Fast during the cooldown. “Manual model setting” describes the primary selection and does not disable automatic fallback. The main-process console logs rate-limit headers, routing, finish reason, and provider-reported prompt, completion, cached, and reasoning token counts once per completed stream when available; it does not log questions or profile text. Incomplete streams may not include usage. On HTTP 413 or 429, recovery uses shorter prior context and profile details; the active question is unchanged. It does not retry an oversized request unchanged if there is no smaller context. Shortening does not guarantee a request fits the provider's token or rate limits; clear context, shorten the profile or question, wait for quota, or check your plan if needed. Other Gemini attempts wait up to 12 seconds for the first model and 15 seconds for subsequent models, within an overall first-text limit of 30 seconds for text or 40 seconds for screenshots, except for the live fallback paths described above. If a screenshot stream ends with incomplete JSON, the app retries without streaming; if that retry returns HTTP 404, 429, or 5xx, it tries each remaining screenshot model once without streaming. Partial text stays visible until a completed retry replaces it. Each retry resends the screenshot to Gemini and may consume quota or incur charges. Provider overload and quota limits can still prevent an answer. These are timeouts, not latency guarantees. Use **Test Keys & Latency** in Settings to send a generic test question, synthetic image, and a Deepgram connection test; no actual audio, screenshots, or profile data are sent.

In **Profiles & Prompts**, create a resume profile, import or paste a resume and job description, and save it. The app extracts candidate highlights locally; review and edit them after saving. Switch the active profile in the header. Imported files are limited to 5 MB and 50,000 extracted characters each. Profiles and custom prompts can be created, edited, duplicated, selected, and deleted; five prompts are provided initially. Profiles and prompts are stored as **unencrypted** JSON in `copilot-profiles.json` in Electron's user-data directory, so protect that directory. The older session-only context imports remain available and are used when no profile is active.

After an answer, use **Short & Precise + Work Example**, **Add Another Project Example**, and the **Show Original / Show Short** toggle. Answers auto-lock by default, but Auto-Q follow-ups still start automatically. Choose a question wait of Fast (1.2 seconds), Balanced (2 seconds, default), or Patient (3 seconds); unfinished speech adds another second. **Answer Now** flushes finalized pending speech, and the answer shortcut does the same while audio is active. If there is interim speech, the app requests a final transcript first. During an original answer, a substantive question detected from system audio can interrupt it; a clear late continuation can replace its matching in-flight question once. Any partial answer is saved as interrupted in history. Detection uses a text heuristic, not speaker identification, and can be wrong. The last 15 completed or interrupted answers are available with **Prev** and **Next** in memory only. Review examples against your actual experience: the model may make mistakes. **Deepen Trade-offs** re-runs the question or screenshot. The **Meeting Notes** tab supports manual notes, summaries, and explicit exports. Screenshot images are not included in exports.

Up to five detected speech questions can wait in order while an answer is being generated. When the queue is full, additional questions are not queued and a warning displays the latest rejected question; submit it manually if needed. The warning remains until dismissed or the transcript is cleared.

Up to eight completed question-answer turns and 180 seconds of finalized system-audio transcript can provide context for later questions. Individual questions are limited to 60,000 characters and stored context answers to 50,000 characters. Older context may be shortened first to reduce request size; the active question is not clipped. A new completed screenshot replaces the earlier answer-turn context. **Clear context** clears both answer turns and system-audio context without deleting answer history; **Clear transcript** clears the display and pending speech, but not this separate context. Context is held in memory and cleared when the app exits.

Starting audio sends the selected audio source to Deepgram for transcription. Submitting a question sends it, the active profile and recent conversation text to the selected provider (including Groq); fallback can also send them to Gemini. A Deep text fallback sends the question and shortened profile, custom prompt, and prior conversation to Groq. This can include text derived from a screenshot, but the screenshot image is not resent for text follow-ups. Screenshot analysis sends the selected image and active profile to Gemini. Generating a meeting summary sends the session contents to Gemini. Don't capture or submit sensitive material unless you intend to share it with those providers.

## Overlay controls

- `Ctrl+Shift+H`: hide or show without focusing.
- `Ctrl+Shift+M`: toggle click-through; use the same shortcut to restore mouse interaction.
- `Ctrl+Shift+C`: collapse the answer or management view to the compact bar. Escape also collapses while the app is focused.
- `Ctrl+Shift+Arrow`: move the overlay 20 pixels without focusing it.
- `Ctrl+Shift+A`, `Ctrl+Shift+S`, and `Ctrl+Shift+X`: answer pending speech (or submit the typed question), capture and analyze a screenshot, or cancel the current stream.
- `Ctrl+Shift+R`: shorten the current answer with a work example.
- `Ctrl+Shift+P` or `Ctrl+Shift+Space`: pause or resume recording.
- `Ctrl+Shift+L`: lock or unlock the current answer.
- Drag the top bar to move the window, adjust opacity in the header, or use the close button to exit.

The six configurable action shortcuts can be changed in **Settings** using Electron accelerator syntax; collapse and arrow-key movement remain fixed. Shortcuts are saved locally. Shortcut registration can fail if another application uses a combination; the app reports unavailable shortcuts. Hide and click-through controls require their recovery shortcut to be registered. When the visibility shortcut is registered, the overlay requests removal from the Windows taskbar and Alt+Tab while remaining visible on the desktop; if the shortcut is unavailable, it stays on the taskbar for recovery. `Ctrl+Shift+H` hides the overlay from you too; press it again to show it. On macOS, use Command instead of Ctrl. Some workspace and content-protection behavior is platform-dependent.

## System audio and capture

The app starts as a compact bar. Use the audio dot to start or stop capture, Ask to type a question, the camera to capture the screen, and the notes or settings icons to open management. Open Notes and then **Live Q&A** to choose audio source, language, answer style, prompts, or region capture. The chevron and collapse shortcut return to the bar; the current answer remains available when expanded again.

**Microphone** is the default source. It uses the default Windows input device, including a headset microphone if selected in Windows sound settings; it does not directly capture audio playing in headphones. You can explicitly select system audio or system plus microphone. Auto-Q is available for microphone and system audio; combined mode disables it and requires manual submission. Allow microphone access in Windows privacy settings when needed. Set the language before starting and stop audio to change it. Select **Start audio** to request capture and **Stop audio** to finish it. **Pause** pauses the recorder and ignores incoming transcripts; already queued audio may still be sent, and the Deepgram connection remains open. **Connected** does not guarantee audible speech is being captured.

For system audio, a screen video track is required by `getDisplayMedia` and is stopped immediately; it is not sent to Deepgram. Audio is encoded as WebM/Opus and sent in approximately 250 ms chunks. The Deepgram key stays in the main process. The displayed transcript is held in memory for 60 seconds; select **Use transcript** to edit or submit it. Auto-Q displays interim text but submits only finalized speech. Each new transcript update resets the wait, so response timing depends on Deepgram rather than measured acoustic silence. In Settings, the wait, answer length, Deepgram endpointing (default 850 ms), and utterance end (default 2000 ms) persist across restarts; Deepgram timing changes apply on the next audio start. Detection is heuristic and may miss questions, especially in other languages, or submit conversational speech unexpectedly. Turn off Auto-Q to prevent automatic submission.

Text answers request 2–3 short speaking points followed by a detailed section in one stream. Settings offers Short, Balanced, and Detailed output limits: respectively 512, 1536, and 2048 tokens for text, and 2048, 4096, and 8192 for screenshots. Longer answers may take longer, consume more quota, and reach provider rate limits sooner. A notice and **Continue answer** button appear when a provider reports hitting the limit; nothing is continued automatically. Clicking the button sends the question and partial answer again, and resends the screenshot to Gemini for screenshot answers. It may incur additional quota or charges, and another output limit or provider failure is possible. Partial continuation text remains in the displayed answer and in-memory history if the request fails or is stopped. Completed continuations are also recorded as a new full-answer version in session exports. Providers may repeat content or fail to follow the requested format. First-token latency depends on the provider, network, and request; no sub-second response is guaranteed. Review generated content and resume examples for accuracy.

Use **Clear speech transcript** (the eraser in the compact bar) or **Clear transcript** in Live Q&A to empty the rolling transcript and cancel queued speech questions and pending auto-answers. A speech-filled question is cleared; independently edited questions are kept. **Clear** beside the question field empties only that field. New or delayed speech can still appear while audio is running. Use **Clear answer** in the expanded answer header to clear the displayed answer; an in-progress answer is cancelled. Answer history and conversation context remain available, and **Clear context** stays separate. None of these controls deletes meeting notes.

The connection retries with exponential backoff; audio during disconnection is not transcribed. Stopping capture attempts to flush final results. Only the application's main frame may request system-audio capture, and the request requires a user gesture. Windows loopback may include the app's own output; `restrictOwnAudio` is requested but is not guaranteed by Electron's loopback API. Stopping the video track may also stop audio on some systems; the app reports this if detected. System-audio capture is supported only on Windows. Obtain consent where required before capturing conversations.

The typed `captureScreen()` API captures the display under the pointer as a PNG data URL, bounded to 1920 by 1080 pixels. The overlay requests content protection, but it can still appear in screen sharing, app switchers, recordings, or other capture methods. Hiding it from the taskbar does not hide a separate PowerShell or terminal window. Test the actual sharing setup with a trusted participant before sharing; do not assume the overlay is invisible to others.

The capture buttons offer the full display, an explicitly selected window, a region drawn on the display preview, or the clipboard image. Captures are resized to at most 1280 pixels wide and encoded as JPEG at quality 80 before submission; small text may become less legible. The screenshot shortcut captures the full display directly; pasting an image outside an input also analyzes the clipboard image. For coding screenshots the model is asked to restate visible constraints, explain and justify an approach, provide Java code, complexity, a dry run, and edge cases. Generated solutions should be reviewed and tested; unreadable details may require clarification.

## Security notes

- Electron runs with context isolation, sandboxing, and Node integration disabled in the renderer.
- The preload exposes a small, typed IPC API rather than raw IPC access.
- The main process rejects IPC calls from other frames, denies new windows, and blocks renderer navigation.
- Do not add provider credentials to renderer code or `VITE_*` variables.

## GitHub Actions

The CI workflow runs format checking, lint, typecheck, unit tests, and build on Windows. The release workflow builds an unsigned Windows installer and attaches it to a GitHub Release when a `v*` tag is pushed. These workflows require the project to be pushed to a GitHub repository; they do not create one.
