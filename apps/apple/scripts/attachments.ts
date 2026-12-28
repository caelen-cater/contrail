/** Gives the pictures that a test of the remote has taken the names it gave them: `attachments.ts <exported> <to>`. */
import { join } from 'node:path'

interface Attachment { exportedFileName: string; suggestedHumanReadableName?: string }
const [from, to] = process.argv.slice(2) as [string, string]
for (const { attachments } of await Bun.file(join(from, 'manifest.json')).json() as { attachments: Attachment[] }[]) {
  for (const { exportedFileName, suggestedHumanReadableName } of attachments) {
    if (exportedFileName.endsWith('.png')) await Bun.write(join(to, `tv-remote-${suggestedHumanReadableName?.split('_')[0] ?? exportedFileName}.png`), Bun.file(join(from, exportedFileName)))
  }
}
