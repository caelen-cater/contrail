// The sky home screen: a scene (the sky itself) behind a face (the clock, the weather and the way in).
// README.md in this folder says what each half owes the other.
import makeScene from './scene/scene.js'
import makeFace from './face/face.js'

const FOLLOW = 20_000   // how often the scene is told the time
const FACE_WAIT = 2500  // how long the black waits for the face's stylesheet and letters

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
    let gone = false
    let turn = 0           // goes up with every way in and out: the runtime does not wait for a slow one, and the next may be over before it

    const scene = makeScene(sceneHost, { lite: Boolean(state.lite), onLook: () => shareLook() })
    const face = makeFace(faceHost, state, { frost: panes => scene.frost?.(panes) ?? false })

    const world = () => ({
      now: new Date(),
      hour: latest.hour ?? null,
      place: latest.place ?? null,
      weather: latest.weather ?? null,
      lite: Boolean(latest.lite),
      freeze: latest.freeze ?? null,
      motion: latest.motion ?? null,
      view: latest.show?.view ?? null,
      quality: latest.quality ?? null,
      craft: latest.craft ?? true,
    })

    function shareLook() {
      if (gone) return
      const look = scene.look()
      const key = JSON.stringify(look)
      if (key === lastLook) return
      lastLook = key
      // Where every frame is dear, the page keeps as still as the sky does (lib/shared.css).
      if (shown) document.documentElement.toggleAttribute('data-dear', look.motion !== 'full')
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
        const mine = ++turn
        clearInterval(clock)
        await Promise.all([face.leave?.(), fade(1, '--motion-depart')])
        if (mine !== turn) return
        shown = false
        scene.stop()
        document.documentElement.removeAttribute('data-dear')
      },
      async arrive(next) {
        turn++
        latest = next
        shown = true
        push()
        scene.resize()
        face.fit()
        scene.start()
        clearInterval(clock)
        clock = setInterval(() => { scene.set(world()); shareLook() }, FOLLOW)
        lastLook = ''
        shareLook()
        // The black lifts on a face that is there: a sky alone would get its clock a moment later, in one jump.
        await Promise.race([face.ready, new Promise(done => setTimeout(done, FACE_WAIT))])
        await Promise.all([face.enter?.(), fade(0, '--motion-arrive')])
      },
      unmount() {
        gone = true
        clearInterval(clock); sized.disconnect(); scene.destroy(); face.destroy()
        document.documentElement.removeAttribute('data-dear')
      },
      namesTheCast: false,
    }
  },
}
