/** Films and photos that are all of one colour, so that one look at a display tells which cast is on. */
import { $ } from 'bun'
import { join } from 'node:path'
import type { MediaServer } from './media.ts'

export const COLOURS = { black: 0, red: 0xc83232, green: 0x28963c, blue: 0x3250c8, yellow: 0xd2be32, violet: 0x9632b4 }
export type Colour = keyof typeof COLOURS
export type Rgb = [number, number, number]

export const parts = (colour: Colour): Rgb => [COLOURS[colour] >> 16, (COLOURS[colour] >> 8) & 255, COLOURS[colour] & 255]
export const hex = (colour: Colour) => COLOURS[colour].toString(16).padStart(6, '0')

/** Every way from a file to a display changes a colour a little. */
export const alike = (seen: Rgb, colour: Colour) => seen.every((part, at) => Math.abs(part - parts(colour)[at]!) < 25)

/** Makes a film and a photo of each, such as `red.mp4` and `red.png`. */
export async function paint({ folder }: MediaServer): Promise<void> {
  for (const colour of (Object.keys(COLOURS) as Colour[]).filter(colour => colour !== 'black')) {
    const film = join(folder, `${colour}.mp4`)
    if (await Bun.file(film).exists()) continue
    await $`ffmpeg -loglevel error -y -f lavfi -i color=c=0x${hex(colour)}:size=1280x720:rate=10 -f lavfi -i sine=440:sample_rate=48000 -t 40 -c:v libx264 -preset ultrafast -g 10 -pix_fmt yuv420p -c:a aac -movflags +faststart ${film}`
    await $`ffmpeg -loglevel error -y -f lavfi -i color=c=0x${hex(colour)}:size=1600x900 -frames:v 1 ${join(folder, `${colour}.png`)}`
  }
}

/** The mean colour of the middle of a picture. */
export async function middle(picture: string): Promise<Rgb> {
  const bytes = new Uint8Array(await $`ffmpeg -loglevel error -i ${picture} -vf crop=iw/2:ih/2,scale=1:1:flags=area -frames:v 1 -f rawvideo -pix_fmt rgb24 -`.quiet().arrayBuffer())
  return [...bytes.subarray(0, 3)] as Rgb
}
