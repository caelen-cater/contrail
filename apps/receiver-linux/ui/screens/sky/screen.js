// The sky home screen: a scene (the sky itself) behind a face (the clock, the weather and the way in).
// README.md in this folder says what each half owes the other.
import makeScene from './scene/scene.js'
import makeFace from './face/face.js'

const FOLLOW = 20_000   // how often the scene is told the time

export default {
  id: 'sky',
  name: 'Sky',
  mount(root, state) {
    root.innerHTML = '<div class="sky-scene"></div><div class="sky-face"></div><div class="sky-black"></div>'
    const [sceneHost, faceHost, black] = root.children
    let latest = state
    let clock = null
    let lastLook = ''
    let shown = false

    const scene = makeScene(sceneHost, { lite: Boolean(state.lite) })
    const face = makeFace(faceHost, state, { frost: panes => scene.frost?.(panes) ?? false })

    const world = () => ({
      now: new Date(),
      hour: latest.hour ?? null,
      place: latest.place ?? null,
      weather: latest.weather ?? null,
      lite: Boolean(latest.lite),
      freeze: latest.freeze ?? null,
      motion: latest.motion ?? null,
    })

    function shareLook() {
      const look = scene.look()
      const key = JSON.stringify(look)
      if (key === lastLook) return
      lastLook = key
      face.look(look)
    }

    function push() {
      scene.set(world())
      face.update(latest)
      shareLook()
    }

    const sized = new ResizeObserver(() => {
      if (!shown) return
      scene.resize()
      face.fit()
    })
    sized.observe(root)

    const fade = (to, token) => new Promise(done => {
      black.style.transition = `opacity var(${token}) linear`
      black.style.opacity = to
      setTimeout(done, parseFloat(getComputedStyle(root).getPropertyValue(token)) || 520)
    })

    push()

    return {
      update(next) { latest = next; push() },
      async depart() {
        clearInterval(clock)
        await Promise.all([face.leave?.(), fade(1, '--motion-depart')])
        shown = false
        scene.stop()
      },
      async arrive(next) {
        latest = next
        shown = true
        push()
        scene.resize()
        face.fit()
        scene.start()
        clearInterval(clock)
        clock = setInterval(() => { scene.set(world()); shareLook() }, FOLLOW)
        shareLook()
        await Promise.all([face.enter?.(), fade(0, '--motion-arrive')])
      },
      unmount() { clearInterval(clock); sized.disconnect(); scene.destroy(); face.destroy() },
      namesTheCast: false,
    }
  },
}
