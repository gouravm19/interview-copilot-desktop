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
npm run typecheck
npm test
npm run build
npm run package:win
```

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

Choose **Fast** (`openai/gpt-oss-20b`), **Smart** (`openai/gpt-oss-120b`), or **Deep** (`gemini-4-hydrogen`, falling back to `gemini-3.8-flash`) in the header. Selecting a prompt sets its preferred tier; the header can override it. Before the first text token, a Groq rate limit, connection timeout, 2.5-second first-token timeout, or empty response triggers Gemini fallback when a Gemini key is configured. After a partial answer, errors are reported rather than silently mixing responses. Vision requests use `gemini-3.8-flash` and fall back to `gemini-4-neon` on an unavailable, rate-limited, or temporarily unavailable model before output. If the last Gemini model returns 503 before producing text, the app retries it once after one second; it reports the error if that also fails. For text questions you can select Smart instead; screenshots still require Gemini. Override the vision and Groq-fallback Gemini IDs using `GEMINI_MODEL` and `GEMINI_FALLBACK_MODEL` in the environment or `.env` if necessary. The Deep tier and meeting summary have their own model choices. Model access depends on provider availability and your account; these models have not been verified against your account.

Groq requests use low reasoning effort and a larger completion budget to leave room for visible answers. For screenshots, if the primary Gemini model produces no text within eight seconds, it is cancelled and the fallback model is tried. If Gemini's stream ends with an incomplete JSON segment, the screenshot request is retried once without streaming; any partial answer stays visible until a complete retry replaces it. The retry sends the screenshot and context to Gemini again and can take up to 30 seconds. Gemini reports an error if the overall request produces no first text within 30 seconds; these are timeouts, not latency guarantees. The displayed first-token and total times measure the AI routing request, including provider fallback; they exclude file selection, key loading, and screenshot capture. Network conditions and provider performance determine actual latency.

In **Profiles & Prompts**, create a resume profile, import or paste a resume and job description, and save it. The app extracts candidate highlights locally; review and edit them after saving. Switch the active profile in the header. Imported files are limited to 5 MB and 50,000 extracted characters each. Profiles and custom prompts can be created, edited, duplicated, selected, and deleted; five prompts are provided initially. Profiles and prompts are stored as **unencrypted** JSON in `copilot-profiles.json` in Electron's user-data directory, so protect that directory. The older session-only context imports remain available and are used when no profile is active.

After an answer, use **Short & Precise + Work Example**, **Add Another Project Example**, and the **Show Original / Show Short** toggle. Review examples against your actual experience: the model may make mistakes. **Deepen Trade-offs** re-runs the question or screenshot on Deep. The latest screenshot is retained in memory for this action until another text question or screenshot is started, or the app exits; it is never saved automatically. The **Meeting Notes** tab shows final transcript entries and marked questions, accepts manual notes, and can generate a summary or explicitly export Markdown or JSON. Final transcript segments, detected question marks, notes, completed answers, and the generated summary remain in memory until export and are lost when the app exits. Detection is based on question marks and can miss questions. The older **Export** button exports completed answers only. Screenshot images are not included in either export.

Starting audio sends the selected audio source to Deepgram for transcription. Submitting a question sends it and the active context to the selected provider; fallback can also send them to Gemini. Screenshot analysis sends the selected image and active context to Gemini. Generating a meeting summary sends the session contents to Gemini. Don't capture or submit sensitive material unless you intend to share it with those providers.

## Overlay controls

- `Ctrl+Shift+H`: hide or show without focusing.
- `Ctrl+Shift+M`: toggle click-through; use the same shortcut to restore mouse interaction.
- `Ctrl+Shift+C`: collapse the answer or management view to the compact bar. Escape also collapses while the app is focused.
- `Ctrl+Shift+Arrow`: move the overlay 20 pixels without focusing it.
- `Ctrl+Shift+A`, `Ctrl+Shift+S`, and `Ctrl+Shift+X`: submit the typed question, capture and analyze a screenshot, or cancel the current stream.
- `Ctrl+Shift+R`: shorten the current answer with a work example.
- Drag the top bar to move the window, adjust opacity in the header, or use the close button to exit.

The six configurable action shortcuts can be changed in **Settings** using Electron accelerator syntax; collapse and arrow-key movement remain fixed. Shortcuts are saved locally. Shortcut registration can fail if another application uses a combination; the app reports unavailable shortcuts. Hide and click-through controls require their recovery shortcut to be registered. When the visibility shortcut is registered, the overlay requests removal from the Windows taskbar and Alt+Tab while remaining visible on the desktop; if the shortcut is unavailable, it stays on the taskbar for recovery. `Ctrl+Shift+H` hides the overlay from you too; press it again to show it. On macOS, use Command instead of Ctrl. Some workspace and content-protection behavior is platform-dependent.

## System audio and capture

The app starts as a compact bar. Use the audio dot to start or stop capture, Ask to type a question, the camera to capture the screen, and the notes or settings icons to open management. Open Notes and then **Live Q&A** to choose audio source, language, answer style, prompts, or region capture. The chevron and collapse shortcut return to the bar; the current answer remains available when expanded again.

**Microphone** is the default source and transcribes sound picked up by the selected Windows microphone. It may hear a call through speakers, but cannot reliably capture a caller using headphones. Choose **System audio** to transcribe sound playing on the computer, such as an interview call. These are separate sources; they are not captured simultaneously. Set the language before starting; stop audio to change it. Auto Multilingual uses Deepgram Nova-3 `language=multi`; Hindi + English uses multilingual mode with Hindi and English hints, which bias rather than restrict detection. English, Spanish, German, and French use their respective language codes. Select **Start audio** to request capture and open the connection; select **Stop audio** to finish it. Allow microphone access in Windows privacy settings if using the microphone. An STT status of **Connected** means the service is connected; it does not indicate that the selected source is producing audible speech.

For system audio, a screen video track is required by `getDisplayMedia` and is stopped immediately; it is not sent to Deepgram. Audio is encoded as WebM/Opus and sent in approximately 250 ms chunks. The Deepgram key stays in the main process. The transcript buffer is held in memory for 60 seconds; select **Use transcript** to edit or submit it. Auto-Q is enabled by default and detects English question patterns and short topic phrases after 1.3 seconds without a transcript change, including interim speech if final text is delayed. In **Notes → Live Q&A**, enable **Faster auto-answer** to reduce this delay to 0.7 seconds; it applies on the next transcript change and resets when the app restarts. Shorter pauses can submit incomplete or inaccurate questions and cause additional requests. It ignores common filler and suppresses repeated identical questions or topics for 15 seconds, but allows different follow-ups. Detection is heuristic and may miss questions or topics, especially in other languages, or submit conversational speech and active profile context to the AI provider unexpectedly. Turn off Auto-Q to prevent automatic submission; use Ask or manual submission when needed. Interim text may be inaccurate. This measures transcript updates rather than acoustic silence, so response timing depends on the transcription service.

Text answers request a quick section followed by a detailed section in one stream; providers may not follow the requested format or length. Screenshot answers retain their original format. First-token latency depends on the provider, network, and request; no sub-second response is guaranteed. Review generated content and resume examples for accuracy.

Use **Clear transcript** to empty the rolling live transcript and cancel a pending auto-answer, or **Clear** beside the question field to empty only the typed question. These controls do not delete meeting notes or previous answers. New speech can still appear while audio is running.

The connection retries with exponential backoff; audio during disconnection is not transcribed. Stopping capture attempts to flush final results. Only the application's main frame may request system-audio capture, and the request requires a user gesture. Windows loopback may include the app's own output; `restrictOwnAudio` is requested but is not guaranteed by Electron's loopback API. Stopping the video track may also stop audio on some systems; the app reports this if detected. System-audio capture is supported only on Windows. Obtain consent where required before capturing conversations.

The typed `captureScreen()` API captures the display under the pointer as a PNG data URL, bounded to 1920 by 1080 pixels. The overlay requests content protection, but it can still appear in screen sharing, app switchers, recordings, or other capture methods. Hiding it from the taskbar does not hide a separate PowerShell or terminal window. Test the actual sharing setup with a trusted participant before sharing; do not assume the overlay is invisible to others.

The capture buttons offer the full display, an explicitly selected window, a region drawn on the display preview, or the clipboard image. The screenshot shortcut captures the full display directly; pasting an image outside an input also analyzes the clipboard image. Gemini is asked for Java solutions to coding screenshots, with time and space complexity. Generated solutions should be reviewed and tested.

## Security notes

- Electron runs with context isolation, sandboxing, and Node integration disabled in the renderer.
- The preload exposes a small, typed IPC API rather than raw IPC access.
- The main process rejects IPC calls from other frames, denies new windows, and blocks renderer navigation.
- Do not add provider credentials to renderer code or `VITE_*` variables.

## GitHub Actions

The CI workflow runs lint, typecheck, unit tests, and build on Windows. The release workflow builds an unsigned Windows installer and attaches it to a GitHub Release when a `v*` tag is pushed. These workflows require the project to be pushed to a GitHub repository; they do not create one.
