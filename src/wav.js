/** Canonical 16 kHz mono PCM16 WAV validation before the Host forwards audio to the worker. */

function ascii(bytes, offset, length) {
  return String.fromCharCode(...bytes.subarray(offset, offset + length))
}

/**
 * Validate the WAV envelope and audio payload limits.
 * @param bytes - complete WAV file bytes.
 * @param maxDurationSeconds - maximum accepted PCM duration.
 * @returns the audio duration in seconds.
 */
export function validateWave(bytes, maxDurationSeconds) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 45) {
    throw new Error('audio is not a complete WAV recording')
  }
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') {
    throw new Error('audio must be a RIFF/WAVE file')
  }
  let format
  let dataSize
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(bytes, offset, 4)
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8)
    const size = view.getUint32(4, true)
    const start = offset + 8
    if (start + size > bytes.byteLength) throw new Error(`WAV chunk ${id} is truncated`)
    if (id === 'fmt ') {
      if (size < 16) throw new Error('WAV fmt chunk is too short')
      const fmt = new DataView(bytes.buffer, bytes.byteOffset + start, size)
      if (format !== undefined) throw new Error('WAV contains more than one fmt chunk')
      format = {
        audioFormat: fmt.getUint16(0, true),
        channels: fmt.getUint16(2, true),
        sampleRate: fmt.getUint32(4, true),
        byteRate: fmt.getUint32(8, true),
        blockAlign: fmt.getUint16(12, true),
        bitsPerSample: fmt.getUint16(14, true),
      }
    } else if (id === 'data') {
      if (dataSize !== undefined) throw new Error('WAV contains more than one data chunk')
      dataSize = size
    }
    offset = start + size + (size % 2)
  }
  if (format === undefined) throw new Error('WAV is missing its fmt chunk')
  if (dataSize === undefined) throw new Error('WAV is missing its data chunk')
  if (format.audioFormat !== 1 || format.channels !== 1 || format.bitsPerSample !== 16
    || format.sampleRate !== 16000 || format.byteRate !== 32000 || format.blockAlign !== 2) {
    throw new Error('audio must be 16 kHz mono PCM16 WAV')
  }
  if (dataSize === 0 || dataSize % 2 !== 0) throw new Error('WAV contains no complete PCM samples')
  const audioSeconds = dataSize / 32000
  if (audioSeconds > maxDurationSeconds) {
    throw new Error(`recording is ${audioSeconds.toFixed(1)}s, above the ${maxDurationSeconds}s limit`)
  }
  return { audioSeconds }
}
