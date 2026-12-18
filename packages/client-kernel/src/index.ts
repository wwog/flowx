import { fileURLToPath } from 'node:url'

/**
 * Host-side helper: absolute path of the browser ES module served by
 * flowx-client-modules at /flowx/client-kernel.js.
 */
export const clientKernelPath = fileURLToPath(new URL('./kernel.js', import.meta.url))
