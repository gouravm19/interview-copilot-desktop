import { writeFile } from 'node:fs/promises'
import type { AnswerMode } from '../../src/types/ipc'

export interface SessionEntry {
  question: string
  answer: string
  mode: AnswerMode
  timestamp: string
}

export function formatSession(entries: readonly SessionEntry[]): string {
  return [
    '# Interview session',
    ...entries.map((entry, index) =>
      [
        `## ${index + 1}. ${entry.timestamp}`,
        `**Mode:** ${entry.mode}`,
        '### Question',
        entry.question,
        '### Answer',
        entry.answer,
      ].join('\n\n'),
    ),
    '',
  ].join('\n\n')
}

export async function exportSession(path: string, entries: readonly SessionEntry[]): Promise<void> {
  await writeFile(path, formatSession(entries), 'utf8')
}
