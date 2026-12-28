/** The pitch of the last part of some sound, in hertz, or 0 for silence. 48,000 samples a second of 16 bits. */
export function pitch(bytes: ArrayBuffer): number {
  // The first part may still be the silence before it began.
  const samples = new Int16Array(bytes, 0, Math.floor(bytes.byteLength / 2)).slice(-36_000)
  let crossings = 0
  for (let at = 1; at < samples.length; at++) if (samples[at - 1]! < 0 && samples[at]! >= 0) crossings++
  const loudest = samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0)
  return loudest < 300 ? 0 : Math.round((crossings * 48_000) / samples.length)
}
