/** Gives an app one command and prints what it answers: `tell.ts 9100 state`. `link` waits until there is one. */
import { onPort } from './puppet.ts'

const [port, ...words] = process.argv.slice(2)
const puppet = await onPort(Number(port))
if (words[0] === 'link') {
  for (let i = 0; i < 100; i++) {
    const { link } = await puppet.tell('state')
    if (link) { console.log(link); process.exit(0) }
    await Bun.sleep(300)
  }
  console.error('there is no link')
  process.exit(1)
}
console.log(JSON.stringify(await puppet.tell(words.join(' ')), null, 1))
process.exit(0)
