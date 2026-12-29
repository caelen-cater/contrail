import { ContrailError } from './error.ts'

/** A live picture to pass to `Session.mirror`. */
export interface Capture {
  readonly stream: MediaStream
  /** What the person picked. `unknown` when the browser does not say. */
  readonly surface: 'monitor' | 'window' | 'browser' | 'camera' | 'unknown'
}

/** What this browser can capture, found by looking for the features themselves. */
export interface CaptureSupport {
  /** `false` on plain HTTP, where browsers hide both of the others. */
  readonly secure: boolean
  readonly screen: boolean
  /** Whether its picker for screens offers single tabs too, with their sound. */
  readonly tab: boolean
  readonly camera: boolean
}

export function captureSupport(scope: Pick<typeof globalThis, 'isSecureContext' | 'navigator'> = globalThis): CaptureSupport {
  const devices: Partial<MediaDevices> | undefined = scope.navigator.mediaDevices
  const screen = typeof devices?.getDisplayMedia === 'function'
  return {
    secure: scope.isSecureContext,
    screen,
    // The kind of track that a captured tab has. Browsers that cannot capture one do not have it.
    tab: screen && 'BrowserCaptureMediaStreamTrack' in scope,
    camera: typeof devices?.getUserMedia === 'function',
  }
}

/** A person needs longer than this to close a picker. A refusal without a picker comes back faster. */
const FASTEST_PERSON = 250

/** Somebody has closed the picker on this page. Firefox takes that for an answer to every later try in the same tab. */
let saidNo = false

/**
 * Opens the browser's screen picker. Call it straight from a click: browsers
 * refuse it without one. Rejects with `cancelled` when the person closes the picker.
 * `first` is what the picker shows first, in browsers that can be told.
 */
export async function captureScreen({ first }: { first?: 'monitor' | 'window' | 'browser' } = {}): Promise<Capture> {
  const support = captureSupport()
  if (!support.screen) throw new ContrailError(support.secure ? 'no_screen_capture' : 'insecure_page')
  const asked = performance.now()
  try {
    // The last three are newer than TypeScript's own types.
    const options: DisplayMediaStreamOptions & Record<string, unknown> = {
      video: { frameRate: { ideal: 30, max: 60 }, ...(first && { displaySurface: first }) },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
      systemAudio: 'include',
    }
    const stream = await navigator.mediaDevices.getDisplayMedia(options)
    const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface
    return { stream, surface: (surface as Capture['surface'] | undefined) ?? 'unknown' }
  } catch (thrown) {
    const failure = screenFailure(thrown, performance.now() - asked, saidNo)
    saidNo ||= failure.reason === 'cancelled'
    throw failure
  }
}

/** What was picked. Firefox does not say, and there a whole screen is as large as the screen that the page is on. */
export function surfaceOf({ surface, stream }: Capture): Capture['surface'] {
  const { width, height } = stream.getVideoTracks()[0]?.getSettings?.() ?? {}
  if (surface !== 'unknown' || !width) return surface
  const isScreen = width === Math.round(screen.width * devicePixelRatio) && height === Math.round(screen.height * devicePixelRatio)
  return isScreen ? 'monitor' : 'window'
}

/** Browsers have one error for "the person said no" and "it is not allowed". The words and the time tell them apart. */
export function screenFailure(thrown: unknown, tookMs: number, remembered = false): ContrailError {
  const { name, message } = asException(thrown)
  const details = { message: `${name}: ${message}`, cause: thrown }
  if (/by system/i.test(message)) return new ContrailError('screen_blocked_by_system', details)
  if (name === 'NotAllowedError' && tookMs < FASTEST_PERSON) return new ContrailError('screen_blocked', { ...details, ...(remembered && { remembered }) })
  if (name === 'NotAllowedError') return new ContrailError('cancelled', details)
  if (name === 'AbortError') return new ContrailError('cancelled', details)
  // Firefox on a Mac without the permission finds no screens, or cannot read the one that was picked.
  if (name === 'NotFoundError' || name === 'NotReadableError') return new ContrailError('screen_blocked_by_system', details)
  return new ContrailError('screen_failed', details)
}

/** Opens a camera. `environment` is the one on the back of a phone. */
export async function captureCamera(facing: 'environment' | 'user' = 'environment'): Promise<Capture> {
  const support = captureSupport()
  if (!support.camera) throw new ContrailError(support.secure ? 'camera_missing' : 'insecure_page')
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    })
    return { stream, surface: 'camera' }
  } catch (thrown) {
    throw cameraFailure(thrown)
  }
}

export function cameraFailure(thrown: unknown): ContrailError {
  const { name, message } = asException(thrown)
  const details = { message: `${name}: ${message}`, cause: thrown }
  if (name === 'NotAllowedError' || name === 'SecurityError') return new ContrailError('camera_blocked', details)
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return new ContrailError('camera_missing', details)
  if (name === 'NotReadableError' || name === 'AbortError') return new ContrailError('camera_in_use', details)
  return new ContrailError('unexpected', details)
}

function asException(thrown: unknown): { name: string; message: string } {
  if (typeof thrown === 'object' && thrown !== null && 'name' in thrown && 'message' in thrown) {
    return { name: String(thrown.name), message: String(thrown.message) }
  }
  return { name: 'Error', message: String(thrown) }
}

/** Ends a capture, and the browser's "is sharing" bar with it. */
export function release(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop()
}
