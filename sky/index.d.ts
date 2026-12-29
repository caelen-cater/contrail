export type Vector = readonly [number, number, number] | number[]
export type Quality = 'best' | 'good' | 'low' | 'least'

export interface Camera { position: Vector; forward: Vector; up?: Vector; /** degrees, from top to bottom */ fov?: number; /** metres a second */ moves?: Vector; near?: number }
export interface Flight {
  position: Vector; forward: Vector; speed?: number; seed?: number
  /** seconds behind the aircraft at which its trail begins and ends */
  from?: number; until?: number; life?: number
  turning?: number; bold?: number; strength?: number; shear?: [number, number]; wind?: Vector; unseen?: boolean; flown?: number
}
export interface Falling { kind: 'rain' | 'snow' | 'drizzle' | 'crystals' | 'mist'; amount?: number; wind?: Vector; carried?: Vector; steady?: Vector; bold?: number }
/** A layer of thick cloud, made with `layer()`. */
export interface Layer {
  kind: Kind; seed?: number; /** metres over the sea */ base?: number; /** how much of the sky it covers, 0 to 1 */ amount?: number; /** how high its clouds grow */ tall?: number
  living?: boolean; /** metres by which its clouds are shrunk, 430 and none are left */ less?: number; /** how many of its tallest clouds rain, 0 to 1 */ rains?: number
  /** how much faster than the wind below it goes, and how far aside */ faster?: number; aside?: number; wind?: [number, number]
}
export type Kind = 'cumulus' | 'stratocumulus' | 'stratus' | 'nimbostratus' | 'scud' | 'altocumulus' | 'storm' | 'deck'
/** A thin sheet high up, made with `sheet()`. */
export interface Sheet { kind: 'hooks' | 'threads' | 'veil' | 'glass'; seed?: number; share?: number; high?: number; thick?: number; cover?: number; /** which way its threads lie */ turn?: number; faster?: number; aside?: number }
/** What `weather()` and `change()` give, or a short form of it with a `scene` by name. */
export interface Weather {
  scene?: string; seed?: number; living?: boolean; hero?: object | null; stars?: number
  /** metres a second to the east and to the south */ wind?: [number, number]; /** how far the air has come, in metres, where the wind changes */ way?: [number, number]
  /** thin clouds high up in a scene by name, 0 to 1 */ ice?: number
  layers?: Layer[]; sheets?: Sheet[]
  /** drops and flakes near the camera */ falls?: Falling[]
  /** the same far away */ veil?: { sight: number; curtains?: number; from?: number; white?: number } | null
  /** a bank up to a height over the sea, in metres */ fog?: { top: number; uneven?: number; sight: number; patchy?: number } | null
  /** 1 for clean air */ haze?: number; /** the land, 0 to 1 */ wet?: number; /** snow on the land, 0 to 1 */ lying?: number; /** 0 for people who want less motion */ lightning?: number
}
export interface Moment {
  time?: number; camera: Camera; sun: { towards: Vector }; moon?: { towards: Vector; lit?: number; north?: Vector }; stars?: ArrayLike<number>; planets?: ReturnType<typeof almanac>['planets']
  weather?: Weather; flights?: Flight[]; exposure?: number
  /** x, y, width, height in shares of the whole picture from the top left, and the whole picture's width over its height */
  piece?: [number, number, number, number, number]
}
export interface Place { at: Vector; /** degrees from north through east */ bearing?: number; look?: Vector; window?: Vector }
export interface Sky {
  readonly quality: Quality
  /** for how many milliseconds a frame keeps the card busy, as measured; 0 unless the quality is 'auto', and while nothing is known */
  readonly cost: number
  /** what its pictures and volumes take on the card */ readonly bytes: number
  /** the name of the card, as far as the browser tells it */ readonly card: string
  /** fulfilled when everything is there: aircraft and trails, rain and storms, and the world below, which come after the first picture. Rejects if the land cannot be made */
  readonly whole: Promise<unknown>
  readonly places: { hill: Place; above: Place; home: Place; town: Place; bay: Place } | null
  size(width: number, height: number): void
  draw(moment: Moment): void
  still(moment: Moment, how?: { passes?: number; budget?: number; signal?: AbortSignal }): Promise<void>
  where(point: Vector): { x: number; y: number; ahead: boolean; far: number } | null
  depth(moment: Moment, point: Vector): number
  /** What the display in the house shows. May be given at any time, and is kept until the house is there. */
  screen(source: TexImageSource): void
  /** Told whenever everything has been made again after the browser took the card away. */
  onagain(listener: () => void): void
  /** Told when the browser takes the card away: with true while it may come back, with false when it will not: then show something else and call `stop`. */
  onlost(listener: (again: boolean) => void): void
  /** For whoever draws over the picture, as the display does for its frosted glass. */ readonly gl: WebGL2RenderingContext
  readonly canvas: HTMLCanvasElement
  /** The land, once `whole` is fulfilled. `stand`: a place over the ground, in metres of the picture. `heightAt`: how high the ground is over the sea, `waterAt`: metres to the water's edge, below 0 on the water */
  readonly world: { stand(x: number, z: number, above?: number): Vector; heightAt(x: number, z: number): number; waterAt(x: number, z: number): number } | null
  stop(): void
}
export interface Options {
  quality?: Quality | 'auto'; seed?: number; parts?: { world?: boolean; flights?: boolean; weather?: boolean }
  /** for 'auto': how many milliseconds a frame may keep the card busy, 11 unless told otherwise; 22 for a page that draws 30 pictures a second */ budget?: number
  /** for 'auto': the camera of this page never moves, so that what a frame costs at rest is all that counts */ stays?: boolean
  /** in how many milliseconds the world below comes in once it is there, 1500 unless told otherwise */ fade?: number
  /** the moment that the first picture shows, or a function that makes it from the sky (which has `places`): made in slices during the start, so that the page goes on meanwhile */ first?: Moment | ((sky: Pick<Sky, 'places'>) => Moment)
  /** after a jump, or when a page comes back: begin blurred and be sharp after ten frames, rather than build a whole picture within one. True for 'auto' unless told otherwise */ gently?: boolean
  /** ends a sky that is still on its way, and gives back what it has made */ signal?: AbortSignal
  /** told the name of each piece of the start */ lap?: (name: string) => void
}
/** Rejects with a reason where a browser cannot draw it. */
export type Refusal = Error & { why: 'webgl' | 'halffloat' | 'small' | 'software' | 'lost' | 'stopped' }
export function makeSky(canvas: HTMLCanvasElement, options?: Options): Promise<Sky>
/** A direction by its bearing (0 north, 90 east) and its height over the horizon, in degrees. */
export function towards(bearing: number, height: number): [number, number, number]
/** Aircraft that cross a view now and then, and the trails of those that crossed before, for any moment. */
export function traffic(time: number, view: {
  at: Vector; /** which way the camera looks, in degrees */ bearing: number; seed?: number; from?: 'ground' | 'above' | 'hill'
  /** at the height of the aircraft, metres a second to the east and to the south */ wind?: [number, number]; /** how long trails last in this air, 0 to 1 */ damp?: number; /** so many trails at once */ most?: number
}): (Flight & { /** seconds since it was nearest */ since: number })[]

/** The landing page's flight from the edge of space to the window of the house: a camera, a sun, a moon and a time for every share of the way, 0 to 1. */
export function journey(u: number, places: Sky['places'], how?: { time?: number }): Pick<Moment, 'time' | 'camera' | 'sun' | 'moon'>
/** Where on that way what is, 0 to 1. */
export const STATIONS: Record<'rim' | 'air' | 'beside' | 'deck' | 'coast' | 'town' | 'house' | 'window', number>
export interface Body { /** x east, y up, z south */ towards: Vector; /** degrees over the horizon, as it is seen */ height: number; bearing: number }
/** Where sun, moon, planets and stars stand, at a moment (a date, or milliseconds since 1970) and a place on the real earth. */
export function almanac(date: Date | number, latitude: number, longitude: number): {
  sun: Body; moon: Body & { /** 0 new, 1 full */ lit: number; /** the direction of its north */ north: Vector; wide: number }
  /** three columns: from the sky of the year 2000 to the scene */ stars: Float32Array; planets: (Body & { name: string; bright: number; colour: number })[]
}
/** A number from 0 to 1 that is always the same for the same whole numbers. */
export function luck(...numbers: number[]): number
/** What a weather service measures. Everything but the WMO code may be left out. */
export interface Measured {
  code: number; /** per cent of the sky */ cloud?: number; low?: number; mid?: number; high?: number
  wind?: { /** km/h */ speed: number; /** degrees, 270 for a wind from the west */ from: number }; temp?: number; unit?: 'C' | 'F'
  /** how far one sees, in metres */ sight?: number; /** how deep snow lies, in metres */ depth?: number
}
/** A weather by its name (one of WEATHERS), or from measured values. `above`: as it is seen from over the clouds. */
export function weather(what: string | Measured, how?: { seed?: number; living?: boolean; wind?: [number, number]; above?: boolean }): Weather
/** What lies between two weathers: at 0 it is the one, at 1 the other. */
export function change(from: Weather, to: Weather, share: number): Weather
export const WEATHERS: string[]
export function layer(kind: Kind, how?: Omit<Layer, 'kind'>): Layer
export function sheet(kind: Sheet['kind'], how?: Omit<Sheet, 'kind'>): Sheet
