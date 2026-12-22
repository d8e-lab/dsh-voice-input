/**
 * Browser half of the local voice input bundle: a composer toolbar control,
 * Alt+Shift+V toggle, microphone capture, and speech-to-text annotated insertion.
 */
window.__ModuleLoader__.load({
  id: '@local/voice-input',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useLayoutEffect, useRef, useState } = React

    const NS = 'voice-input'
    const CARD_SELECTOR = '[data-composer-card]'
    const MODIFIERS = ['control', 'alt', 'shift', 'meta']
    const DEFAULT_SHORTCUT = { code: 'KeyV', modifiers: ['alt', 'shift'] }
    const DEFAULT_CONFIG = {
      shortcut: DEFAULT_SHORTCUT,
      annotation: '',
      maxDurationSeconds: 120,
      streaming: true,
      streamingIntervalMs: 600,
      segmentSilenceMs: 450,
      maxSegmentSeconds: 8,
      vadThreshold: 0.01,
    }

    const EN = {
      shortcut: 'Dictate',
      start: 'Start voice input',
      stop: 'Stop recording and transcribe',
      cancel: 'Cancel voice input',
      discard: 'Discard transcript',
      insert: 'Insert transcript',
      requesting: 'Waiting for microphone permission…',
      recording: 'Recording… press {shortcut} to stop',
      transcribing: 'Transcribing…',
      empty: 'No speech recognized.',
      failed: 'Voice input failed: {message}',
      conflict: 'The draft changed. The transcript is kept; insert it at the current cursor.',
      unavailable: 'This browser cannot record from a microphone.',
      permission: 'Microphone permission was not granted.',
      interrupted: 'Recording was interrupted. Try again.',
      deviceMissing: 'No microphone is available.',
      liveLabel: 'Live transcript',
    }

    const ZH = {
      shortcut: '语音输入',
      start: '开始语音输入',
      stop: '停止录音并转写',
      cancel: '取消语音输入',
      discard: '丢弃识别文字',
      insert: '插入识别文字',
      requesting: '等待麦克风权限…',
      recording: '正在录音…按 {shortcut} 停止',
      transcribing: '正在识别…',
      empty: '未识别到语音',
      failed: '语音输入失败：{message}',
      conflict: '草稿已变化，识别文字已保留；可在当前光标处插入。',
      unavailable: '当前浏览器不支持麦克风录音。',
      permission: '未获得麦克风权限。',
      interrupted: '录音中断，请重试。',
      deviceMissing: '未找到可用的麦克风。',
      liveLabel: '实时转写',
    }

    const STYLES = {
      triggerAnchor: { display: 'inline-flex', flex: 'none' },
      trigger: {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 28, height: 28, padding: 0, border: 'none', borderRadius: 6,
        background: 'transparent', color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', flex: 'none',
      },
      captureRow: { display: 'flex', alignItems: 'center', gap: 10, width: '100%', minWidth: 0, minHeight: 34 },
      roundButton: {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 32, height: 32, padding: 0, border: 'none', borderRadius: '50%',
        flex: 'none', background: 'var(--dsw-alias-interactive-bg-hover-solid)',
        color: 'var(--dsw-alias-label-primary)', cursor: 'pointer',
      },
      message: {
        flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
        fontSize: 12, color: 'var(--dsw-alias-label-secondary)',
      },
      error: {
        flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
        fontSize: 12, color: 'var(--dsw-alias-state-error-primary)',
      },
      inlineAction: {
        flex: 'none', height: 28, padding: '0 10px', border: '0.5px solid var(--dsw-alias-border-l1)',
        borderRadius: 8, background: 'transparent', color: 'var(--dsw-alias-label-primary)',
        font: 'inherit', fontSize: 12, cursor: 'pointer',
      },
      livePanel: {
        position: 'absolute', left: 0, right: 0, bottom: 'calc(100% + 6px)',
        maxHeight: '28vh', overflowY: 'auto', padding: '10px 14px',
        border: '0.5px solid var(--dsw-alias-border-l1)', borderRadius: 10,
        background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)',
        boxShadow: 'var(--dsw-elevation-shadow-l2, 0 8px 24px rgba(0, 0, 0, 0.16))',
        pointerEvents: 'none',
      },
      liveLabel: {
        marginBottom: 4, fontSize: 11, lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)',
      },
      liveText: {
        fontSize: 13, lineHeight: '20px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
      },
    }

    function icon(name) {
      if (name === 'mic') {
        return h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, fill: 'none', 'aria-hidden': true },
          h('rect', { x: 5.5, y: 1.8, width: 5, height: 8, rx: 2.5, fill: 'currentColor' }),
          h('path', { d: 'M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.2M5.6 14.2h4.8',
            stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }))
      }
      if (name === 'stop') {
        return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true },
          h('rect', { x: 3.5, y: 3.5, width: 9, height: 9, rx: 2.5, fill: 'currentColor' }))
      }
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M4 4l8 8M12 4l-8 8', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }))
    }

    class RecordingError extends Error {
      constructor(kind) {
        super(kind)
        this.name = 'RecordingError'
        this.kind = kind
      }
    }

    /** Encode mono floating-point samples as canonical 16 kHz PCM16 WAV. */
    function encodeWave(samples) {
      const bytes = new Uint8Array(44 + samples.length * 2)
      const view = new DataView(bytes.buffer)
      const text = (at, value) => { for (let i = 0; i < value.length; i += 1) bytes[at + i] = value.charCodeAt(i) }
      text(0, 'RIFF')
      view.setUint32(4, bytes.length - 8, true)
      text(8, 'WAVE')
      text(12, 'fmt ')
      view.setUint32(16, 16, true)
      view.setUint16(20, 1, true)
      view.setUint16(22, 1, true)
      view.setUint32(24, 16000, true)
      view.setUint32(28, 32000, true)
      view.setUint16(32, 2, true)
      view.setUint16(34, 16, true)
      text(36, 'data')
      view.setUint32(40, samples.length * 2, true)
      for (let i = 0; i < samples.length; i += 1) {
        const value = Math.max(-1, Math.min(1, samples[i]))
        view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
      }
      return bytes
    }

    function audioBase64(bytes) {
      let text = ''
      for (let i = 0; i < bytes.length; i += 8192) {
        text += String.fromCharCode(...bytes.subarray(i, i + 8192))
      }
      return btoa(text)
    }

    /** Incremental linear-interpolation resampler for the live transcription preview. */
    class StreamResampler {
      constructor(inputRate, outputRate) {
        this.ratio = inputRate / outputRate
        this.buffer = new Float32Array(0)
        this.phase = 0
      }

      process(input) {
        if (this.ratio === 1) return new Float32Array(input)
        const data = new Float32Array(this.buffer.length + input.length)
        data.set(this.buffer)
        data.set(input, this.buffer.length)
        const output = []
        let position = this.phase
        while (position < data.length - 1) {
          const index = Math.floor(position)
          const fraction = position - index
          output.push(data[index] * (1 - fraction) + data[index + 1] * fraction)
          position += this.ratio
        }
        const keepFrom = Math.min(data.length, Math.floor(position))
        this.buffer = data.slice(keepFrom)
        this.phase = position - keepFrom
        return Float32Array.from(output)
      }
    }

    /** One microphone acquisition and MediaRecorder capture with live PCM resampling. */
    class Recording {
      constructor() {
        this.stream = undefined
        this.recorder = undefined
        this.context = undefined
        this.chunks = []
        this.pcmChunks = []
        this.pcmStarts = []
        this.pcmSamples = 0
        this.resampler = undefined
        this.pcmNodes = undefined
        this.keepPcm = false
        this.lifetime = new AbortController()
        this.disposal = undefined
      }

      async start(onError) {
        if (typeof MediaRecorder === 'undefined') throw new RecordingError('unavailable')
        const devices = navigator.mediaDevices
        if (!devices || typeof devices.getUserMedia !== 'function') throw new RecordingError('unavailable')
        this.context = new AudioContext()
        let stream
        try {
          stream = await devices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true },
            video: false,
          })
        } catch (error) {
          await this.dispose()
          if (error instanceof DOMException) {
            if (error.name === 'NotAllowedError') throw new RecordingError('permission')
            if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
              throw new RecordingError('deviceMissing')
            }
          }
          throw error
        }
        if (this.lifetime.signal.aborted) {
          stream.getTracks().forEach(track => { track.stop() })
          await this.dispose()
          throw new RecordingError('cancelled')
        }
        this.stream = stream
        try {
          this.resampler = new StreamResampler(this.context.sampleRate, 16000)
          const source = this.context.createMediaStreamSource(stream)
          const processor = this.context.createScriptProcessor(4096, 1, 1)
          const silent = this.context.createGain()
          silent.gain.value = 0
          processor.onaudioprocess = (event) => {
            if (this.lifetime.signal.aborted) return
            const samples = this.resampler.process(event.inputBuffer.getChannelData(0))
            if (samples.length === 0) return
            this.pcmStarts.push(this.pcmSamples)
            this.pcmChunks.push(samples)
            this.pcmSamples += samples.length
          }
          source.connect(processor)
          processor.connect(silent)
          silent.connect(this.context.destination)
          this.pcmNodes = { source, processor, silent }
          void this.context.resume().catch(() => {
            // Capture starts on the next user activation; the MediaRecorder path still records the final audio.
          })
          for (const track of stream.getTracks()) {
            track.addEventListener('ended', () => { this.interrupted(onError) }, { signal: this.lifetime.signal })
          }
          this.recorder = new MediaRecorder(stream)
          this.recorder.ondataavailable = (event) => {
            if (!this.lifetime.signal.aborted && event.data.size > 0) this.chunks.push(event.data)
          }
          this.recorder.onerror = () => { this.interrupted(onError) }
          this.recorder.start()
        } catch (error) {
          await this.dispose()
          throw error
        }
      }

      get capturedSamples() {
        return this.pcmSamples
      }

      /** Copy one sample range from the captured 16 kHz PCM stream. */
      copySamples(start, end) {
        const from = Math.max(0, Math.min(this.pcmSamples, Math.floor(start)))
        const to = Math.max(from, Math.min(this.pcmSamples, Math.floor(end)))
        const output = new Float32Array(to - from)
        if (to === from) return output
        let low = 0
        let high = this.pcmStarts.length - 1
        while (low < high) {
          const middle = Math.ceil((low + high) / 2)
          if (this.pcmStarts[middle] <= from) low = middle
          else high = middle - 1
        }
        let cursor = from
        for (let index = low; index < this.pcmChunks.length && cursor < to; index += 1) {
          const chunk = this.pcmChunks[index]
          const chunkStart = this.pcmStarts[index]
          const chunkEnd = chunkStart + chunk.length
          if (chunkEnd <= cursor) continue
          const sliceStart = Math.max(0, cursor - chunkStart)
          const sliceEnd = Math.min(chunk.length, to - chunkStart)
          output.set(chunk.subarray(sliceStart, sliceEnd), cursor - from)
          cursor += sliceEnd - sliceStart
        }
        return output
      }

      /** RMS amplitude of one captured sample range. */
      rmsRange(start, end) {
        const samples = this.copySamples(start, end)
        if (samples.length === 0) return 0
        let sum = 0
        for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index]
        return Math.sqrt(sum / samples.length)
      }

      /** Encode one requested 16 kHz PCM range as WAV. */
      sliceWave(start, end) {
        const samples = this.copySamples(start, end)
        if (samples.length === 0) return null
        return encodeWave(samples)
      }

      /** Freeze capture but retain captured PCM for final segment extraction. */
      async stopSegments() {
        this.keepPcm = true
        await this.dispose()
      }

      /** Release retained segment PCM after the final transcript is composed. */
      clearPcm() {
        this.pcmChunks = []
        this.pcmStarts = []
        this.pcmSamples = 0
        this.resampler = undefined
      }

      interrupted(onError) {
        if (this.lifetime.signal.aborted) return
        void this.dispose().catch(() => {})
        try { onError?.(new RecordingError('interrupted')) } catch (error) {
          console.error('voice-input: recording error handler failed', error)
        }
      }

      async stop(maxDurationSeconds) {
        const recorder = this.recorder
        const context = this.context
        if (!recorder || !context || recorder.state !== 'recording') {
          await this.dispose()
          throw new RecordingError('empty')
        }
        try {
          await new Promise((resolve, reject) => {
            recorder.onstop = () => { resolve() }
            recorder.onerror = () => { reject(new RecordingError('empty')) }
            recorder.stop()
          })
          this.stream?.getTracks().forEach(track => { track.stop() })
          this.lifetime.signal.throwIfAborted()
          const blob = new Blob(this.chunks, { type: recorder.mimeType })
          if (blob.size === 0) throw new RecordingError('empty')
          const decoded = await context.decodeAudioData(await blob.arrayBuffer())
          this.lifetime.signal.throwIfAborted()
          const samples = Math.max(1, Math.floor(Math.min(decoded.duration, maxDurationSeconds) * 16000))
          const offline = new OfflineAudioContext(1, samples, 16000)
          const source = offline.createBufferSource()
          source.buffer = decoded
          source.connect(offline.destination)
          source.start()
          const resampled = await offline.startRendering()
          this.lifetime.signal.throwIfAborted()
          return encodeWave(resampled.getChannelData(0))
        } finally {
          await this.dispose()
        }
      }

      dispose() {
        if (!this.disposal) {
          const closing = Promise.withResolvers()
          this.disposal = closing.promise
          void this.release().then(closing.resolve, closing.reject)
        }
        return this.disposal
      }

      async release() {
        this.lifetime.abort(new RecordingError('cancelled'))
        if (this.recorder?.state === 'recording') {
          try { this.recorder.stop() } catch { /* recorder already stopped */ }
        }
        this.stream?.getTracks().forEach(track => { track.stop() })
        this.stream = undefined
        const context = this.context
        this.context = undefined
        this.recorder = undefined
        this.chunks = []
        const nodes = this.pcmNodes
        this.pcmNodes = undefined
        if (nodes !== undefined) {
          try {
            nodes.processor.onaudioprocess = null
            nodes.source.disconnect()
            nodes.processor.disconnect()
            nodes.silent.disconnect()
          } catch (error) {
            // Disconnecting an already released node cannot recover the recording.
            void error
          }
        }
        if (!this.keepPcm) this.clearPcm()
        try {
          if (context && context.state !== 'closed') await context.close()
        } catch (error) {
          // Tracks are released before AudioContext.close(); a close failure cannot recover the recording.
          void error
        }
      }
    }

    function normalizeShortcut(value) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_SHORTCUT
      const code = typeof value.code === 'string' && value.code !== '' ? value.code : DEFAULT_SHORTCUT.code
      const modifiers = Array.isArray(value.modifiers)
        ? MODIFIERS.filter(modifier => value.modifiers.includes(modifier))
        : DEFAULT_SHORTCUT.modifiers.slice()
      if (modifiers.length === 0) return DEFAULT_SHORTCUT
      return { code, modifiers }
    }

    function shortcutKeys(shortcut) {
      const labels = { control: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Meta' }
      const key = shortcut.code.startsWith('Key')
        ? shortcut.code.slice(3)
        : shortcut.code.startsWith('Digit') ? shortcut.code.slice(5) : shortcut.code
      return [...shortcut.modifiers.map(modifier => labels[modifier]), key]
    }

    function shortcutLabel(shortcut) {
      return shortcutKeys(shortcut).join('+')
    }

    function gestureMatches(gesture, shortcut) {
      return gesture.code === shortcut.code
        && gesture.control === shortcut.modifiers.includes('control')
        && gesture.alt === shortcut.modifiers.includes('alt')
        && gesture.shift === shortcut.modifiers.includes('shift')
        && gesture.meta === shortcut.modifiers.includes('meta')
    }

    function isAbortError(error) {
      return error !== null && typeof error === 'object' && error.name === 'AbortError'
    }

    function errorText(error) {
      return error instanceof Error ? error.message : String(error)
    }

    function joinText(left, right) {
      const first = left.trim()
      const second = right.trim()
      if (first === '') return second
      if (second === '') return first
      if (/[A-Za-z0-9]$/u.test(first) && /^[A-Za-z0-9]/u.test(second)) return `${first} ${second}`
      return `${first}${second}`
    }

    async function loadConfig() {
      try {
        const response = await fetch('api/voice-input.config', {
          cache: 'no-store',
          headers: { accept: 'application/json' },
        })
        if (!response.ok) return DEFAULT_CONFIG
        const value = await response.json()
        if (value === null || typeof value !== 'object') return DEFAULT_CONFIG
        const maxDurationSeconds = Number.isFinite(value.maxDurationSeconds) && value.maxDurationSeconds > 0
          ? value.maxDurationSeconds : DEFAULT_CONFIG.maxDurationSeconds
        const streamingIntervalMs = Number.isFinite(value.streamingIntervalMs) && value.streamingIntervalMs >= 250
          ? value.streamingIntervalMs : DEFAULT_CONFIG.streamingIntervalMs
        const segmentSilenceMs = Number.isFinite(value.segmentSilenceMs) && value.segmentSilenceMs >= 100
          ? value.segmentSilenceMs : DEFAULT_CONFIG.segmentSilenceMs
        const maxSegmentSeconds = Number.isFinite(value.maxSegmentSeconds) && value.maxSegmentSeconds >= 1
          ? value.maxSegmentSeconds : DEFAULT_CONFIG.maxSegmentSeconds
        const vadThreshold = Number.isFinite(value.vadThreshold) && value.vadThreshold > 0
          ? value.vadThreshold : DEFAULT_CONFIG.vadThreshold
        return {
          shortcut: normalizeShortcut(value.shortcut),
          annotation: typeof value.annotation === 'string' ? value.annotation : '',
          maxDurationSeconds,
          streaming: typeof value.streaming === 'boolean' ? value.streaming : DEFAULT_CONFIG.streaming,
          streamingIntervalMs,
          segmentSilenceMs,
          maxSegmentSeconds,
          vadThreshold,
        }
      } catch {
        return DEFAULT_CONFIG
      }
    }

    async function requestTranscription(audio, signal, partial = false) {
      let response
      try {
        response = await fetch('api/voice-input.transcribe', {
          method: 'POST',
          signal,
          cache: 'no-store',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ audioBase64: audioBase64(audio), ...(partial ? { partial: true } : {}) }),
        })
      } catch (error) {
        if (isAbortError(error)) throw error
        throw new Error(`cannot reach the voice input service: ${errorText(error)}`)
      }
      let payload = null
      try { payload = await response.json() } catch { payload = null }
      if (!response.ok) {
        const message = payload && typeof payload.error === 'string'
          ? payload.error : `HTTP ${response.status}`
        const error = new Error(message)
        if (payload && typeof payload.code === 'string') error.code = payload.code
        throw error
      }
      if (payload === null || typeof payload !== 'object' || typeof payload.text !== 'string') {
        throw new Error('voice input service returned an invalid transcript')
      }
      return payload
    }

    function recordingFailureText(error, t) {
      if (error instanceof RecordingError) {
        switch (error.kind) {
          case 'unavailable': return t('unavailable')
          case 'permission': return t('permission')
          case 'interrupted': return t('interrupted')
          case 'deviceMissing': return t('deviceMissing')
          case 'empty': return t('empty')
          case 'cancelled': return ''
        }
      }
      if (isAbortError(error)) return ''
      return t('failed', { message: errorText(error) })
    }

    function VoiceInputControl({
      sessionId, inputActions, locked, onActiveChange, registerController, transcribe, voiceConfig, shortcut, liveFor, t,
    }) {
      const [phase, setPhase] = useState('idle')
      const [message, setMessage] = useState('')
      const [pending, setPending] = useState('')
      const rootRef = useRef(null)
      const activeRef = useRef(null)
      const generation = useRef(0)
      const busyRef = useRef(false)
      const apiRef = useRef({})
      const label = shortcutLabel(shortcut)
      const liveStore = liveFor(sessionId)

      function removeDraftRegion(active) {
        const region = active.draftRegion
        if (region === null || !region.started) return
        const text = region.text
        region.started = false
        region.text = ''
        if (text !== '') {
          inputActions.insertText('', { start: region.start, end: region.start + text.length, draftRev: region.revision })
        }
      }

      function writeLive(active, text) {
        const region = active.draftRegion
        if (region === null) {
          if (text !== '') active.liveStore?.set(text)
          return
        }
        if (text === region.text) {
          active.liveStore?.set('')
          return
        }
        const current = inputActions.captureInsertion()
        if (current.draftRev !== region.revision) {
          active.draftRegion = null
          if (text !== '') active.liveStore?.set(text)
          return
        }
        const end = region.started ? region.start + region.text.length : region.start
        if (region.started && (current.start !== end || current.end !== end)) {
          // The user moved the caret; keep the live text visible without taking focus back.
          if (text !== '') active.liveStore?.set(text)
          return
        }
        const applied = inputActions.insertText(text, { start: region.start, end, draftRev: region.revision })
        if (!applied) {
          active.draftRegion = null
          if (text !== '') active.liveStore?.set(text)
          return
        }
        region.started = text !== ''
        region.text = text
        region.revision = inputActions.captureInsertion().draftRev
        active.liveStore?.set('')
      }

      function clearActive() {
        const active = activeRef.current
        activeRef.current = null
        busyRef.current = false
        if (active !== null) {
          if (active.timer !== undefined) clearTimeout(active.timer)
          if (active.partialTimer !== undefined) clearInterval(active.partialTimer)
          removeDraftRegion(active)
          active.liveStore?.set('')
          active.abort.abort()
          void active.recording.dispose().catch(() => {})
        }
        return active
      }

      function cancel() {
        generation.current += 1
        clearActive()
        setPending('')
        setMessage('')
        setPhase('idle')
      }

      async function start() {
        if (locked || busyRef.current || activeRef.current !== null) return
        const run = generation.current + 1
        generation.current = run
        const recording = new Recording()
        const insertion = inputActions.captureInsertion()
        const active = {
          recording,
          abort: new AbortController(),
          span: insertion,
          draftRegion: insertion.start === insertion.end
            ? { start: insertion.start, revision: insertion.draftRev, text: '', started: false }
            : null,
          phase: 'requesting',
          timer: undefined,
          partialTimer: undefined,
          liveBusy: false,
          liveTask: undefined,
          committedText: '',
          segmentStart: 0,
          lastPreviewSample: 0,
          lastPreviewAt: 0,
          vad: { analyzed: 0, hasSpeech: false, silence: 0, lastSpeechEnd: 0 },
          liveStore,
        }
        activeRef.current = active
        busyRef.current = true
        liveStore.set('')
        setPending('')
        setMessage('')
        setPhase('requesting')
        const onError = (failure) => {
          if (run !== generation.current || activeRef.current !== active) return
          if (active.timer !== undefined) clearTimeout(active.timer)
          if (active.partialTimer !== undefined) clearInterval(active.partialTimer)
          activeRef.current = null
          busyRef.current = false
          removeDraftRegion(active)
          active.liveStore?.set('')
          active.abort.abort()
          void recording.dispose().catch(() => {})
          setMessage(recordingFailureText(failure, t))
          setPhase('feedback')
        }
        try {
          await recording.start(onError)
          if (run !== generation.current || activeRef.current !== active) return
          active.phase = 'recording'
          setPhase('recording')
          active.timer = setTimeout(() => { void finish() },
            Math.max(1, voiceConfig.maxDurationSeconds) * 1000)
          if (voiceConfig.streaming) {
            const frame = 320
            const silenceLimit = Math.max(1, Math.round(voiceConfig.segmentSilenceMs * 16))
            const maxSegment = Math.max(1, Math.round(voiceConfig.maxSegmentSeconds * 16000))
            const tick = () => {
              if (activeRef.current !== active || active.phase !== 'recording') return
              if (active.liveBusy) return
              const total = recording.capturedSamples
              const vad = active.vad
              while (vad.analyzed + frame <= total) {
                const rms = recording.rmsRange(vad.analyzed, vad.analyzed + frame)
                if (rms >= voiceConfig.vadThreshold) {
                  vad.hasSpeech = true
                  vad.silence = 0
                  vad.lastSpeechEnd = vad.analyzed + frame
                } else if (vad.hasSpeech) {
                  vad.silence += frame
                }
                vad.analyzed += frame
              }
              const uncommitted = total - active.segmentStart
              const silenceCommit = vad.hasSpeech && vad.silence >= silenceLimit
              const sizeCommit = uncommitted >= maxSegment
              const shouldCommit = uncommitted > 0 && (silenceCommit || sizeCommit)
              const shouldPreview = !shouldCommit && uncommitted >= 1600 && total > active.lastPreviewSample
                && Date.now() - active.lastPreviewAt >= voiceConfig.streamingIntervalMs
              if (!shouldCommit && !shouldPreview) return
              const cut = silenceCommit
                ? Math.max(active.segmentStart + 1, Math.min(total, vad.lastSpeechEnd))
                : total
              const wave = recording.sliceWave(active.segmentStart, cut)
              if (wave === null) return
              if (shouldCommit) {
                active.liveBusy = true
                const task = (async () => {
                  try {
                    const result = await transcribe(wave, new AbortController().signal, true)
                    if (activeRef.current !== active) return
                    const text = typeof result.text === 'string' ? result.text.trim() : ''
                    active.committedText = joinText(active.committedText, text)
                    active.segmentStart = cut
                    active.vad = { analyzed: cut, hasSpeech: false, silence: 0, lastSpeechEnd: cut }
                    active.lastPreviewSample = cut
                    active.lastPreviewAt = Date.now()
                    writeLive(active, active.committedText)
                  } catch (failure) {
                    // Keep this range pending; the next tick retries or the stop tail includes it.
                    void failure
                  } finally {
                    active.liveBusy = false
                    if (active.liveTask === task) active.liveTask = undefined
                  }
                })()
                active.liveTask = task
              } else {
                active.liveBusy = true
                active.lastPreviewSample = total
                active.lastPreviewAt = Date.now()
                const task = (async () => {
                  try {
                    const result = await transcribe(wave, new AbortController().signal, true)
                    if (activeRef.current !== active || active.phase !== 'recording') return
                    const text = typeof result.text === 'string' ? result.text.trim() : ''
                    const preview = joinText(active.committedText, text)
                    if (preview !== '') writeLive(active, preview)
                  } catch (failure) {
                    // Partial previews are best-effort; the final request reports failures.
                    void failure
                  } finally {
                    active.liveBusy = false
                    if (active.liveTask === task) active.liveTask = undefined
                  }
                })()
                active.liveTask = task
              }
            }
            active.partialTimer = setInterval(tick, 250)
          }
        } catch (failure) {
          if (run !== generation.current) return
          await recording.dispose().catch(() => {})
          if (activeRef.current !== active) return
          activeRef.current = null
          busyRef.current = false
          removeDraftRegion(active)
          active.liveStore?.set('')
          setMessage(recordingFailureText(failure, t))
          setPhase('feedback')
        }
      }

      async function finish() {
        const active = activeRef.current
        if (active === null || active.phase !== 'recording') return
        active.phase = 'transcribing'
        const run = generation.current
        if (active.timer !== undefined) clearTimeout(active.timer)
        if (active.partialTimer !== undefined) {
          clearInterval(active.partialTimer)
          active.partialTimer = undefined
        }
        setPhase('transcribing')
        try {
          if (active.liveTask !== undefined) await active.liveTask.catch(() => {})
          if (run !== generation.current || activeRef.current !== active) return
          if (voiceConfig.streaming) {
            await active.recording.stopSegments()
            if (run !== generation.current || activeRef.current !== active) return
            const total = active.recording.capturedSamples
            if (total > active.segmentStart) {
              const wave = active.recording.sliceWave(active.segmentStart, total)
              if (wave !== null) {
                const result = await transcribe(wave, active.abort.signal)
                if (run !== generation.current || activeRef.current !== active) return
                const tail = typeof result.text === 'string' ? result.text.trim() : ''
                active.committedText = joinText(active.committedText, tail)
              }
            }
            active.recording.clearPcm()
          } else {
            const audio = await active.recording.stop(Math.max(1, voiceConfig.maxDurationSeconds))
            if (run !== generation.current || activeRef.current !== active) return
            const result = await transcribe(audio, active.abort.signal)
            if (run !== generation.current || activeRef.current !== active) return
            active.committedText = typeof result.text === 'string' ? result.text.trim() : ''
          }
          const text = active.committedText.trim()
          if (text === '') {
            removeDraftRegion(active)
            activeRef.current = null
            busyRef.current = false
            active.liveStore?.set('')
            setMessage(t('empty'))
            setPhase('feedback')
            return
          }
          const annotation = voiceConfig.annotation.trim()
          const content = annotation === '' ? text : `${annotation}\n${text}`
          const region = active.draftRegion
          const inserted = region !== null && region.started
            ? inputActions.insertText(content, {
              start: region.start,
              end: region.start + region.text.length,
              draftRev: region.revision,
            })
            : inputActions.insertText(content, active.span)
          if (inserted) {
            if (region !== null) {
              region.started = false
              region.text = ''
            }
            activeRef.current = null
            busyRef.current = false
            active.liveStore?.set('')
            setPending('')
            setMessage('')
            setPhase('idle')
            return
          }
          activeRef.current = null
          busyRef.current = false
          active.liveStore?.set('')
          setPending(content)
          setMessage(t('conflict'))
          setPhase('feedback')
        } catch (failure) {
          await active.recording.dispose().catch(() => {})
          active.recording.clearPcm()
          if (run !== generation.current || activeRef.current !== active) return
          activeRef.current = null
          busyRef.current = false
          removeDraftRegion(active)
          active.liveStore?.set('')
          if (isAbortError(failure)) {
            setMessage('')
            setPhase('idle')
            return
          }
          setMessage(t('failed', { message: errorText(failure) }))
          setPhase('feedback')
        }
      }

      function toggle() {
        const active = activeRef.current
        if (active === null) {
          void start()
          return
        }
        if (active.phase === 'requesting') cancel()
        else if (active.phase === 'recording') void finish()
        else if (active.phase === 'transcribing') cancel()
      }

      function insertPending() {
        if (pending === '') return
        if (inputActions.insertText(pending, inputActions.captureInsertion())) {
          setPending('')
          setMessage('')
          setPhase('idle')
        }
      }

      apiRef.current = {
        toggle,
        finish,
        cancel,
        canToggle: () => activeRef.current !== null || !locked,
        card: () => rootRef.current?.closest(CARD_SELECTOR) ?? null,
        isVisible: () => rootRef.current !== null && rootRef.current.getClientRects().length > 0,
      }

      useEffect(() => {
        const controller = {
          canToggle: () => apiRef.current.canToggle(),
          card: () => apiRef.current.card(),
          isVisible: () => apiRef.current.isVisible(),
          toggle: () => { apiRef.current.toggle() },
        }
        return registerController(controller)
      }, [registerController])

      useEffect(() => {
        setPhase('idle')
        setMessage('')
        setPending('')
        return () => { apiRef.current.cancel() }
      }, [sessionId])

      useEffect(() => {
        if (locked && activeRef.current !== null) apiRef.current.cancel()
      }, [locked])

      useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape' || activeRef.current === null) return
          event.preventDefault()
          event.stopPropagation()
          apiRef.current.cancel()
        }
        const onVisibility = () => {
          if (document.hidden && activeRef.current !== null && activeRef.current.phase !== 'transcribing') {
            apiRef.current.cancel()
          }
        }
        const onBlur = () => {
          if (activeRef.current !== null && activeRef.current.phase === 'recording') apiRef.current.cancel()
        }
        document.addEventListener('keydown', onKey, true)
        document.addEventListener('visibilitychange', onVisibility)
        window.addEventListener('blur', onBlur)
        return () => {
          document.removeEventListener('keydown', onKey, true)
          document.removeEventListener('visibilitychange', onVisibility)
          window.removeEventListener('blur', onBlur)
        }
      }, [])

      const expanded = phase !== 'idle'
      useLayoutEffect(() => {
        onActiveChange(expanded)
        return () => { onActiveChange(false) }
      }, [expanded, onActiveChange])

      if (!expanded) {
        return h('span', { ref: rootRef, style: STYLES.triggerAnchor },
          h('button', {
            type: 'button',
            style: STYLES.trigger,
            disabled: locked,
            'aria-label': t('start'),
            title: `${t('shortcut')} (${label})`,
            onMouseDown: event => { event.preventDefault() },
            onClick: () => { if (!locked) apiRef.current.toggle() },
          }, icon('mic')))
      }

      const status = phase === 'feedback'
        ? message
        : phase === 'recording' ? t('recording', { shortcut: label }) : t(phase)
      return h('div', { ref: rootRef, style: STYLES.captureRow, 'data-voice-input-phase': phase },
        h('button', {
          type: 'button',
          style: STYLES.roundButton,
          'aria-label': pending === '' ? t('cancel') : t('discard'),
          title: pending === '' ? t('cancel') : t('discard'),
          onClick: () => { apiRef.current.cancel() },
        }, icon('close')),
        h('span', {
          style: phase === 'feedback' ? STYLES.error : STYLES.message,
          role: 'status',
          title: pending === '' ? status : `${message}\n${pending}`,
        }, status),
        phase === 'recording' && h('button', {
          type: 'button',
          style: STYLES.roundButton,
          'aria-label': t('stop'),
          title: t('stop'),
          onMouseDown: event => { event.preventDefault() },
          onClick: () => { void apiRef.current.finish() },
        }, icon('stop')),
        phase === 'feedback' && pending !== '' && h('button', {
          type: 'button',
          style: STYLES.inlineAction,
          onClick: () => { insertPending() },
        }, t('insert')),
        phase === 'feedback' && pending === '' && h('button', {
          type: 'button',
          style: STYLES.roundButton,
          'aria-label': t('start'),
          title: t('start'),
          disabled: locked,
          onMouseDown: event => { event.preventDefault() },
          onClick: () => { if (!locked) apiRef.current.toggle() },
        }, icon('mic')))
    }

    function LiveCaption({ sessionId, liveFor, t }) {
      const store = liveFor(sessionId)
      const text = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
      if (text === '') return null
      return h('div', {
        style: STYLES.livePanel,
        role: 'status',
        'aria-live': 'polite',
        'aria-label': t('liveLabel'),
        'data-voice-input-live': '',
      },
      h('div', { style: STYLES.liveLabel }, t('liveLabel')),
      h('div', { style: STYLES.liveText }, text))
    }

    return {
      inject: ['slots', 'locale'],
      async apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'voice-input: English dictionary')
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'voice-input: Chinese dictionary')
        const config = await loadConfig()
        const shortcut = normalizeShortcut(config.shortcut)
        const controllers = new Set()
        const liveStates = new Map()
        const liveFor = (sessionId) => {
          let entry = liveStates.get(sessionId)
          if (entry === undefined) {
            const listeners = new Set()
            entry = {
              value: '',
              getSnapshot: () => entry.value,
              subscribe: (listener) => {
                listeners.add(listener)
                return () => { listeners.delete(listener) }
              },
              set: (next) => {
                if (entry.value === next) return
                entry.value = next
                for (const listener of [...listeners]) listener()
              },
            }
            liveStates.set(sessionId, entry)
          }
          return entry
        }
        const registerController = (controller) => {
          controllers.add(controller)
          return () => { controllers.delete(controller) }
        }
        const selectController = (target) => {
          const targetCard = target?.closest?.(CARD_SELECTOR) ?? null
          if (targetCard !== null) {
            for (const controller of controllers) {
              if (controller.card() === targetCard) return controller
            }
          }
          const activeCard = document.activeElement?.closest?.(CARD_SELECTOR) ?? null
          if (activeCard !== null) {
            for (const controller of controllers) {
              if (controller.card() === activeCard) return controller
            }
          }
          const visible = [...controllers].filter(controller => controller.isVisible())
          return visible.at(-1) ?? [...controllers].at(-1)
        }
        ctx.inject(['shortcuts'], (scope) => {
          scope.effect(() => scope.shortcuts.registerFixed({
            id: 'voice-input.dictate',
            label: () => t('shortcut'),
            keys: shortcutKeys(shortcut),
            bindings: [{ code: shortcut.code, modifiers: shortcut.modifiers }],
            group: 'input',
          }), 'voice-input: keyboard shortcut row')
          scope.effect(() => scope.shortcuts.observeFixedInput((input) => {
            if (input.type !== 'keydown') return
            const { gesture, context } = input
            if (context.modal !== null || gesture.repeat || gesture.composing || gesture.defaultPrevented) return
            if (!gestureMatches(gesture, shortcut)) return
            const controller = selectController(context.target)
            if (controller === undefined || !controller.canToggle()) return
            input.consume()
            controller.toggle()
          }), 'voice-input: keyboard shortcut handler')
        })
        const voiceConfig = {
          maxDurationSeconds: config.maxDurationSeconds,
          streaming: config.streaming,
          streamingIntervalMs: config.streamingIntervalMs,
          segmentSilenceMs: config.segmentSilenceMs,
          maxSegmentSeconds: config.maxSegmentSeconds,
          vadThreshold: config.vadThreshold,
          annotation: config.annotation,
        }
        ctx.slots.inject('conversation.input.activity', () => ctx.slots.register({
          name: 'conversation.input.activity',
          locale: NS,
          inject: () => ({
            registerController,
            transcribe: requestTranscription,
            voiceConfig,
            shortcut,
            liveFor,
          }),
        }, VoiceInputControl))
        ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
          name: 'conversation.input.overlay',
          id: 'voice-input.live',
          order: 10,
          locale: NS,
          inject: () => ({ liveFor }),
        }, LiveCaption))
      },
    }
  },
})
