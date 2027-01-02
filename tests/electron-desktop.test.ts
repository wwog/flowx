import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { externalLink, pageURL, reachable, readyOrigin, validId, validSize } from '../desktop/src/policy.ts'
import { pieces, placement } from '../desktop/plugins/decorations/placement.ts'
import { compare, newer, releasePage, stable } from '../desktop/plugins/ui-update/versions.ts'
import { electronFeed } from '../scripts/release.ts'
import { assets } from '../scripts/github-release.ts'
import manifest from '../package.json' with { type: 'json' }
import { expectFields, expectLength } from './assertions.ts'

test('only the exact managed loopback readiness line starts a desktop session', () => {
  const host = 'http://127.0.0.1:1234'
  assert.equal(readyOrigin('FLOWX_READY ' + host), host)
  for (const url of ['http://localhost:1', 'http://127.0.0.1:65536', 'http://127.0.0.1:0', host + '/page', host + '@other.test']) {
    assert.equal(readyOrigin('FLOWX_READY ' + url), undefined)
  }
  assert.equal(externalLink(host, host + '/page'), false)
  for (const href of ['mailto:test@example.org', 'tel:123', 'https://example.com']) assert.ok(externalLink(host, href))
  assert.ok(pageURL('https://example.com'))
  for (const href of ['file:///tmp/file', 'javascript:42', 'about:blank', 'flowx://open', 'data:text/plain,hello']) {
    assert.ok(!externalLink(host, href))
    assert.ok(!pageURL(href))
  }
  assert.ok(!pageURL('https://user:pass@example.org/'))
})

test('desktop windows restore only reachable title bars and validate identifiers and dimensions', () => {
  assert.ok(validId('client-1'))
  assert.ok(validId('ui.shell', true))
  for (const id of ['.bad', 'a/b', 'x'.repeat(81), '', 'a b']) assert.ok(!validId(id))
  assert.ok(validSize(360, 300) && validSize(8192, 8192))
  assert.ok(!validSize(359, 400) && !validSize(800, 8193) && !validSize(360.5, 300))
  const area = { x: -1200, y: 25, width: 1200, height: 800 }
  const frame = { x: -96, y: 25, width: 800, height: 600 }
  assert.ok(reachable(frame, area))
  assert.ok(!reachable({ ...frame, x: -95 }, area))
  assert.ok(!reachable({ ...frame, y: 24 }, area))
  assert.ok(!reachable({ ...frame, y: 794 }, area))
})

test('transparent artwork stays inside the active display or hides when there is no space', () => {
  const area = { x: 0, y: 25, width: 1600, height: 975 }
  const frame = { x: 140, y: 150, width: 1100, height: 700 }
  assert.equal(placement('new-year', area, area), undefined)
  assert.throws(() => pieces('../other'))
  expectLength(pieces('spring'), 3)
  for (const name of ['spring', 'new-year', 'christmas', 'national', 'labour']) {
    for (const piece of pieces(name)) {
      const box = placement(piece, frame, area)
      assert.ok(box)
      assert.ok(box.x >= area.x && box.y >= area.y)
      assert.ok(box.x + box.width <= area.width && box.y + box.height <= area.y + area.height)
    }
  }
})

test('desktop updates retain the greatest mandatory stable release across pages', () => {
  const marker = '<!-- force -->'
  const release = (tag_name: string, body = '') => ({ tag_name, body, draft: false, prerelease: false })
  const result = releasePage([release('v1.8.0', marker), release('v1.10.0', marker), release('v1.11.0', 'Notes'),
    { ...release('v1.12.0', marker), draft: true }, { ...release('v1.13.0', marker), prerelease: true },
    release('v02.0.0', marker), release('v1.14.0-alpha', marker)], marker)
  assert.deepEqual(result, { latest: { version: '1.11.0', notes: 'Notes' }, floor: '1.10.0' })
  assert.equal(newer(result.floor, '2.0.0'), '2.0.0')
  assert.ok(compare('1.0.10', '1.0.9') > 0)
  assert.ok(!stable('v1.0.0'))
})

test('Electron feed names exactly one Apple Silicon ZIP with matching length and SHA-512', () => {
  const data = Buffer.from('fixture')
  const feed = electronFeed(manifest.version, data)
  const zip = 'Flowx-' + manifest.version + '-arm64.zip'
  const sha512 = createHash('sha512').update(data).digest('base64')
  expectFields(feed, { version: manifest.version, path: zip, sha512 })
  assert.deepEqual(feed.files, [{ url: zip, sha512, size: data.length }])
  assert.ok(assets.includes(zip) && assets.includes('latest-mac.yml'))
  assert.ok(!assets.some(name => name.includes('x64')))
})
