/** The conformance suite, for whoever does what it asks a person to do. */
import { spawn } from 'bun'
import { ROOT } from './world.ts'

/** Runs the suite, and passes on every line it says. */
export async function suite(words: string[], heard: (line: string) => void): Promise<number> {
  const run = spawn(['bun', 'spec/conformance/src/main.ts', ...words], { cwd: ROOT, stdout: 'pipe', stderr: 'inherit', stdin: 'pipe' })
  let rest = ''
  for await (const chunk of run.stdout.pipeThrough(new TextDecoderStream())) {
    process.stdout.write(chunk)
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()!
    lines.forEach(heard)
  }
  return run.exited
}
