/** Gives an app one command and prints what it answers: `tell.ts 9100 state`. `link` waits until there is one, and a sky behind it. */
import { onPort } from './puppet.ts'

const [port, ...words] = process.argv.slice(2)
const puppet = await onPort(Number(port))
if (words[0] === 'link') {
  let last = 'there is no link'
  for (let i = 0; i < 100; i++) {
    const { link, sky } = await puppet.tell('state') as { link?: string; sky?: { picture: boolean; living: boolean } }
    if (link && (!sky || sky.picture || sky.living)) { console.log(link); process.exit(0) }
    if (link) last = 'there is a link, and no sky'
    await Bun.sleep(300)
  }
  console.error(last)
  process.exit(1)
}
console.log(JSON.stringify(await puppet.tell(words.join(' ')), null, 1))
process.exit(0)
