/** Authenticated Host HTTP routes for the browser half of the voice input plugin. */
import { validateWave } from './wav.js'
import { VoiceWorkerError } from './worker.js'

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

function httpError(status, code, message) {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    let done = false
    const chunks = []
    const cleanup = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onAborted)
    }
    const fail = (error) => {
      if (done) return
      done = true
      cleanup()
      req.resume()
      reject(error)
    }
    const onData = (chunk) => {
      size += chunk.length
      if (size > limit) {
        fail(httpError(413, 'invalid-audio', `request body exceeds ${limit} bytes`))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      if (done) return
      done = true
      cleanup()
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.trim() === '') {
        reject(httpError(400, 'invalid-audio', 'request body must be JSON'))
        return
      }
      let value
      try {
        value = JSON.parse(text)
      } catch {
        reject(httpError(400, 'invalid-audio', 'request body is not valid JSON'))
        return
      }
      resolve(value)
    }
    const onError = (error) => { fail(httpError(400, 'invalid-audio', `failed to read request body: ${error.message}`)) }
    const onAborted = () => { fail(httpError(400, 'invalid-audio', 'request was aborted before the body arrived')) }
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
  })
}

function decodeAudio(value, config) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw httpError(400, 'invalid-audio', 'request body must be a JSON object')
  }
  if (value.partial !== undefined && typeof value.partial !== 'boolean') {
    throw httpError(400, 'invalid-audio', 'partial must be a boolean')
  }
  const encoded = value.audioBase64
  if (typeof encoded !== 'string' || encoded === '') {
    throw httpError(400, 'invalid-audio', 'audioBase64 must be a non-empty string')
  }
  if (encoded.length > Math.ceil(config.maxAudioBytes / 3) * 4) {
    throw httpError(413, 'invalid-audio', 'recording exceeds the configured byte limit')
  }
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.toString('base64') !== encoded) {
    throw httpError(400, 'invalid-audio', 'audioBase64 must use canonical base64 encoding')
  }
  if (bytes.length > config.maxAudioBytes) {
    throw httpError(413, 'invalid-audio', 'recording exceeds the configured byte limit')
  }
  try {
    validateWave(bytes, config.maxDurationSeconds)
  } catch (error) {
    throw httpError(400, 'invalid-audio', error instanceof Error ? error.message : String(error))
  }
  return bytes
}

/**
 * Register the config and transcription routes on the authenticated Web server.
 * @param webServer - host web server registration surface.
 * @param config - validated voice input config.
 * @param worker - shared Python worker.
 * @param logger - optional Host logger.
 * @returns disposer removing both routes.
 */
export function registerRoutes(webServer, config, worker, logger) {
  const publicConfig = {
    shortcut: config.shortcut,
    annotation: config.annotation,
    language: config.language,
    maxAudioBytes: config.maxAudioBytes,
    maxDurationSeconds: config.maxDurationSeconds,
    streaming: config.streaming,
    streamingIntervalMs: config.streamingIntervalMs,
    segmentSilenceMs: config.segmentSilenceMs,
    maxSegmentSeconds: config.maxSegmentSeconds,
    vadThreshold: config.vadThreshold,
  }
  const removeConfig = webServer.register({
    kind: 'exact',
    path: '/api/voice-input.config',
    auth: 'required',
    handler: (req, res) => {
      if (req.method !== 'GET') {
        sendJson(res, 405, { code: 'method-not-allowed', error: 'method not allowed' })
        return
      }
      sendJson(res, 200, { ...publicConfig, worker: worker.info() })
    },
  })
  const removeTranscribe = webServer.register({
    kind: 'exact',
    path: '/api/voice-input.transcribe',
    auth: 'required',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { code: 'method-not-allowed', error: 'method not allowed' })
        return
      }
      const abort = new AbortController()
      const onClose = () => {
        if (!res.writableEnded) abort.abort()
      }
      res.on('close', onClose)
      try {
        const bodyLimit = Math.ceil(config.maxAudioBytes / 3) * 4 + 64 * 1024
        const body = await readJson(req, bodyLimit)
        const partial = body !== null && typeof body === 'object' && body.partial === true
        const bytes = decodeAudio(body, config)
        const result = await worker.transcribe(bytes, abort.signal)
        if (res.writableEnded) return
        sendJson(res, 200, {
          text: result.text,
          language: result.language,
          audioSeconds: result.audioSeconds,
          inferenceSeconds: result.inferenceSeconds,
          annotation: config.annotation,
        })
        if (!partial) {
          logger?.info?.('voice-input: transcribed %.2fs of audio in %.2fs',
            result.audioSeconds, result.inferenceSeconds)
        }
      } catch (error) {
        if (res.writableEnded) return
        if (error instanceof Error && error.name === 'AbortError') {
          sendJson(res, 499, { code: 'cancelled', error: 'transcription cancelled' })
          return
        }
        if (error instanceof VoiceWorkerError) {
          const status = error.code === 'timeout' ? 504 : error.code === 'worker-unavailable' ? 503 : 500
          sendJson(res, status, { code: error.code, error: error.message })
          return
        }
        if (typeof error === 'object' && error !== null && typeof error.status === 'number') {
          sendJson(res, error.status, { code: error.code ?? 'invalid-audio', error: error.message })
          return
        }
        logger?.warn?.('voice-input: transcription route failed: %s', error instanceof Error ? error.stack ?? error.message : String(error))
        sendJson(res, 500, { code: 'internal', error: error instanceof Error ? error.message : String(error) })
      } finally {
        res.off('close', onClose)
      }
    },
  })
  return () => {
    removeTranscribe()
    removeConfig()
  }
}
