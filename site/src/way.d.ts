import type { Station, State } from './flight.ts'
export interface View { u: number; turn: [number, number]; fov: number; fovs?: [number, number, number] | null; exposure: number }
export interface Lib { journey: Function; towards: Function; weather: Function; change: Function; traffic: Function }
export function roomCamera(aspect: number, fov: number): [number, number, number]
export function displayIn(aspect: number, fov: number): [number, number, number, number]
export const DISPLAY: [number, number, number, number, number]
export function viewAt(stations: Station[], state: State): View
export function inHouse(home: { at: number[]; look: number[] }, place: number[]): [number, number, number]
export function momentOf(view: View, lib: Lib, places: unknown, how?: { clock?: number; aspect?: number }): Record<string, unknown>
export function displayCorners(places: unknown): [number, number, number][]
