/** The sound and the pictures of a Linux desktop: PipeWire of its own, with two sets of speakers that nobody hears. */
import { $, spawn, type Subprocess } from 'bun'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pitch } from './sound.ts'
import { environment, lines, NotHere, NotRun, TARGET, until, WINDOWS, type World } from './world.ts'

export const SPEAKERS = 'speakers'
export const TV = 'tv'

const PORTAL = join(TARGET, 'debug/examples/portal')

export class PipeWire {
  readonly env: Record<string, string>
  readonly #world: World

  private constructor(world: World, env: Record<string, string>) {
    this.#world = world
    this.env = env
  }

  static async start(world: World): Promise<PipeWire> {
    if (WINDOWS) throw new NotHere('PipeWire is for Linux')
    for (const program of ['pipewire', 'wireplumber', 'pipewire-pulse', 'pactl', 'parec', 'pw-dump', 'dbus-daemon', 'gst-launch-1.0']) {
      if (!Bun.which(program)) throw new NotRun(`${program} is not installed`)
    }
    const folder = join(world.folder, 'run')
    const config = join(folder, 'config/wireplumber/bluetooth.lua.d')
    mkdirSync(config, { recursive: true, mode: 0o700 })
    // It wants a login manager for the radios, and ends without one.
    await Bun.write(join(config, '51-none.lua'), 'bluez_monitor.enabled = false\nbluez_midi_monitor.enabled = false\nbluez_monitor.properties["with-logind"] = false\n')
    const env = environment({
      ...process.env, WAYLAND_DISPLAY: undefined, DISPLAY: undefined, XDG_RUNTIME_DIR: folder, XDG_CONFIG_HOME: join(folder, 'config'), XDG_STATE_HOME: join(folder, 'state'),
      DBUS_SESSION_BUS_ADDRESS: `unix:path=${folder}/bus`, PULSE_SERVER: `unix:${folder}/pulse/native`,
    })
    const audio = new PipeWire(world, env)
    audio.run('bus', ['dbus-daemon', '--session', `--address=${env.DBUS_SESSION_BUS_ADDRESS}`, '--nofork'])
    await until('the bus', () => Bun.file(`${folder}/bus`).stat().then(() => true))
    audio.run('pipewire', ['pipewire'])
    await until('PipeWire', () => Bun.file(`${folder}/pipewire-0`).stat().then(() => true))
    audio.run('wireplumber', ['wireplumber'])
    audio.run('pulse', ['pipewire-pulse'])
    await until('the sound server', async () => (await $`pactl info`.env(env).quiet().nothrow()).exitCode === 0)
    for (const sink of [SPEAKERS, TV]) await $`pactl load-module module-null-sink sink_name=${sink}`.env(env).quiet()
    await until('the usual speakers', async () => {
      await $`pactl set-default-sink ${SPEAKERS}`.env(env).quiet().nothrow()
      return (await $`pactl get-default-sink`.env(env).quiet().nothrow()).stdout.toString().trim() === SPEAKERS
    })
    return audio
  }

  run(name: string, command: string[], env: Record<string, string> = {}): Subprocess {
    return this.#world.run(name, command, { WAYLAND_DISPLAY: undefined, DISPLAY: undefined, ...this.env, ...env })
  }

  /** A tone out of the usual speakers. */
  play(hertz: number): void {
    this.run('tone', ['gst-launch-1.0', '-q', 'audiotestsrc', 'is-live=true', `freq=${hertz}`, '!', 'audio/x-raw,rate=48000', '!', 'pulsesink', `device=${SPEAKERS}`])
  }

  /** The pitch of what comes out of a sink, or 0 for silence. */
  async listen(sink: string, seconds = 1.5): Promise<number> {
    const heard = spawn(['timeout', String(seconds), 'parec', '-d', `${sink}.monitor`, '--format=s16le', '--rate=48000', '--channels=1', '--raw', '--latency-msec=30'], { env: this.env, stdout: 'pipe', stderr: 'ignore' })
    const bytes = await new Response(heard.stdout).arrayBuffer()
    return pitch(bytes)
  }

  /** Cuts a program off from the sound that it records, as a sound server does that starts again. */
  async cut(program: string): Promise<void> {
    const all = JSON.parse((await $`pw-dump`.env(this.env).quiet()).stdout.toString()) as { id: number; info?: { props?: Record<string, unknown> } }[]
    const stream = all.find(({ info }) => info?.props?.['media.class'] === 'Stream/Input/Audio' && info.props['application.name'] === program)
    if (!stream) throw new Error(`${program} records nothing`)
    await $`pw-cli destroy ${stream.id}`.env(this.env).quiet()
  }

  /** Puts a picture where the portal gives it away. `source` is the beginning of a GStreamer pipeline. */
  async show(source: string[], env: Record<string, string> = {}): Promise<{ id: number; serial: number }> {
    const name = 'contrail-test-screen'
    this.run('picture', ['gst-launch-1.0', '-q', ...source, '!', 'videoconvert', '!', 'video/x-raw,format=BGRx', '!', 'pipewiresink', 'mode=provide', `stream-properties=props,media.class=Video/Source,node.name=${name}`], env)
    return until('the picture in PipeWire', async () => {
      const all = JSON.parse((await $`pw-dump`.env(this.env).quiet()).stdout.toString()) as { id: number; type: string; info?: { props?: Record<string, unknown> } }[]
      const node = all.find(({ type, info }) => type === 'PipeWire:Interface:Node' && info?.props?.['node.name'] === name)
      return node && { id: node.id, serial: Number(node.info!.props!['object.serial']) }
    })
  }

  /** The stand-in for the portal, and every line that it writes. */
  async portal({ id, serial }: { id: number; serial: number }): Promise<Record<string, unknown>[]> {
    const said: Record<string, unknown>[] = []
    const portal = spawn([PORTAL, String(id), String(serial)], { env: this.env, stdout: 'pipe', stderr: 'inherit', stdin: 'ignore' })
    this.#world.keep('portal', portal)
    void (async () => {
      for await (const line of lines(portal.stdout)) said.push(JSON.parse(line) as Record<string, unknown>)
    })()
    await until('the portal', () => said.some(line => line['ready']))
    return said
  }
}
