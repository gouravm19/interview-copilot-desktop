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

Choose **Fast** (`openai/gpt-oss-20b`), **Smart** (`openai/gpt-oss-120b`), or **Deep** (`gemini-3.6-flash`, falling back to `gemini-4-hydrogen`) in the header. Selecting a prompt sets its preferred tier; the header can override it. For Fast/Smart live text questions, Groq starts first; if no text appears within one second, Gemini also starts when configured and not in fallback cooldown. The first provider to produce text wins and the other is cancelled. If neither produces text within eight seconds of the request, the app reports a timeout; use **Retry question** for a text question or **Continue answer** again for a continuation. The deadline only applies to first text, not the rest of the answer. Smart can also try Groq Fast after a 2.5-second first-text timeout, connection timeout, HTTP 429 or 5xx. After HTTP 413, Smart can try Fast, and Fast can retry once, if the profile or previous answers can be shortened; the current question is unchanged. The app does not resend an oversized payload unchanged. Fast/Smart can fall back to Gemini immediately for retryable Groq failures. A missing or HTTP 401-rejected Groq key also falls back to configured Gemini before text is emitted, with a warning to update the Groq key. Authentication failures do not start a Groq rate-limit cooldown. Recovery is labeled **Groq Fast recovery** or **Gemini fallback**; provider errors are logged in the main-process console, while the app warns if context is shortened. If recovery fails, the app displays the error. Parallel requests and retries can consume additional quota or incur charges.

Live Gemini fallback can switch to the configured second model before output after a timeout, HTTP 404, 429, or 5xx. Its first model has a three-second first-text limit; the second model and a possible one-second-delayed HTTP 503 retry share the remaining eight-second overall first-text deadline. Two fallback 503s/timeouts within 60 seconds open a 45-second, in-memory cooldown that also suppresses the parallel Gemini attempt. Groq is still tried, and a Groq HTTP 413, 429, 401, or missing Groq key can still trigger Gemini fallback for that question. Other Gemini fallbacks fail fast until the cooldown expires. Deep text requests can switch to Groq Fast on Gemini 429/5xx errors or after 6.5 seconds without text, when a Groq key is configured; the answer is marked **Groq Fast fallback**. Text recovery does not switch after partial output or cancellation. Screenshots and meeting summaries do not use the live Gemini fallback cooldown; screenshots remain Gemini-only and use `gemini-3.5-flash-lite`, then `gemini-3.6-flash`, then `gemini-3.8-flash` on retryable failures. Deepening a screenshot starts with `gemini-3.6-flash`, followed by `gemini-3.8-flash` and `gemini-3.5-flash-lite`. Groq-fallback Gemini models can be overridden with `GEMINI_MODEL` and `GEMINI_FALLBACK_MODEL`; those variables do not change the screenshot chains. Model access depends on provider availability and your account.

Groq requests use low reasoning effort and keep the system instructions and profile as a stable prefix; conversation context and the current question follow separately. Provider caching and reduced quota usage are not guaranteed. On Smart HTTP 429, the app cools that model down for the provider's `retry-after` seconds, or 60 seconds when absent or invalid. On a Smart HTTP 413 with `rate_limit_exceeded`, it also uses a valid positive `retry-after` for cooldown; other 413 errors do not start a cooldown. Subsequent live Smart questions start with Fast during the cooldown. “Manual model setting” describes the primary selection and does not disable automatic fallback. The main-process console logs rate-limit headers, routing, finish reason, and provider-reported prompt, completion, cached, and reasoning token counts once per completed stream when available; it does not log questions or profile text. Incomplete streams may not include usage. On HTTP 413 or 429, recovery uses shorter prior context and profile details; the active question is unchanged. It does not retry an oversized request unchanged if there is no smaller context. Shortening does not guarantee a request fits the provider's token or rate limits; clear context, shorten the profile or question, wait for quota, or check your plan if needed. Other Gemini attempts wait up to 12 seconds for the first model and 15 seconds for subsequent models, within an overall first-text limit of 30 seconds for text or 40 seconds for screenshots, except for the Deep fast-fail path described above. If a screenshot stream ends with incomplete JSON, the app retries without streaming; if that retry returns HTTP 404, 429, or 5xx, it tries each remaining screenshot model once without streaming. Partial text stays visible until a completed retry replaces it. Each retry resends the screenshot to Gemini and may consume quota or incur charges. Provider overload and quota limits can still prevent an answer. These are timeouts, not latency guarantees. Use **Test Keys & Latency** in Settings to send a generic test question, synthetic image, and a Deepgram connection test; no actual audio, screenshots, or profile data are sent.

In **Profiles & Prompts**, create a resume profile, import or paste a resume and job description, and save it. The app extracts candidate highlights locally; review and edit them after saving. Switch the active profile in the header. Imported files are limited to 5 MB and 50,000 extracted characters each. Profiles and custom prompts can be created, edited, duplicated, selected, and deleted; five prompts are provided initially. Profiles and prompts are stored as **unencrypted** JSON in `copilot-profiles.json` in Electron's user-data directory, so protect that directory. The older session-only context imports remain available and are used when no profile is active.

After an answer, use **Short & Precise + Work Example**, **Add Another Project Example**, and the **Show Original / Show Short** toggle. Answers auto-lock by default, but Auto-Q follow-ups still start automatically. Choose a question wait of Fast (1.2 seconds), Balanced (2 seconds, default), or Patient (3 seconds); unfinished speech adds another second. **Answer Now** flushes finalized pending speech, and the answer shortcut does the same while audio is active. If there is interim speech, the app requests a final transcript first. During an original answer, a substantive question detected from system audio can interrupt it; a clear late continuation can replace its matching in-flight question once. Any partial answer is saved as interrupted in history. Detection uses a text heuristic, not speaker identification, and can be wrong. The last 15 completed or interrupted answers are available with **Prev** and **Next** in memory only. Review examples against your actual experience: the model may make mistakes. **Deepen Trade-offs** re-runs the question or screenshot. The **Meeting Notes** tab supports manual notes, summaries, and explicit exports. Screenshot images are not included in exports.

If an original answer fails or is cancelled after text appears, the partial answer remains visible and is saved as incomplete in history; the earlier answer remains accessible with **Prev**. If no replacement text arrived, the previous answer remains visible.

Dismissible notifications, including shortened-context warnings, disappear after three seconds. Ongoing recovery status, queued questions, and answer-completion controls remain visible while relevant.

Up to five detected speech questions can wait in order while an answer is being generated. When the queue is full, additional questions are not queued and a warning displays the latest rejected question; submit it manually if needed. The warning remains until dismissed or the transcript is cleared.

Up to eight completed question-answer turns and 180 seconds of finalized system-audio transcript can provide context for later questions. Individual questions are limited to 60,000 characters and stored context answers to 50,000 characters. Older context may be shortened first to reduce request size; the active question is not clipped. A new completed screenshot replaces the earlier answer-turn context. **Clear context** clears both answer turns and system-audio context without deleting answer history; **Clear transcript** clears the display and pending speech, but not this separate context. Context is held in memory and cleared when the app exits.

Starting audio sends the selected audio source to Deepgram for transcription. Submitting a question sends it, the active profile and recent conversation text to the selected provider (including Groq); for Fast/Smart live text, a parallel attempt or fallback can also send them to Gemini before Groq has failed. A Deep text fallback sends the question and shortened profile, custom prompt, and prior conversation to Groq. This can include text derived from a screenshot, but the screenshot image is not resent for text follow-ups. Screenshot analysis sends the selected image and active profile to Gemini. Generating a meeting summary sends the session contents to Gemini. Don't capture or submit sensitive material unless you intend to share it with those providers.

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

**Microphone** is the default source. In Live Q&A, choose **Microphone / headset mic** and select **Windows default input** or use **Refresh microphones** to select a specific device. If device names are hidden, allow microphone access, stop audio, and refresh the list. Microphone capture does not directly capture audio playing in headphones; avoid selecting a Windows loopback or stereo-mix input when you want only your voice. **Interviewer only (system audio)** captures Windows loopback, including supported headphone playback. Check the call app's output device and Windows default output; non-default outputs and some Bluetooth configurations may not be captured. **System + microphone** mixes both and requires manual submission with **Answer Now**. Allow microphone access in Windows privacy settings when needed. Set the language before starting and stop audio to change it. Select **Start audio** to request capture and **Stop audio** to finish it. **Pause** pauses the recorder and ignores incoming transcripts; already queued audio may still be sent, and the Deepgram connection remains open. **Connected** only confirms the transcription connection; it does not guarantee audible speech is being captured.

For system audio, a screen video track is required by `getDisplayMedia`. It is disabled while capturing and stopped when audio stops; it is not sent to Deepgram. Audio is encoded as WebM/Opus and sent in approximately 250 ms chunks. The Deepgram key stays in the main process. The displayed transcript is held in memory for 60 seconds; select **Use transcript** to edit or submit it. Auto-Q normally submits finalized speech. If interim text stops changing without a final result, it can be submitted after the selected pause plus three seconds, with a warning that the text may be inaccurate; unfinished phrases add another second. **Answer Now** requests finalization first and uses interim text if the response is empty or does not arrive within two seconds. Check provisional questions for errors. Matching late final text is not submitted again. When finalized speech is not recognized as a question, **Answer Now** can submit that latest phrase until new speech replaces it or the transcript is cleared. In Settings, the wait, answer length, Deepgram endpointing (default 850 ms), and utterance end (default 2000 ms) persist across restarts; Deepgram timing changes apply on the next audio start. Detection is heuristic and may miss questions, especially in other languages, or submit conversational speech unexpectedly. Turn off Auto-Q to prevent automatic submission.

Text answers request 2–3 short speaking points followed by a detailed section in one stream. Settings offers Short, Balanced, and Detailed output limits: respectively 512, 1536, and 2048 tokens for text, and 2048, 4096, and 8192 for screenshots. Longer answers may take longer, consume more quota, and reach provider rate limits sooner. A notice and **Continue answer** button appear when a provider reports hitting the limit, including when only the short section was returned; nothing is continued automatically. Clicking the button sends the question and partial answer again, and resends the screenshot to Gemini for screenshot answers. It may incur additional quota or charges, and another output limit or provider failure is possible. Partial continuation text remains in the displayed answer and in-memory history if the request fails or is stopped. Completed continuations are also recorded as a new full-answer version in session exports. Providers may repeat content or fail to follow the requested format. First-token latency depends on the provider, network, and request; no sub-second response is guaranteed. Review generated content and resume examples for accuracy.

Use **Clear speech transcript** (the eraser in the compact bar) or **Clear transcript** in Live Q&A to empty the rolling transcript and cancel queued speech questions and pending auto-answers. A speech-filled question is cleared; independently edited questions are kept. **Clear** beside the question field empties only that field. New or delayed speech can still appear while audio is running. Use **Clear answer** in the expanded answer header to clear the displayed answer; an in-progress answer is cancelled. Answer history and conversation context remain available, and **Clear context** stays separate. None of these controls deletes meeting notes.

The connection retries with exponential backoff; audio during disconnection is not transcribed. Stopping capture attempts to flush final results. Only the application's main frame may request system-audio capture, and the request requires a user gesture. Windows loopback may include the app's own output; `restrictOwnAudio` is requested but is not guaranteed by Electron's loopback API. If an audio device disconnects or changes, restart capture. System-audio capture is supported only on Windows. Obtain consent where required before capturing conversations.

The typed `captureScreen()` API captures the display under the pointer as a PNG data URL, bounded to 1920 by 1080 pixels. The overlay requests content protection, but it can still appear in screen sharing, app switchers, recordings, or other capture methods. Hiding it from the taskbar does not hide a separate PowerShell or terminal window. Test the actual sharing setup with a trusted participant before sharing; do not assume the overlay is invisible to others.

The capture buttons offer the full display, an explicitly selected window, a region drawn on the display preview, or the clipboard image. Captures are resized to at most 1280 pixels wide and encoded as JPEG at quality 80 before submission; small text may become less legible. The screenshot shortcut captures the full display directly; pasting an image outside an input also analyzes the clipboard image. For coding screenshots the model is asked to restate visible constraints, explain and justify an approach, provide Java code, complexity, a dry run, and edge cases. Generated solutions should be reviewed and tested; unreadable details may require clarification.

## Security notes

- Electron runs with context isolation, sandboxing, and Node integration disabled in the renderer.
- The preload exposes a small, typed IPC API rather than raw IPC access.
- The main process rejects IPC calls from other frames, denies new windows, and blocks renderer navigation.
- Do not add provider credentials to renderer code or `VITE_*` variables.

## GitHub Actions

The CI workflow runs format checking, lint, typecheck, unit tests, and build on Windows. The release workflow builds an unsigned Windows installer and attaches it to a GitHub Release when a `v*` tag is pushed. These workflows require the project to be pushed to a GitHub repository; they do not create one.
