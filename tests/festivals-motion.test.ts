/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
// @ts-expect-error -- plain browser JS
import { mountMotion } from '../plugins/flowx-festivals/client.modules/motion.js'
import { expectLength } from './assertions.ts'

const ids = ['new-year', 'spring', 'labour', 'national', 'christmas', 'eve', 'lantern', 'qingming',
  'dragon-boat', 'qixi', 'mid-autumn', 'chongyang']

function stage(t: TestContext) {
  const { window } = new JSDOM('<div></div>', { pretendToBeVisual: true })
  t.after(() => window.close())
  const container = window.document.querySelector('div')!
  const reduced = Object.assign(new window.EventTarget(), { matches: false })
  const animations: Array<{
    duration: number
    playState: string
    onfinish(): void
  }> = []
  Object.assign(window, { matchMedia: () => reduced })
  Object.assign(window.Element.prototype, {
    animate(this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
      assert.equal(this.style.pointerEvents, 'none')
      assert.equal(frames[0]?.opacity, 0)
      assert.equal(frames.at(-1)?.opacity, 0)
      assert.doesNotMatch(JSON.stringify(frames), /NaN|undefined/)
      let offset = 0
      for (const frame of frames) {
        if (frame.offset == null) continue
        assert.ok(frame.offset >= offset && frame.offset <= 1)
        offset = frame.offset
      }
      assert.equal(timing.iterations, 3)
      assert.equal(timing.delay ?? 0, 0)
      const duration = Number(timing.duration)
      assert.ok(duration >= 1000 && duration <= 3000)
      const animation = {
        duration, playState: 'running',
        pause() { this.playState = 'paused' },
        play() { this.playState = 'running' },
        cancel() { this.playState = 'idle' },
        onfinish() {},
      }
      animations.push(animation)
      return animation
    },
  })
  return {
    container, animations,
    hide(hidden: boolean) {
      Object.defineProperty(window.document, 'hidden', { configurable: true, value: hidden })
      window.document.dispatchEvent(new window.Event('visibilitychange'))
    },
    reduce(matches: boolean) {
      reduced.matches = matches
      reduced.dispatchEvent(new window.Event('change'))
    },
  }
}

test('every festival starts still, plays exactly three synchronized rounds on request, and clears all sprites', t => {
  const { container, animations, hide, reduce } = stage(t)
  for (const id of ids) {
    animations.length = 0
    const motion = mountMotion(container, id)
    expectLength(animations, 0)
    assert.equal(container.childElementCount, 0)
    motion.intro()
    const count = container.childElementCount
    assert.ok(count > 0 && count <= 40, id)
    assert.equal(animations.length, count)
    assert.equal(new Set(animations.map(a => a.duration)).size, 1)
    for (const a of animations) a.onfinish()
    assert.equal(container.childElementCount, 0)
    hide(true)
    hide(false)
    reduce(true)
    reduce(false)
    assert.equal(animations.length, count)
    motion.dispose()
  }
})

test('replay replaces the previous round and disposal cancels the replacement', t => {
  const { container, animations } = stage(t)
  const motion = mountMotion(container, 'labour')
  motion.intro()
  assert.ok(container.querySelector('svg rect'))
  const initial = animations.splice(0)
  motion.intro()
  assert.ok(initial.every(a => a.playState === 'idle'))
  for (const a of initial) a.onfinish()
  assert.equal(container.childElementCount, initial.length)
  motion.dispose()
  assert.ok(animations.every(a => a.playState === 'idle'))
  motion.intro()
  assert.equal(container.childElementCount, 0)
})

test('rain reaches the matching ripples and the two magpies join the star bridge', t => {
  const { container } = stage(t)
  const rain = mountMotion(container, 'qingming')
  rain.intro()
  const sprites = [...container.querySelectorAll('span')]
  const rings = sprites.filter(n => n.style.borderRadius === '50%')
  assert.ok(rings.length > 0)
  for (const ring of rings) {
    assert.ok(sprites.some(n => n.style.width === '1px' && n.style.top === ring.style.top && n.style.left === ring.style.left))
  }
  rain.dispose()
  const stars = mountMotion(container, 'qixi')
  stars.intro()
  expectLength(container.querySelectorAll('svg g'), 2)
  stars.dispose()
})

test('visibility resumes only unfinished motion, and reducing motion cancels without restarting', t => {
  const { container, animations, hide, reduce } = stage(t)
  const motion = mountMotion(container, 'christmas')
  reduce(true)
  motion.intro()
  expectLength(animations, 0)
  reduce(false)
  assert.equal(container.childElementCount, 0)
  hide(true)
  motion.intro()
  assert.ok(animations.length > 1 && animations.every(a => a.playState === 'paused'))
  hide(false)
  assert.ok(animations.every(a => a.playState === 'running'))
  const finished = animations.shift()!
  finished.playState = 'finished'
  hide(true)
  assert.ok(animations.every(a => a.playState === 'paused'))
  hide(false)
  assert.equal(finished.playState, 'finished')
  finished.onfinish()
  reduce(true)
  assert.equal(container.childElementCount, 0)
  assert.ok(animations.every(a => a.playState === 'idle'))
  reduce(false)
  assert.equal(container.childElementCount, 0)
  motion.dispose()
})
