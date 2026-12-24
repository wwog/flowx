/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
// @ts-expect-error -- plain browser JS
import { mountMotion } from '../plugins/flowx-festivals/client.modules/motion.js'

function stage(t: TestContext) {
  const { window } = new JSDOM('<div></div>', { pretendToBeVisual: true })
  t.after(() => window.close())
  const container = window.document.querySelector('div')!
  const reduced = Object.assign(new window.EventTarget(), { matches: false })
  const animations: Array<{
    loop: boolean
    state: string
    onfinish(): void
  }> = []
  Object.assign(window, { matchMedia: () => reduced })
  Object.assign(window.Element.prototype, {
    animate(frames: Keyframe[], timing: KeyframeAnimationOptions) {
      assert.equal(frames.at(-1)?.opacity, 0)
      assert.doesNotMatch(JSON.stringify(frames), /NaN|undefined/)
      const animation = {
        loop: timing.iterations === Infinity,
        state: 'playing',
        pause() { this.state = 'paused' },
        play() { this.state = 'playing' },
        cancel() { this.state = 'cancelled' },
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

test('every festival has a finite opening, repeatable without stacking or removing ambient motion', t => {
  const { container, animations } = stage(t)
  for (const id of ['christmas', 'spring', 'new-year', 'national', 'mid-autumn', 'dragon-boat']) {
    animations.length = 0
    const motion = mountMotion(container, id)
    const ambient = container.childElementCount
    assert.ok(ambient > 0 && animations.every(a => a.loop), id)
    motion.intro()
    const opening = container.childElementCount
    assert.ok(opening > ambient, id)
    motion.intro()
    assert.equal(container.childElementCount, opening)
    for (const a of animations) if (!a.loop && a.state === 'playing') a.onfinish()
    assert.equal(container.childElementCount, ambient)
    motion.dispose()
    assert.equal(container.childElementCount, 0)
    assert.ok(animations.filter(a => a.loop).every(a => a.state === 'cancelled'))
  }
})

test('motion follows visibility and reduced-motion changes and does not restart after disposal', t => {
  const { container, animations, hide, reduce } = stage(t)
  reduce(true)
  const motion = mountMotion(container, 'christmas')
  motion.intro()
  assert.equal(animations.length, 0)
  reduce(false)
  assert.ok(container.childElementCount > 0)
  hide(true)
  motion.intro()
  assert.ok(animations.every(a => a.state === 'paused'))
  hide(false)
  assert.ok(animations.every(a => a.state === 'playing'))
  reduce(true)
  assert.equal(container.childElementCount, 0)
  assert.ok(animations.every(a => a.state === 'cancelled'))
  motion.dispose()
  reduce(false)
  motion.intro()
  assert.equal(container.childElementCount, 0)
})
