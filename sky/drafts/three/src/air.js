import { common, definitions, precompute, runtime } from './bruneton.js'
import { makeTarget, makeTexture, Pass } from './card.js'

// The air: Bruneton's tables of the light that it scatters, made on the card at the start, and the functions that read them.
export const EARTH = 6371000

const SIZES = { TRANSMITTANCE_TEXTURE_WIDTH: 256, TRANSMITTANCE_TEXTURE_HEIGHT: 64, SCATTERING_TEXTURE_R_SIZE: 32, SCATTERING_TEXTURE_MU_SIZE: 128, SCATTERING_TEXTURE_MU_S_SIZE: 32, SCATTERING_TEXTURE_NU_SIZE: 8, IRRADIANCE_TEXTURE_WIDTH: 64, IRRADIANCE_TEXTURE_HEIGHT: 16 }
const f = x => { const s = String(x); return /[.e]/.test(s) ? s : s + '.0' }, v = list => `vec3(${list.map(f).join(', ')})`
const layers = list => `DensityProfile(DensityProfileLayer[2](${list.map(l => `DensityProfileLayer(${l.map(f).join(', ')})`).join(', ')}))`

// The values of @takram/three-atmosphere, lengths in kilometres. haze: how much more dust and mist than in clean air.
const makeup = ({ haze = 1 } = {}) => `
const AtmosphereParameters ATMOSPHERE = AtmosphereParameters(
  vec3(1.474, 1.8504, 1.91198), 0.004675, ${f(EARTH / 1000)}, ${f(EARTH / 1000 + 60)},
  ${layers([[0, 0, 0, 0, 0], [0, 1, -0.125, 0, 0]])}, vec3(0.005802, 0.013558, 0.0331),
  ${layers([[0, 0, 0, 0, 0], [0, 1, -0.833333, 0, 0]])}, ${v([0, 1, 2].map(() => 0.003996 * haze))}, ${v([0, 1, 2].map(() => 0.00444 * haze))}, 0.8,
  ${layers([[25, 0, 0, 1 / 15, -2 / 3], [0, 0, 0, -1 / 15, 8 / 3]])}, vec3(0.00065, 0.001881, 0.000085),
  vec3(0.1), -0.5);
// From what is scattered at three wavelengths to red, green and blue, with the sun's own light as the measure.
const vec3 SUN_SPECTRAL_RADIANCE_TO_LUMINANCE = vec3(1.297495, 0.923889, 0.877937);
const vec3 SKY_SPECTRAL_RADIANCE_TO_LUMINANCE = vec3(1.518476, 0.941739, 0.862558);
// The second is for the blue of the sky and would turn mist pink.
const vec3 MIST_COLOUR = SUN_SPECTRAL_RADIANCE_TO_LUMINANCE / SKY_SPECTRAL_RADIANCE_TO_LUMINANCE;
`

const defines = { ...SIZES, PI: Math.PI, METER_TO_LENGTH_UNIT: '0.001', COMBINED_SCATTERING_TEXTURES: 1 }
const making = options => `${definitions}${makeup(options)}`

// Puts the tables together piece by piece: every step of the iteration is one volume, so a page can breathe in between.
// orders: how often light is scattered, 2 to 4; most of the work is in the third and the fourth.
export function* fillAir(gl, options = {}) {
  const wide = SIZES.SCATTERING_TEXTURE_NU_SIZE * SIZES.SCATTERING_TEXTURE_MU_S_SIZE, flat = (w, h) => makeTarget(gl, { width: w, height: h }), volume = () => makeTarget(gl, { width: wide, height: SIZES.SCATTERING_TEXTURE_MU_SIZE, depth: SIZES.SCATTERING_TEXTURE_R_SIZE })
  const transmittance = flat(256, 64), depths = flat(256, 64), irradiance = flat(64, 16), scattering = volume()
  const shine = flat(64, 16), rayleigh = volume(), mie = volume(), dense = volume()
  const given = { transmittance_texture: transmittance.texture, scattering_texture: scattering.texture, irradiance_texture: irradiance.texture }
  const own = { transmittanceTexture: depths.texture, rayleighTexture: rayleigh.texture, mieTexture: mie.texture, densityTexture: dense.texture, irradianceTexture: shine.texture, order: 0, layer: 0 }
  const head = `${making(options)}${common}${precompute}
    uniform sampler2D transmittanceTexture, irradianceTexture; uniform sampler3D rayleighTexture, mieTexture, densityTexture; uniform int order; uniform float layer;
    layout(location = 0) out vec4 result; vec3 place() { return vec3(gl_FragCoord.xy, layer * float(SCATTERING_TEXTURE_R_SIZE)); }\n`
  const log = { ...defines, TRANSMITTANCE_PRECISION_LOG: 1 }, passes = []
  const pass = (name, body, d = log) => { const p = new Pass(name, `${head}void main() { ${body} }`, own, d).start(gl); passes.push(p); return p }
  const through = pass('Air, through', 'result = vec4(ComputeTransmittanceToTopAtmosphereBoundaryTexture(ATMOSPHERE, gl_FragCoord.xy), 1.0);', defines)
  const depth = pass('Air, depth', 'result = vec4(ComputeTransmittanceToTopAtmosphereBoundaryTexture(ATMOSPHERE, gl_FragCoord.xy), 1.0);')
  const direct = pass('Air, sun on the ground', 'result = vec4(ComputeDirectIrradianceTexture(ATMOSPHERE, transmittanceTexture, gl_FragCoord.xy), 1.0);')
  const once = out => pass('Air, once scattered', `vec3 r, m; ComputeSingleScatteringTexture(ATMOSPHERE, transmittanceTexture, place(), r, m); result = ${out};`)
  const onceBlue = once('vec4(r, 1.0)'), onceMist = once('vec4(m, 1.0)'), onceBoth = once('vec4(r, m.r)')
  const density = pass('Air, source', 'result = vec4(ComputeScatteringDensityTexture(ATMOSPHERE, transmittanceTexture, rayleighTexture, mieTexture, rayleighTexture, irradianceTexture, place(), order), 1.0);')
  const indirect = pass('Air, sky on the ground', 'result = vec4(ComputeIndirectIrradianceTexture(ATMOSPHERE, rayleighTexture, mieTexture, rayleighTexture, gl_FragCoord.xy, order), 1.0);')
  const again = pass('Air, scattered again', 'float nu; vec3 m = ComputeMultipleScatteringTexture(ATMOSPHERE, transmittanceTexture, densityTexture, place(), nu); result = vec4(m, 1.0);')
  const added = pass('Air, all of it', 'float nu; vec3 m = ComputeMultipleScatteringTexture(ATMOSPHERE, transmittanceTexture, densityTexture, place(), nu); result = vec4(m / RayleighPhaseFunction(nu), 0.0);')
  const onto = draw => { Pass.adding = true; draw(); Pass.adding = false }
  yield
  through.draw(gl, transmittance); depth.draw(gl, depths); direct.draw(gl, shine)
  gl.bindFramebuffer(gl.FRAMEBUFFER, irradiance.buffer); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT)
  onceBlue.fill(gl, rayleigh); onceMist.fill(gl, mie); yield
  onceBoth.fill(gl, scattering); yield
  for (let n = 2; n <= (options.orders ?? 4); n++) {
    own.order = n; density.fill(gl, dense); yield
    own.order = n - 1; indirect.draw(gl, shine); onto(() => indirect.draw(gl, irradiance))
    again.fill(gl, rayleigh); onto(() => added.fill(gl, scattering)); yield
  }
  for (const p of passes) p.dispose(gl)
  for (const t of [depths, shine, rayleigh, mie, dense]) t.dispose()
  return reading(given, options)
}
const reading = (given, options) => ({ given, defines, shader: `${making(options)}
uniform sampler2D transmittance_texture; uniform sampler3D scattering_texture; uniform sampler2D irradiance_texture; uniform sampler3D single_mie_scattering_texture;
${common}${runtime}` })

// Only for work on a machine without a graphics card, where the tables take minutes: files of nearly the same tables,
// which @takram/three-atmosphere brings along.
export async function loadAir(gl, folder) {
  const read = async (name, size) => makeTexture(gl, { ...size, data: new Uint16Array(await (await fetch(`${folder}/${name}.bin`)).arrayBuffer()) })
  return reading({
    transmittance_texture: await read('transmittance', { width: 256, height: 64 }), irradiance_texture: await read('irradiance', { width: 64, height: 16 }),
    scattering_texture: await read('scattering', { width: 256, height: 128, depth: 32 }),
  })
}
