// Only the preset and desired cadence cross the trust boundary. Never allow
// the client to supply capture constraints, bitrate or encoder parameters.
export function videoSettings({ quality, fps }) {
  if (!['auto', 'ultra', 'hd', 'sd'].includes(quality) || ![15, 24, 30, 45, 60].includes(fps)) {
    throw Error('Invalid stream settings')
  }
  return { quality, fps }
}

export function videoProfile({ quality, fps }, width, height) {
  const auto = quality === 'auto'
  const scale = quality === 'sd' ? 2 : quality === 'hd' ? 4 / 3 : 1
  const even = value => Math.max(2, 2 * Math.round(value / scale / 2))
  const w = even(width), h = even(height)
  // Screen content reuses most pixels between consecutive frames. Increasing
  // the cadence should not double the bandwidth needed for the same page.
  const rate = Math.sqrt(fps / 60) * (auto ? 4 : 5.5)
  const bitrate = Math.round(Math.min(12000000, Math.max(700000, w * h * rate)))
  return { auto, scale, fps, width: w, height: h, bitrate }
}
