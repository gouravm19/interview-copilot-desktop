import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { ProfileCommand } from '../../src/types/ipc'
import { parseContextFile } from '../services/contextParser'
import type { ProfileStore } from '../services/profileStore'

export function registerProfileHandlers(
  requireOverlay: (event: IpcMainInvokeEvent) => BrowserWindow,
  store: ProfileStore,
): void {
  ipcMain.handle('profiles:manage', (event, command: unknown) => {
    requireOverlay(event)
    return store.execute(command as ProfileCommand)
  })
  ipcMain.handle('profiles:import-document', async (event) => {
    const window = requireOverlay(event)
    const result = await dialog.showOpenDialog(window, {
      title: 'Select resume or job description',
      properties: ['openFile'],
      filters: [{ name: 'Documents', extensions: ['pdf', 'md', 'txt'] }],
    })
    if (result.canceled || !result.filePaths[0]) return null
    return parseContextFile(result.filePaths[0], true)
  })
}
