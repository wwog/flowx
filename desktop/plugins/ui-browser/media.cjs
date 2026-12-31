// Runs only in an empty, sandboxed, app-owned renderer. No workbench or
// website gets the source capability, IPC or access to a system display.
const { ipcRenderer: ipc } = require('electron')
const fail = () => ipc.send('failed')
ipc.once('capture', (_, config) => capture(config).catch(fail))

async function capture({ source, width, height, offer, codecs }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: source,
      maxWidth: width, maxHeight: height, maxFrameRate: offer ? 60 : 30 } },
  })
  const [track] = stream.getVideoTracks()
  track.contentHint = 'detail'
  track.onended = fail
  if (offer) return direct(track, offer)
  return encode(track, codecs, width, height)
}

async function direct(track, offer) {
  const peer = new RTCPeerConnection({ iceServers: [] })
  const channel = peer.createDataChannel('input', { negotiated: true, id: 0, ordered: true })
  channel.onmessage = ({ data }) => {
    if (typeof data === 'string' && data.length <= 65536) ipc.send('input', data)
  }
  ipc.on('rejected', (_, message) => {
    if (channel.readyState === 'open') channel.send(message)
  })
  peer.onconnectionstatechange = () => {
    if (['failed', 'closed'].includes(peer.connectionState)) fail()
  }
  // An initial Retina keyframe can exhaust Chromium's default startup
  // budget and suppress the only update to a static page. Seed AVC on the
  // direct link, then leave congestion control in charge.
  const sdp = offer.replace(/^a=fmtp:.*profile-level-id=[^\r\n]*/gm, '$&;x-google-start-bitrate=7000')
  await peer.setRemoteDescription({ type: 'offer', sdp })
  const video = peer.getTransceivers().find(t => t.receiver.track.kind === 'video')
  const codecs = RTCRtpSender.getCapabilities('video').codecs
  const rank = codec => codec.mimeType === 'video/H264' ? 0 : 1
  video.setCodecPreferences(codecs.sort((a, b) => rank(a) - rank(b)))
  video.direction = 'sendonly'
  await video.sender.replaceTrack(track)
  await peer.setLocalDescription(await peer.createAnswer())
  const parameters = video.sender.getParameters()
  parameters.degradationPreference = 'maintain-resolution'
  Object.assign(parameters.encodings[0], { maxBitrate: 16000000, maxFramerate: 60 })
  await video.sender.setParameters(parameters)
  // Host candidates only. No third-party signalling, STUN or relay service.
  if (peer.iceGatheringState !== 'complete') await new Promise(resolve => {
    const timer = setTimeout(resolve, 600)
    peer.onicegatheringstatechange = () => {
      if (peer.iceGatheringState === 'complete') { clearTimeout(timer); resolve() }
    }
  })
  ipc.send('ready', { answer: peer.localDescription.sdp })
}

// Tunnels can buffer streaming responses. Send a bounded group of dependent
// frames per read, including Annex B parameter sets on each AVC key frame.
async function encode(track, codecs, width, height) {
  const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader()
  const ceiling = Math.min(10000000, Math.max(1800000, width * height * 4))
  let config
  for (const codec of ['avc1.42E02A', 'vp8']) {
    if (!codecs.includes(codec)) continue
    const avc = codec.startsWith('avc1')
    const candidate = { codec, width, height, framerate: 30, bitrate: ceiling, latencyMode: 'realtime',
      ...(avc && { avc: { format: 'annexb' }, hardwareAcceleration: 'prefer-hardware' }) }
    if ((await VideoEncoder.isConfigSupported(candidate)).supported) { config = candidate; break }
  }
  if (!config) return fail()
  let pending = [], bytes = 0, waiting = false, sequence = 0, lastKey = -Infinity
  let idle, last, recovering = false, congested = false, adjusted = performance.now()
  function flush() {
    if (!waiting || !pending.length) return
    clearTimeout(idle)
    ipc.send('frames', pending)
    waiting = false
    pending = []
    bytes = 0
  }
  // Never discard a reference frame and then deliver its dependents. If
  // the consumer falls behind, resynchronise on the newest captured image.
  function keyframe() {
    recovering = true
    pending = []
    bytes = 0
    encoder.encode(last, { keyFrame: true })
    lastKey = last.timestamp
  }
  const encoder = new VideoEncoder({
    error: fail,
    output(chunk) {
      const key = chunk.type === 'key'
      if (recovering && !key) return
      recovering = false
      if (!key && (pending.length >= 10 || bytes + chunk.byteLength > 1500000)) {
        congested = true
        keyframe()
        return
      }
      if (key) { pending = []; bytes = 0 }
      // Each record has a 4-byte big-endian payload length and a key flag.
      const packet = new Uint8Array(5 + chunk.byteLength)
      new DataView(packet.buffer).setUint32(0, chunk.byteLength)
      packet[4] = Number(key)
      chunk.copyTo(packet.subarray(5))
      pending.push(packet)
      bytes += packet.length
      flush()
    },
  })
  encoder.configure(config)
  ipc.on('read', (_, slow) => {
    waiting = true
    idle = setTimeout(() => {
      waiting = false
      ipc.send('frames', [])
    }, 5000)
    const now = performance.now()
    if (now - adjusted > 1500) {
      const next = Math.round(Math.max(600000, Math.min(ceiling,
        config.bitrate * (slow || congested ? .65 : 1.15))))
      if (next !== config.bitrate) {
        config.bitrate = next
        encoder.configure(config)
        lastKey = -Infinity
      }
      adjusted = now
      congested = false
    }
    flush()
  })
  ipc.send('ready', { codec: config.codec })
  while (true) {
    const { done, value } = await reader.read()
    if (done) return fail()
    last?.close()
    last = value
    if (encoder.encodeQueueSize > 1) {
      // A static page might not paint again. Always encode the last frame.
      const current = ++sequence
      encoder.ondequeue = () => {
        if (encoder.encodeQueueSize || current !== sequence) return
        encoder.ondequeue = null
        keyframe()
      }
      continue
    }
    sequence++
    const keyFrame = value.timestamp - lastKey >= 3e6
    if (keyFrame) lastKey = value.timestamp
    encoder.encode(value, { keyFrame })
  }
}
