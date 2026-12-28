/** Gives the pictures that a test has taken the names it gave them: `attachments.ts <exported> <to> <what they begin with>`. */
import { join } from 'node:path'

interface Attachment { exportedFileName: string; suggestedHumanReadableName?: string }
const [from, to, set] = process.argv.slice(2) as [string, string, string]
for (const { attachments } of await Bun.file(join(from, 'manifest.json')).json() as { attachments: Attachment[] }[]) {
  for (const { exportedFileName, suggestedHumanReadableName } of attachments) {
    if (exportedFileName.endsWith('.png')) await Bun.write(join(to, `${set}-${suggestedHumanReadableName?.split('_')[0] ?? exportedFileName}.png`), Bun.file(join(from, exportedFileName)))
  }
}
