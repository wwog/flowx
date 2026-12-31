// Start with the immediately available still image. Keep it beneath the
// live surface until the decoder has actually presented its first frame.
export function liveVideo({ target, signal, jpeg, request, packets, direct, token, fail }) {
  let channel, still, attempt, timer, retries = 0
  function fallback() {
    if (still || signal.aborted) return
    target.dataset.transport = 'jpeg'
    still = new AbortController()
    void jpeg(still.signal)
  }
  function close() {
    clearTimeout(timer)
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
      node.className = 'rb-remote-video'
      target.append(node)
      cancel.addEventListener('abort', () => node.remove(), { once: true })
    }
    cancel.addEventListener('abort', () => {
      clearTimeout(timeout)
      channel = undefined
      void request({ token: id, action: 'stop' }).catch(() => {})
      fallback()
    }, { once: true })
    try {
      if (rtc) {
        await receivePeer({ call, cancel, stop, present, fail, input: data => { channel = data } })
      } else {
        await receivePackets({ call, cancel, stop, present, read: (sequence, slow) => packets(id, sequence, slow, cancel) })
      }
    } catch { stop() }
    if (signal.aborted) return
    if (rtc && !started && window.VideoDecoder) return connect(false)
    // Retry a slow first navigation or temporary network loss. Unsupported
    // configurations settle on images instead of spinning up new renderers.
    if (started || retries++ < 2) timer = setTimeout(start, 1500 * (1 + retries))
  }
  function start() {
    if (signal.aborted) return
    const rtc = direct && !!window.RTCPeerConnection
    if (rtc || window.VideoDecoder) void connect(rtc)
  }
  timer = setTimeout(start, 150)
  return events => {
    if (target.dataset.transport !== 'webrtc' || channel?.readyState !== 'open') return false
    const data = JSON.stringify(events)
    if (data.length > 65536 || channel.bufferedAmount > 262144) return false
    try { channel.send(data); return true } catch { return false }
  }
}

async function receivePeer({ call, cancel, stop, present, input, fail }) {
  const peer = new RTCPeerConnection({ iceServers: [] })
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  const closed = new Promise(resolve => cancel.addEventListener('abort', () => {
    peer.close()
    video.srcObject = null
    resolve()
  }, { once: true }))
  const channel = peer.createDataChannel('input', { negotiated: true, id: 0, ordered: true })
  channel.onmessage = event => fail(event.data)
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
    const rank = codec => codec.mimeType === 'video/H264' ? 0 : 1
    if (codecs) videoTransceiver.setCodecPreferences(codecs.sort((a, b) => rank(a) - rank(b)))
  }
  await peer.setLocalDescription(await peer.createOffer())
  if (peer.iceGatheringState !== 'complete') await new Promise(resolve => {
    const timer = setTimeout(resolve, 600)
    peer.onicegatheringstatechange = () => {
      if (peer.iceGatheringState === 'complete') { clearTimeout(timer); resolve() }
    }
  })
  if (cancel.aborted) return
  const { answer } = await call({ action: 'start', offer: peer.localDescription.sdp })
  await peer.setRemoteDescription({ type: 'answer', sdp: answer })
  const lease = setInterval(() => call({ action: 'keep' }).catch(stop), 6000)
  await closed
  clearInterval(lease)
}

async function receivePackets({ call, cancel, stop, present, read }) {
  const codecs = []
  for (const codec of ['avc1.42E02A', 'vp8']) {
    if ((await VideoDecoder.isConfigSupported({ codec })).supported) codecs.push(codec)
  }
  if (!codecs.length || cancel.aborted) return stop()
  const { codec } = await call({ action: 'start', codecs })
  if (cancel.aborted || !codecs.includes(codec)) return stop()
  const decoder = new VideoDecoder({ error: stop, output: surface(present, codec) })
  cancel.addEventListener('abort', () => {
    if (decoder.state !== 'closed') decoder.close()
  }, { once: true })
  decoder.configure({ codec, optimizeForLatency: true })
  // Keep the next credits in flight so a frame can leave the Mac
  // immediately. Leave connection slots for input, watch and other tabs.
  const multiplexed = ['h2', 'h3'].includes(performance.getEntriesByType('navigation')[0]?.nextHopProtocol)
  const queue = []
  let sequence = 0, timestamp = 0, slow = false
  while (!cancel.aborted) {
    while (queue.length < (multiplexed ? 3 : 2)) {
      queue.push(read(sequence++, slow).catch(stop))
    }
    const buffer = await queue.shift()
    if (cancel.aborted) return
    const view = new DataView(buffer)
    let count = 0
    for (let i = 0; i < buffer.byteLength;) {
      const length = view.getUint32(i)
      const type = view.getUint8(i + 4) ? 'key' : 'delta'
      decoder.decode(new EncodedVideoChunk({ type, timestamp: timestamp += 33333, data: new Uint8Array(buffer, i + 5, length) }))
      i += 5 + length
      count++
    }
    slow = count >= 6 || decoder.decodeQueueSize > 6
    if (decoder.decodeQueueSize > 20) return stop()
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
