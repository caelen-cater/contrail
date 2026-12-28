import { HalfFloatType } from 'three'
import { AtmosphereParameters, PrecomputedTexturesGenerator, PrecomputedTexturesLoader } from '@takram/three-atmosphere'
import { common, definitions, runtime } from '@takram/three-atmosphere/shaders/bruneton'

export const EARTH = 6371000
export const atmosphere = new AtmosphereParameters({ bottomRadius: EARTH, topRadius: EARTH + 60000 })

// Bruneton's tables, made on the card.
export async function makeAir(renderer) {
  const maker = new PrecomputedTexturesGenerator(renderer, { type: HalfFloatType })
  const tables = await maker.update(atmosphere)
  maker.dispose({ textures: false })
  return tables
}

export const airDefines = {
  PI: `${Math.PI}`,
  TRANSMITTANCE_TEXTURE_WIDTH: '256', TRANSMITTANCE_TEXTURE_HEIGHT: '64',
  SCATTERING_TEXTURE_R_SIZE: '32', SCATTERING_TEXTURE_MU_SIZE: '128', SCATTERING_TEXTURE_MU_S_SIZE: '32', SCATTERING_TEXTURE_NU_SIZE: '8',
  IRRADIANCE_TEXTURE_WIDTH: '64', IRRADIANCE_TEXTURE_HEIGHT: '16',
  METER_TO_LENGTH_UNIT: '0.001', COMBINED_SCATTERING_TEXTURES: '1', HAS_HIGHER_ORDER_SCATTERING_TEXTURE: '1',
}
export const airUniforms = tables => ({
  ATMOSPHERE: atmosphere.toUniform(),
  SUN_SPECTRAL_RADIANCE_TO_LUMINANCE: { value: atmosphere.sunRadianceToRelativeLuminance },
  SKY_SPECTRAL_RADIANCE_TO_LUMINANCE: { value: atmosphere.skyRadianceToRelativeLuminance },
  transmittance_texture: { value: tables.transmittanceTexture },
  scattering_texture: { value: tables.scatteringTexture },
  irradiance_texture: { value: tables.irradianceTexture },
  single_mie_scattering_texture: { value: null },
  higher_order_scattering_texture: { value: tables.higherOrderScatteringTexture },
})
export const airShader = `
${definitions}
uniform AtmosphereParameters ATMOSPHERE;
uniform vec3 SUN_SPECTRAL_RADIANCE_TO_LUMINANCE;
uniform vec3 SKY_SPECTRAL_RADIANCE_TO_LUMINANCE;
uniform sampler2D transmittance_texture;
uniform sampler3D scattering_texture;
uniform sampler2D irradiance_texture;
uniform sampler3D single_mie_scattering_texture;
uniform sampler3D higher_order_scattering_texture;
${common}
${runtime}
`

// Only for work on a machine without a graphics card, where the tables take minutes: the library's own files.
export async function loadAir(renderer, folder = 'node_modules/@takram/three-atmosphere/assets') {
  return new PrecomputedTexturesLoader({ format: 'binary', type: HalfFloatType, combinedScattering: true, higherOrderScattering: true }).setType(renderer).loadAsync(folder)
}
