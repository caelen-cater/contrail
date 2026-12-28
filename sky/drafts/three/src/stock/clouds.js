import { DataTexture, FloatType, Matrix4, NearestFilter, RedFormat, Vector3 } from 'three'
import { Ellipsoid } from '@takram/three-geospatial'
import { CloudLayer, CloudsEffect, CloudShape, CloudShapeDetail, LocalWeather, Turbulence } from '@takram/three-clouds'
import { EARTH } from '../air.js'
import { makeNoise } from './noise.js'

const LAYERS = {
  fair: [
    { channel: 'r', altitude: 1200, height: 900, shadow: true },
    { channel: 'g', altitude: 1200, height: 1300, shadow: true },
    { channel: 'b', altitude: 8500, height: 500, densityScale: 0.003, shapeAmount: 0.4, shapeDetailAmount: 0, coverageFilterWidth: 0.5 },
  ],
  deck: [
    { channel: 'r', altitude: 1500, height: 1200, shadow: true },
    { channel: 'g', altitude: 1500, height: 3000, shadow: true },
    {},
  ],
}

// The library as it comes: its own weather, shapes, march, shadows and upscaling.
export function makeStock({ renderer, camera, tables, shot, atmosphere, preset = 'high' }) {
  const effect = new CloudsEffect(camera, {}, atmosphere)
  effect.qualityPreset = preset
  effect.ellipsoid = new Ellipsoid(EARTH, EARTH, EARTH)
  effect.worldToECEFMatrix.copy(new Matrix4().makeTranslation(0, EARTH, 0))
  effect.localWeatherTexture = new LocalWeather()
  effect.shapeTexture = new CloudShape()
  effect.shapeDetailTexture = new CloudShapeDetail()
  effect.turbulenceTexture = new Turbulence()
  effect.stbnTexture = makeNoise()
  effect.sunDirection.copy(new Vector3(...shot.sun))
  Object.assign(effect, tables)
  effect.cloudLayers.reset()
  effect.cloudLayers.set(LAYERS[shot.scene])
  effect.coverage = shot.scene === 'deck' ? 0.4 : 0.3
  const far = new DataTexture(new Float32Array([1]), 1, 1, RedFormat, FloatType)
  far.needsUpdate = true
  effect.setDepthTexture(far, 3200)
  effect.initialize(renderer, false, FloatType)
  const tile = EARTH * Math.PI / 2 / 100
  return {
    effect,
    size: (w, h) => effect.setSize(w, h),
    draw(t) {
      effect.localWeatherOffset.set(shot.wind[0] * t / tile, shot.wind[1] * t / tile)
      effect.shapeOffset.set(-shot.wind[0] * t * effect.shapeRepeat.x, 0, -shot.wind[1] * t * effect.shapeRepeat.x)
      effect.shapeDetailOffset.set(-shot.wind[0] * t * effect.shapeDetailRepeat.x, 0, -shot.wind[1] * t * effect.shapeDetailRepeat.x)
      effect.update(renderer, null, 0)
      return effect.cloudsPass.outputBuffer
    },
  }
}
