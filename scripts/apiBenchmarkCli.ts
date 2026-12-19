import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { measureStream, median, SAMPLE_QUESTION, type BenchmarkModel, type BenchmarkResult } from './apiBenchmark.ts'

async function readKey(label: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error('Run this tester in an interactive terminal.')
  process.stdout.write(`${label} (input hidden): `)
  const hidden = new Writable({
    write(_chunk, _encoding, callback) {
      callback()
    },
  })
  const prompt = createInterface({ input: process.stdin, output: hidden, terminal: true })
  try {
    const key = (await prompt.question('')).trim()
    if (!key) throw new Error(`${label} is required.`)
    return key
  } finally {
    prompt.close()
    process.stdout.write('\n')
  }
}

async function main(): Promise<void> {
  console.log('API speed tester: 3 requests per model. API usage and rate limits apply.')
  console.log('Keys are used only for this run and are not saved. Revoke any previously exposed keys first.')
  console.log(`The same public sample question is sent to NVIDIA and Groq: "${SAMPLE_QUESTION}"`)
  console.log('No audio, screenshots, saved app keys, or profile data are sent.')
  const nvidiaKey = await readKey('NVIDIA API key')
  const groqKey = await readKey('Groq API key')
  const models: BenchmarkModel[] = [
    {
      label: 'NVIDIA Kimi K3.1 Pro',
      url: 'https://integrate.api.nvidia.com/v1/chat/completions',
      model: 'moonshotai/kimi-k3.1-pro',
      key: nvidiaKey,
      reasoningEffort: 'low',
    },
    {
      label: 'Groq Fast',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      model: 'openai/gpt-oss-20b',
      key: groqKey,
    },
    {
      label: 'Groq Smart',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      model: 'openai/gpt-oss-120b',
      key: groqKey,
    },
  ]
  const results = new Map<string, BenchmarkResult[]>(models.map((model) => [model.label, []]))
  let failures = 0
  for (let round = 0; round < 3; round++) {
    const order = [...models.slice(round), ...models.slice(0, round)]
    for (const model of order) {
      try {
        const result = await measureStream(model)
        results.get(model.label)?.push(result)
        console.log(
          `${model.label}, run ${round + 1}: first text ${Math.round(result.firstTextMs)} ms, complete ${Math.round(result.totalMs)} ms, ${result.outputCharacters} characters`,
        )
      } catch (error) {
        failures++
        const message =
          error instanceof Error && (/^HTTP \d{3}$/.test(error.message) || error.message.startsWith('Provider '))
            ? error.message
            : 'network error or 45-second timeout'
        console.error(`${model.label}, run ${round + 1}: ${message}.`)
      }
    }
  }
  console.log('\nMedian first-visible-text time (successful runs only):')
  for (const model of models) {
    const values = results.get(model.label) ?? []
    console.log(
      `${model.label}: ${values.length ? `${Math.round(median(values.map((value) => value.firstTextMs)))} ms` : 'no successful results'} (${values.length}/3 successful)`,
    )
  }
  console.log('These results exclude speech recognition and do not measure answer accuracy or token quotas.')
  if (failures) process.exitCode = 1
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error &&
      (error.message.endsWith('is required.') || error.message === 'Run this tester in an interactive terminal.')
      ? error.message
      : 'Tester stopped unexpectedly.',
  )
  process.exitCode = 1
})
