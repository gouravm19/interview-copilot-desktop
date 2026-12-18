# Project instructions

- Use strict TypeScript and keep shared renderer/main contracts in `src/types`.
- Keep Electron `contextIsolation` enabled, `nodeIntegration` disabled, and the preload sandboxed.
- Expose narrow, typed IPC methods through `electron/preload.ts`; never expose `ipcRenderer` or Node APIs directly.
- Keep provider credentials and API clients in the Electron main process. Never put secrets in renderer code or Vite-exposed environment variables.
- Cancel superseded AI requests with `AbortController` and correlate streaming events by request ID.
- Keep Deepgram credentials in the main process; only capture system audio after an explicit user action.
- Restart the WebM recorder after a transcription reconnect so each connection receives a new container header.
- Preserve the renderer's responsive layout and accessible labels when changing UI.
- Run `npm run typecheck`, `npm test`, and `npm run build` for changes that affect application code.
- Treat sub-second response times as a goal to measure, not a guarantee.
