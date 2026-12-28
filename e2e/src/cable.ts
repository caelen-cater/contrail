/** A second network on this computer, behind a cable that can be pulled out. Takes root, and Linux. */
import { $ } from 'bun'
import { NotHere } from './world.ts'

const HERE = '10.213.7.1'
const THERE = '10.213.7.2'

export class Cable {
  readonly #name = `contrail-${process.pid}`
  readonly #end = `ct${process.pid}`
  /** Words that go in front of a program to have it run there. */
  readonly through = ['ip', 'netns', 'exec', this.#name]

  private constructor() {}

  static async lay(): Promise<Cable> {
    if (process.platform !== 'linux' || process.getuid?.() !== 0) throw new NotHere('it takes root to make a second network')
    const cable = new Cable()
    const [name, end] = [cable.#name, cable.#end]
    await $`ip netns add ${name}`.quiet()
    await $`ip link add ${end} type veth peer name wifi netns ${name}`.quiet()
    await $`ip addr add ${HERE}/24 dev ${end}`.quiet()
    await $`ip link set ${end} up`.quiet()
    await $`ip -n ${name} link set lo up`.quiet()
    await cable.plug()
    return cable
  }

  async plug(): Promise<void> {
    await $`ip -n ${this.#name} addr add ${THERE}/24 dev wifi`.quiet()
    await $`ip -n ${this.#name} link set wifi up`.quiet()
    await $`ip -n ${this.#name} route replace default via ${HERE}`.quiet()
  }

  /** As a laptop loses its Wi-Fi: the address goes too. */
  async pull(): Promise<void> {
    await $`ip -n ${this.#name} addr flush dev wifi`.quiet()
    await $`ip -n ${this.#name} link set wifi down`.quiet()
  }

  async remove(): Promise<void> {
    await $`ip netns del ${this.#name}`.quiet().nothrow()
    await $`ip link del ${this.#end}`.quiet().nothrow()
  }
}
