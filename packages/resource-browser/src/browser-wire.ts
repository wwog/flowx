import type { Duplex } from 'node:stream'
import { serialize, deserialize } from 'node:v8'

interface Reply {
  id: string
  result?: Record<string, unknown>
  error?: string
}

// Private inherited pipe only. Both ends run the same Electron binary. Keep
// encoded frames binary all the way to HTTP, including embedded newlines.
export function sendReply(pipe: Duplex, message: Reply) {
  const body = serialize(message)
  const size = Buffer.allocUnsafe(4)
  size.writeUInt32BE(body.length)
  pipe.cork()
  pipe.write(size)
  pipe.write(body)
  pipe.uncork()
}

export function receiveReplies(pipe: Duplex, handle: (message: Reply) => void, stop: () => void) {
  let size = 0
  function read() {
    try {
      while (!pipe.destroyed) {
        if (!size) {
          const header = pipe.read(4)
          if (!header) return
          size = header.readUInt32BE()
          if (!size || size > 256 * 1024 * 1024) throw Error('Invalid desktop reply length')
        }
        const body = pipe.read(size)
        if (!body) return
        if (body.length !== size) throw Error('Truncated desktop reply')
        size = 0
        handle(deserialize(body))
      }
    } catch { stop() }
  }
  pipe.on('readable', read)
  pipe.once('end', stop)
  pipe.once('error', stop)
  return () => {
    pipe.off('readable', read)
    pipe.off('end', stop)
    pipe.off('error', stop)
  }
}
