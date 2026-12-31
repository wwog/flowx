// Runs only in an empty, sandboxed, app-owned renderer. No workbench or
// website gets the source capability, IPC or access to a system display.
const { ipcRenderer: ipc } = require('electron')
const fail = () => ipc.send('failed')
ipc.once('capture', (_, config) => capture(config).catch(fail))

async function capture({ source, width, height, offer, codecs, stun, profile }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: source,
      // If congestion control drops the last page update, a static tab has
      // no subsequent paint to correct the remote view. Keep a low refresh
      // floor for direct video only. The relay retains its latest raw frame.
      maxWidth: width, maxHeight: height, maxFrameRate: 60, ...(offer && { minFrameRate: 2 }) } },
  })
  const [track] = stream.getVideoTracks()
  track.contentHint = 'detail'
  track.onended = fail
  if (offer) return direct(track, offer, stun, profile)
  return encode(track, codecs, profile)
}

async function direct(track, offer, stun, profile) {
  const peer = new RTCPeerConnection({ iceServers: stun ? [{ urls: stun }] : [] })
  peer.onicecandidate = ({ candidate }) => ipc.send('candidate', candidate?.candidate ? candidate.toJSON() : null)
  ipc.on('ice', (_, list) => {
    for (const item of list) peer.addIceCandidate(item).catch(() => {})
  })
  const channel = peer.createDataChannel('input', { negotiated: true, id: 0, ordered: true })
  channel.onmessage = ({ data }) => {
    if (typeof data === 'string' && /^ping:[0-9]{1,12}$/.test(data)) {
      if (channel.readyState === 'open') channel.send('pong:' + data.slice(5))
      return
    }
    if (typeof data === 'string' && data.length <= 65536) ipc.send('input', data)
  }
  ipc.on('rejected', (_, message) => {
    if (channel.readyState === 'open') channel.send(message)
  })
  peer.onconnectionstatechange = () => {
    if (['failed', 'closed'].includes(peer.connectionState)) fail()
  }
  // An initial Retina keyframe can exhaust Chromium's default startup
  // budget and suppress the only update to a static page. Seed the
  // direct link, then leave congestion control in charge.
  const sdp = offer.replace(/^a=fmtp:.*(?:profile-level-id|profile-id)=[^\r\n]*/gm, '$&;x-google-start-bitrate=7000')
  await peer.setRemoteDescription({ type: 'offer', sdp })
  const video = peer.getTransceivers().find(t => t.receiver.track.kind === 'video')
  const codecs = RTCRtpSender.getCapabilities('video').codecs
  const rank = codec => codec.mimeType === 'video/VP9' ? 0 : codec.mimeType === 'video/H264' ? 1 : 2
  video.setCodecPreferences(codecs.sort((a, b) => rank(a) - rank(b)))
  video.direction = 'sendonly'
  await video.sender.replaceTrack(track)
  const answer = await peer.createAnswer()
  await peer.setLocalDescription(answer)

  // Retune the running RTP sender without a new offer or new media source.
  // Direct links keep native congestion control. Only adaptive mode permits
  // a resolution reduction when bandwidth or encoder capacity is limited.
  async function apply(next) {
    const params = video.sender.getParameters()
    params.degradationPreference = next.auto ? 'maintain-framerate' : 'maintain-resolution'
    Object.assign(params.encodings[0], { scaleResolutionDownBy: next.scale,
      maxBitrate: next.bitrate, maxFramerate: next.fps })
    await video.sender.setParameters(params)
  }
  await apply(profile)
  let changing = Promise.resolve()
  ipc.on('configure', (_, next) => {
    changing = changing.then(() => apply(next)).catch(fail)
  })
  ipc.send('ready', { answer: answer.sdp })
}

// A tunnel may buffer streaming responses. Encode one frame per outstanding
// read, retaining only the latest raw frame when the network is behind.
// Discarding before encoding preserves every reference the decoder needs.
async function encode(track, codecs, profile) {
  const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader()
  const { width, height, fps, bitrate } = profile
  let config
  for (const codec of ['avc1.42E02A', 'vp8']) {
    if (!codecs.includes(codec)) continue
    const avc = codec.startsWith('avc1')
    const candidate = { codec, width, height, framerate: fps, bitrate, latencyMode: 'realtime',
      ...(avc && { avc: { format: 'annexb' }, hardwareAcceleration: 'prefer-hardware' }) }
    if ((await VideoEncoder.isConfigSupported(candidate)).supported) { config = candidate; break }
  }
  if (!config) return fail()
  let last, dirty = false, waiting = false, busy = false, idle, pace
  let lastKey = -Infinity, due = 0, adjusted = performance.now()
  let skipped = 0, delivered = 0, congested = false
  const encoder = new VideoEncoder({
    error: fail,
    output(chunk) {
      const packet = new Uint8Array(1 + chunk.byteLength)
      packet[0] = Number(chunk.type === 'key')
      chunk.copyTo(packet.subarray(1))
      busy = false
      delivered++
      ipc.send('frame', packet)
    },
  })
  encoder.configure(config)
  function configure(factor) {
    const scale = !profile.auto || factor > .6 ? 1 : factor > .35 ? 4 / 3 : 2
    const even = n => Math.max(2, Math.round(n / scale / 2) * 2)
    const width = even(profile.width), height = even(profile.height)
    const bitrate = Math.max(400000, Math.round(profile.bitrate * factor))
    if (config.width === width && config.height === height && config.bitrate === bitrate &&
        config.framerate === profile.fps) return
    dirty ||= !!last && (config.width !== width || config.height !== height)
    Object.assign(config, { width, height, framerate: profile.fps, bitrate })
    encoder.configure(config)
    lastKey = -Infinity
  }
  function send() {
    if (!waiting || !dirty || busy || pace) return
    const now = performance.now()
    if (due > now + 1) {
      pace = setTimeout(() => { pace = undefined; send() }, due - now)
      return
    }
    const period = 1000 / profile.fps
    due = Math.max(due + period, now + period * .75)
    clearTimeout(idle)
    waiting = dirty = false
    busy = true
    const keyFrame = last.timestamp - lastKey >= 5e6
    if (keyFrame) lastKey = last.timestamp
    encoder.encode(last, { keyFrame })
  }
  function reset() {
    adjusted = performance.now()
    skipped = delivered = 0
    congested = false
  }
  ipc.on('configure', (_, next) => {
    profile = next
    reset()
    configure(1)
    send()
  })
  ipc.on('read', (_, slow) => {
    congested ||= slow
    if (performance.now() - adjusted >= 1500) {
      // Use actual demand, excluding frames dropped by the selected FPS cap.
      // Avoid reconfiguring the encoder for small variations in delivery.
      const current = config.bitrate / profile.bitrate
      const ratio = delivered / Math.max(1, skipped + delivered)
      const target = congested ? current * .7 : skipped > 2 ? Math.sqrt(ratio) : 1
      if (delivered && Math.abs(target - current) > .12) {
        configure(Math.min(1, Math.max(.25, Math.min(target, current + .18))))
      }
      reset()
    }
    waiting = true
    idle = setTimeout(() => {
      waiting = false
      ipc.send('frame', new Uint8Array())
    }, 3000)
    send()
  })
  ipc.send('ready', { codec: config.codec })
  while (true) {
    const { done, value } = await reader.read()
    if (done) return fail()
    if (dirty && !waiting && performance.now() >= due) skipped++
    last?.close()
    last = value
    dirty = true
    send()
  }
}
