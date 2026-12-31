// Start with the immediately available still image. Keep it beneath the
// live surface until the decoder has actually presented its first frame.
export function liveVideo({ target, signal, jpeg, request, packets, tunnel, stun, token, fail, preferences, status, ping }) {
  let channel, still, attempt, timer, probe, retries = 0, path, sample = 0, rtt, sent
  function route(next) {
    probe?.abort()
    path = next
    sample++
    rtt = undefined
    status(next)
    if (next !== 'connecting') measure()
  }
  // Measure the actual control path, never the duration of an image long poll.
  function measure() {
    if (signal.aborted || path === 'connecting') return
    const current = ++sample
    sent = performance.now()
    if (path === 'direct') {
      if (channel?.readyState === 'open') channel.send('ping:' + current)
      return
    }
    probe?.abort()
    const controller = probe = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 3500)
    ping(controller.signal).then(() => {
      if (current === sample && !signal.aborted) {
        rtt = performance.now() - sent
        status(path, rtt)
      }
    }).catch(() => { if (current === sample && !signal.aborted) status(path) })
      .finally(() => clearTimeout(timeout))
  }
  const interval = setInterval(measure, 4000)
  function fallback() {
    if (still || signal.aborted) return
    target.dataset.transport = 'connecting'
    route('connecting')
    still = new AbortController()
    void jpeg(still.signal)
  }
  function close() {
    clearTimeout(timer)
    clearInterval(interval)
    probe?.abort()
    attempt?.abort()
    still?.abort()
  }
  signal.addEventListener('abort', close, { once: true })
  fallback()
  async function connect(rtc) {
    const controller = attempt = new AbortController()
    const stop = () => controller.abort()
    const cancel = controller.signal
    const id = token()
    const call = data => request({ ...data, token: id }, cancel)
    const initial = preferences.current
    let pending = Promise.resolve()
    const configure = settings => {
      pending = pending.then(() => call({ action: 'configure', ...settings })).catch(stop)
    }
    const timeout = setTimeout(stop, 5500)
    let started = false
    function present(node, mode) {
      if (started || cancel.aborted) return
      started = true
      retries = 0
      // Only pause the bitmap sink once video is actually usable.
      void call({ action: 'live' }).catch(stop)
      clearTimeout(timeout)
      still?.abort()
      still = undefined
      target.dataset.transport = mode
      route(mode === 'webrtc' ? 'direct' : tunnel ? 'tunnel' : 'relay')
      preferences.subscribe(configure, cancel)
      if (preferences.current !== initial) configure(preferences.current)
      node.className = 'rb-remote-video'
      target.append(node)
      cancel.addEventListener('abort', () => node.remove(), { once: true })
    }
    cancel.addEventListener('abort', () => {
      clearTimeout(timeout)
      channel = undefined
      void request({ token: id, action: 'stop' }).catch(() => {})
      fallback()
      if (!signal.aborted) {
        target.dataset.transport = 'jpeg'
        route('jpeg')
      }
    }, { once: true })
    try {
      if (rtc) {
        await receivePeer({ call, cancel, stop, present, fail, stun, initial,
          input(data) {
            channel = data
            if (path === 'direct') measure()
          },
          pong(id) {
            if (!cancel.aborted && id === sample && path === 'direct') status(path, performance.now() - sent)
          },
        })
      } else {
        await receivePackets({ call, cancel, stop, present, initial,
          credits: () => Math.min(6, Math.max(2, Math.ceil((rtt ?? 30) * preferences.current.fps / 1000) + 1)),
          read: (sequence, slow) => packets(id, sequence, slow, cancel) })
      }
    } catch { stop() }
    if (signal.aborted) return
    if (rtc && window.VideoDecoder) return connect(false)
    // Retry a slow first navigation or temporary network loss. Unsupported
    // configurations settle on images instead of spinning up new renderers.
    if (started || retries++ < 2) timer = setTimeout(start, 1500 * (1 + retries))
  }
  function start() {
    if (signal.aborted) return
    const rtc = !!window.RTCPeerConnection
    if (rtc || window.VideoDecoder) void connect(rtc)
    else { target.dataset.transport = 'jpeg'; route('jpeg') }
  }
  timer = setTimeout(start, 150)
  return events => {
    if (target.dataset.transport !== 'webrtc' || channel?.readyState !== 'open') return false
    const data = JSON.stringify(events)
    if (data.length > 65536 || channel.bufferedAmount > 262144) return false
    try { channel.send(data); return true } catch { return false }
  }
}

async function receivePeer({ call, cancel, stop, present, input, fail, stun, initial, pong }) {
  const peer = new RTCPeerConnection({ iceServers: stun ? [{ urls: stun }] : [] })
  const candidates = []
  let complete = false
  peer.onicecandidate = ({ candidate }) => {
    if (candidate?.candidate) candidates.push(candidate.toJSON())
    else complete = true
  }
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  const closed = new Promise(resolve => cancel.addEventListener('abort', () => {
    peer.close()
    video.srcObject = null
    resolve()
  }, { once: true }))
  const channel = peer.createDataChannel('input', { negotiated: true, id: 0, ordered: true })
  channel.onmessage = event => event.data.startsWith('pong:') ? pong(+event.data.slice(5)) : fail(event.data)
  channel.onopen = () => { if (!cancel.aborted) input(channel) }
  channel.onclose = stop
  peer.onconnectionstatechange = () => {
    if (['failed', 'disconnected', 'closed'].includes(peer.connectionState)) stop()
  }
  peer.ontrack = ({ track, receiver }) => {
    if ('playoutDelayHint' in receiver) receiver.playoutDelayHint = 0
    if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 0
    track.onended = stop
    if (window.MediaStreamTrackProcessor) {
      const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader()
      const paint = surface(present, 'webrtc')
      cancel.addEventListener('abort', () => reader.cancel().catch(() => {}), { once: true })
      async function consume() {
        while (!cancel.aborted) {
          const { done, value } = await reader.read()
          if (done) return stop()
          paint(value)
        }
      }
      void consume().catch(stop)
      return
    }
    video.srcObject = new MediaStream([track])
    video.onplaying = () => present(video, 'webrtc')
    video.play().catch(stop)
  }
  const videoTransceiver = peer.addTransceiver('video', { direction: 'recvonly' })
  if (videoTransceiver.setCodecPreferences && window.RTCRtpReceiver?.getCapabilities) {
    const codecs = RTCRtpReceiver.getCapabilities('video')?.codecs
    const rank = codec => codec.mimeType === 'video/VP9' ? 0 : codec.mimeType === 'video/H264' ? 1 : 2
    if (codecs) videoTransceiver.setCodecPreferences(codecs.sort((a, b) => rank(a) - rank(b)))
  }
  // Trickle ICE over the existing authenticated listener. Host candidates
  // can connect while the two STUN lookups are still pending.
  const offer = await peer.createOffer()
  await peer.setLocalDescription(offer)
  if (cancel.aborted) return
  const { answer } = await call({ action: 'start', offer: offer.sdp, ...initial })
  await peer.setRemoteDescription({ type: 'answer', sdp: answer })
  while (!cancel.aborted && peer.connectionState !== 'connected') {
    const sentAll = complete
    const result = await call({ action: 'ice', candidates: candidates.splice(0) })
    for (const item of result.candidates) await peer.addIceCandidate(item).catch(() => {})
    if (sentAll && result.complete) break
    await new Promise(resolve => setTimeout(resolve, 90))
  }
  if (cancel.aborted) return
  const lease = setInterval(() => call({ action: 'keep' }).catch(stop), 6000)
  await closed
  clearInterval(lease)
}

async function receivePackets({ call, cancel, stop, present, initial, credits, read }) {
  const codecs = []
  for (const codec of ['avc1.42E02A', 'vp8']) {
    if ((await VideoDecoder.isConfigSupported({ codec })).supported) codecs.push(codec)
  }
  if (!codecs.length || cancel.aborted) return stop()
  const { codec } = await call({ action: 'start', codecs, ...initial })
  if (cancel.aborted || !codecs.includes(codec)) return stop()
  const decoder = new VideoDecoder({ error: stop, output: surface(present, codec) })
  cancel.addEventListener('abort', () => {
    if (decoder.state !== 'closed') decoder.close()
  }, { once: true })
  decoder.configure({ codec, optimizeForLatency: true })
  // Cover the measured round trip on multiplexed transports. HTTP/1 needs
  // free connection slots for input, the status watch and other tabs.
  const multiplexed = ['h2', 'h3'].includes(performance.getEntriesByType('navigation')[0]?.nextHopProtocol)
  const queue = []
  let sequence = 0
  while (!cancel.aborted) {
    const limit = multiplexed ? credits() : 2
    while (queue.length < limit) queue.push(read(sequence++, decoder.decodeQueueSize > 3).catch(stop))
    const buffer = await queue.shift()
    if (cancel.aborted) return
    if (!buffer.byteLength) continue
    if (decoder.decodeQueueSize > 10) return stop()
    const type = new Uint8Array(buffer)[0] ? 'key' : 'delta'
    decoder.decode(new EncodedVideoChunk({ type, timestamp: Math.round(performance.now() * 1000),
      data: new Uint8Array(buffer, 1) }))
  }
}

// Draw on decode rather than waiting for an additional video playback
// buffer. The processor's single-slot queue discards obsolete output.
function surface(present, mode) {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { alpha: false, desynchronized: true })
  return frame => {
    try {
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth
        canvas.height = frame.displayHeight
      }
      context.drawImage(frame, 0, 0)
      present(canvas, mode)
    } finally { frame.close() }
  }
}
