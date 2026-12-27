// Byte transport and ABI marshalling. Only the Blood module inspects pixels.
export async function createFramegate(source = new URL('./framegate.wasm', import.meta.url)) {
  if (source instanceof URL || typeof source === 'string') {
    const response = await fetch(source)
    if (!response.ok) throw Error('Cannot load Framegate (' + response.status + ')')
    source = await response.arrayBuffer()
  }
  const compiled = await WebAssembly.instantiate(source)
  const e = (compiled.instance ?? compiled).exports
  e.__wasm_call_ctors?.()
  const allocate = n => {
    const p = e.blood_alloc(n, 16) >>> 0
    if (!p) throw RangeError('Insufficient WebAssembly memory')
    return p
  }
  return function open(width, height, {
    channels = 4, stride = width * channels, roi = [0, 0, width, height], tile = null,
    scalar = false
  } = {}) {
    const [x, y, w, h] = roi
    const [tw, th] = tile ?? [0, 0]
    const cfg = [width, height, channels, stride, stride, x, y, w, h, 0, tw, th, +scalar]
    if (cfg.some(v => !Number.isInteger(v) || v < 0 || v > 2147483647) ||
        ![1, 3, 4].includes(channels) || x + w > width || y + h > height ||
        stride < width * channels || (tile !== null && (!tw || !th)) || +scalar > 1)
      throw RangeError('Invalid layout, ROI or tile')
    const nx = tw ? Math.ceil(w / tw) : 0, ny = th ? Math.ceil(h / th) : 0
    const size = width && height ? (height - 1) * stride + width * channels : 0
    const words = 5 * (1 + nx * ny)
    const cap = Math.max(16, Math.ceil(size / 16) * 16)
    const bytes = cap * 2 + 112 + 8 * words
    if (bytes > 0x7fffffff) throw RangeError('Comparison exceeds memory limit')
    const base = allocate(bytes), config = base + cap * 2, out = config + 112
    let prev = base, next = base + cap, ready = false, closed = false
    new BigUint64Array(e.memory.buffer, config, 13).set(cfg.map(BigInt))
    function validate(frame, t) {
      if (closed) throw Error('Closed Framegate session')
      if (!Number.isInteger(t) || t < 0 || t > 255) throw RangeError('Invalid threshold')
      if (!(frame instanceof Uint8Array || frame instanceof Uint8ClampedArray) ||
          frame.byteLength < size) throw RangeError('Expected a complete byte frame')
    }
    function upload(frame, ptr) {
      new Uint8Array(e.memory.buffer, ptr, size).set(frame.subarray(0, size))
    }
    function run(t) {
      new BigUint64Array(e.memory.buffer, config, 13)[9] = BigInt(t)
      const status = e.fg_compare(prev, size, next, size, config, 13, out, words)
      if (status !== 1) throw Error('Framegate status ' + status)
      const values = new BigUint64Array(e.memory.buffer, out, words)
      return {
        count: Number(values[0]), rect: Array.from(values.subarray(1, 5), Number),
        tiles: tile ? values.subarray(5) : null, columns: nx, rows: ny
      }
    }
    return {
      compare(a, b, threshold = 0) {
        validate(a, threshold)
        validate(b, threshold)
        ready = false
        upload(a, prev)
        upload(b, next)
        return run(threshold)
      },
      push(frame, threshold = 0) {
        validate(frame, threshold)
        upload(frame, next)
        const result = ready ? run(threshold) : null
        ;[prev, next] = [next, prev]
        ready = true
        return result
      },
      reset() { ready = false },
      close() {
        if (!closed) e.blood_free(base, bytes)
        closed = true
      }
    }
  }
}
