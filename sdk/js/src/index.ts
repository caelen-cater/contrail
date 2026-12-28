/**
 * Put a video, a file or a screen on a Contrail display, from a web page.
 *
 * ```ts
 * const contrail = new Contrail()
 * const device = await contrail.pairCode('K7 4M9X')
 * const session = await contrail.connect(device)
 * await session.cast({ url: 'https://example.org/film.mp4', title: 'Film' })
 * session.on('status', status => remote.update(status))
 * ```
 */
export * from './api.ts'
export { Contrail } from './contrail.ts'
export { captureCamera, captureScreen, captureSupport, release, type Capture, type CaptureSupport } from './capture.ts'
