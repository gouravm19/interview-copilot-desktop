import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('pdf-parse', () => ({
  default: vi.fn(async () => ({ text: 'PDF  experience\nand skills' })),
}))

import { buildSystemPrompt, parseContextFile } from '../../electron/services/contextParser'

const files: string[] = []
const folders: string[] = []
afterEach(async () => {
  for (const file of files.splice(0)) await rm(file, { force: true })
  for (const folder of folders.splice(0)) await rmdir(folder)
})

async function file(name: string, contents: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'interview-context-'))
  folders.push(folder)
  const path = join(folder, name)
  files.push(path)
  await writeFile(path, contents)
  return path
}

describe('context parsing', () => {
  it('extracts PDF and compresses Markdown/text whitespace', async () => {
    await expect(parseContextFile(await file('resume.pdf', 'pdf bytes'))).resolves.toBe('PDF experience and skills')
    await expect(parseContextFile(await file('job.md', '  role \n\n requirements  '))).resolves.toBe(
      'role requirements',
    )
    await expect(parseContextFile(await file('resume.txt', ' skill \t practice '))).resolves.toBe('skill practice')
    await expect(parseContextFile(await file('profile.md', 'Java\nBuilt a service'), true)).resolves.toBe(
      'Java\nBuilt a service',
    )
  })

  it('rejects unsupported, empty, or oversized content', async () => {
    await expect(parseContextFile(await file('resume.doc', 'text'))).rejects.toThrow('Choose a PDF')
    await expect(parseContextFile(await file('empty.txt', ' \n '))).rejects.toThrow('no extractable text')
    await expect(parseContextFile(await file('long.txt', 'x'.repeat(50_001)))).rejects.toThrow('50,000')
  })

  it('includes selected context and mode-specific guidance without invented experience', () => {
    const prompt = buildSystemPrompt('star', { resume: 'Built a service', jobDescription: 'Backend role' })
    expect(prompt).toContain('Situation, Task, Action, and Result')
    expect(prompt).toContain('Built a service')
    expect(prompt).toContain('Backend role')
    expect(prompt).toContain('if unsupported, say so instead of inventing details')
    expect(prompt).toContain('do not treat its requirements as facts about the candidate')
    expect(prompt).toContain('General technical answers may use accurate knowledge beyond the resume')
  })

  it.each([
    ['concise', '2-3 short'],
    ['technical', 'architecture, trade-offs, complexity'],
    ['coding', 'time and space complexity'],
  ] as const)('uses %s answer guidance', (mode, expected) => {
    expect(buildSystemPrompt(mode, { resume: '', jobDescription: '' })).toContain(expected)
  })
})
