/** Managed Qwen3-ASR Python worker: lazy loading, serialized requests, timeouts, and teardown. */
import { spawn } from 'node:child_process'

const MAX_STDERR = 16 * 1024

/** Failure raised by the transcription worker with a stable classification. */
export class VoiceWorkerError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'VoiceWorkerError'
    this.code = code
  }
}

function abortError() {
  const error = new Error('transcription cancelled')
  error.name = 'AbortError'
  return error
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * One Host-owned Python worker shared by every browser connection.
 */
export class VoiceWorker {
  constructor(config, workerModule, logger) {
    this.config = config
    this.workerModule = workerModule
    this.logger = logger
    this.disposed = false
    this.nextId = 1
    this.queue = []
    this.active = null
    this.process = null
    this.idleTimer = null
  }

  /**
   * Queue one recording and resolve when the worker returns its transcript.
   * @param audio - complete WAV bytes.
   * @param signal - caller cancellation; an active cancellation terminates the worker.
   * @returns worker result with text and timing facts.
   */
  transcribe(audio, signal) {
    if (this.disposed) return Promise.reject(new VoiceWorkerError('voice input plugin is disposed', 'worker-unavailable'))
    if (signal.aborted) return Promise.reject(abortError())
    return new Promise((resolve, reject) => {
      const job = { audio, signal, resolve, reject, cleanup: () => {} }
      const onAbort = () => {
        if (this.active?.job === job) {
          this.#cancelActive(abortError())
          return
        }
        const index = this.queue.indexOf(job)
        if (index >= 0) this.queue.splice(index, 1)
        if (index >= 0) {
          job.cleanup()
          reject(abortError())
        }
      }
      signal.addEventListener('abort', onAbort, { once: true })
      job.cleanup = () => { signal.removeEventListener('abort', onAbort) }
      this.queue.push(job)
      this.#drain()
    })
  }

  /** Stop the worker process and reject all outstanding work. */
  async dispose() {
    if (this.disposed) return
    this.disposed = true
    this.#clearIdle()
    const error = new VoiceWorkerError('voice input plugin is unloading', 'worker-unavailable')
    const queued = this.queue.splice(0)
    for (const job of queued) {
      job.cleanup()
      job.reject(error)
    }
    if (this.active !== null) {
      const active = this.active
      this.active = null
      if (active.timer !== undefined) clearTimeout(active.timer)
      active.job.cleanup()
      active.job.reject(error)
      const proc = active.proc ?? this.process
      if (proc !== null) await this.#stopProcess(proc, 'plugin disposal')
    } else if (this.process !== null) {
      await this.#stopProcess(this.process, 'plugin disposal')
    }
  }

  /** Return the loaded worker's device and dtype facts, or null while no worker is ready. */
  info() {
    return this.process?.info ?? null
  }

  #drain() {
    if (this.disposed || this.active !== null) return
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    while (this.queue.length > 0) {
      const job = this.queue.shift()
      if (job.signal.aborted) {
        job.cleanup()
        job.reject(abortError())
        continue
      }
      void this.#run(job)
      return
    }
    this.#armIdle()
  }

  async #run(job) {
    const active = { job, proc: null, id: null, timer: undefined }
    this.active = active
    let proc
    try {
      await this.#ensureWorker()
      proc = this.process
    } catch (error) {
      if (this.active !== active) return
      if (this.active === active) this.active = null
      job.cleanup()
      job.reject(error)
      this.#drain()
      return
    }
    if (this.active !== active) return
    if (proc === null) {
      this.active = null
      job.cleanup()
      job.reject(new VoiceWorkerError('voice worker is unavailable', 'worker-unavailable'))
      this.#drain()
      return
    }
    if (proc.exiting || proc.intentional) {
      this.active = null
      job.cleanup()
      job.reject(new VoiceWorkerError('voice worker stopped before accepting the recording', 'worker-unavailable'))
      this.#drain()
      return
    }
    if (job.signal.aborted) {
      this.#cancelActive(abortError())
      return
    }
    active.proc = proc
    const id = this.nextId++
    active.id = id
    active.timer = setTimeout(() => {
      if (this.active === active) this.#cancelActive(new VoiceWorkerError(
        `transcription timed out after ${this.config.requestTimeoutMs} ms`, 'timeout'))
    }, this.config.requestTimeoutMs)
    try {
      proc.child.stdin.write(`${JSON.stringify({ id, audioBase64: job.audio.toString('base64') })}\n`)
    } catch (error) {
      this.#cancelActive(new VoiceWorkerError(`failed to send audio to the worker: ${errorMessage(error)}`, 'worker-unavailable'))
    }
  }

  #ensureWorker() {
    if (this.process !== null) return this.process.ready
    const args = [
      '-m', this.workerModule,
      '--model', this.config.model,
      '--device', this.config.device,
      '--dtype', this.config.dtype,
      '--language', this.config.language,
      '--threads', String(this.config.threads),
      '--max-new-tokens', String(this.config.maxNewTokens),
    ]
    const env = { ...process.env, PYTHONUNBUFFERED: '1' }
    if (this.config.hfEndpoint !== '') env.HF_ENDPOINT = this.config.hfEndpoint
    let child
    try {
      child = spawn(this.config.python, args, { stdio: ['pipe', 'pipe', 'pipe'], env })
    } catch (error) {
      return Promise.reject(new VoiceWorkerError(
        `cannot start Python interpreter "${this.config.python}": ${errorMessage(error)}. Run the plugin setup script first.`,
        'worker-unavailable'))
    }
    let resolveReady
    let rejectReady
    const ready = new Promise((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    const proc = {
      child,
      ready,
      resolveReady,
      rejectReady,
      readySettled: false,
      info: null,
      stderr: '',
      stdout: '',
      exiting: false,
      intentional: false,
      stopPromise: null,
      startupTimer: undefined,
    }
    this.process = proc
    proc.startupTimer = setTimeout(() => {
      const error = new VoiceWorkerError(
        `voice worker did not become ready within ${this.config.startupTimeoutMs} ms`, 'worker-unavailable')
      this.#failReady(proc, error)
      void this.#stopProcess(proc, 'startup timeout')
    }, this.config.startupTimeoutMs)
    child.stdout.on('data', (chunk) => { this.#readStdout(proc, chunk) })
    child.stderr.on('data', (chunk) => {
      if (typeof chunk !== 'string') proc.stderr = `${proc.stderr}${chunk.toString('utf8')}`.slice(-MAX_STDERR)
    })
    child.stdin.on('error', () => {
      // The exit handler reports the worker failure; a closed pipe here is only a symptom.
    })
    child.on('error', (error) => {
      this.#failReady(proc, new VoiceWorkerError(
        `cannot start Python interpreter "${this.config.python}": ${errorMessage(error)}. Run the plugin setup script first.`,
        'worker-unavailable'))
      this.#onProcessExit(proc, null, null, error)
    })
    child.on('exit', (code, signal) => { this.#onProcessExit(proc, code, signal) })
    return ready
  }

  #failReady(proc, error) {
    if (proc.readySettled) return
    proc.readySettled = true
    if (proc.startupTimer !== undefined) clearTimeout(proc.startupTimer)
    proc.rejectReady(error)
    if (this.process === proc) this.process = null
  }

  #readStdout(proc, chunk) {
    proc.stdout += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    let newline = proc.stdout.indexOf('\n')
    while (newline >= 0) {
      const line = proc.stdout.slice(0, newline).trim()
      proc.stdout = proc.stdout.slice(newline + 1)
      if (line !== '') this.#handleLine(proc, line)
      newline = proc.stdout.indexOf('\n')
    }
  }

  #handleLine(proc, line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      this.logger?.warn?.('voice-input: worker emitted an unparsable line: %s', line)
      return
    }
    if (message?.type === 'ready') {
      if (proc.readySettled) return
      proc.readySettled = true
      proc.info = message
      if (proc.startupTimer !== undefined) clearTimeout(proc.startupTimer)
      this.logger?.info?.('voice-input: worker ready on %s with %s',
        message.device ?? 'unknown', message.dtype ?? 'unknown')
      proc.resolveReady(message)
      return
    }
    const active = this.active
    if (active === null || active.proc !== proc || active.id !== message?.id) return
    if (active.timer !== undefined) clearTimeout(active.timer)
    this.active = null
    const job = active.job
    job.cleanup()
    if (message.ok === true) {
      job.resolve({
        text: typeof message.text === 'string' ? message.text : '',
        language: typeof message.language === 'string' ? message.language : '',
        audioSeconds: Number.isFinite(message.audioSeconds) ? message.audioSeconds : 0,
        inferenceSeconds: Number.isFinite(message.inferenceSeconds) ? message.inferenceSeconds : 0,
      })
    } else {
      job.reject(new VoiceWorkerError(
        typeof message.error === 'string' ? message.error : 'voice worker failed without a diagnostic',
        'transcription-failed'))
    }
    this.#drain()
  }

  #cancelActive(error) {
    const active = this.active
    if (active === null) return
    this.active = null
    if (active.timer !== undefined) clearTimeout(active.timer)
    active.job.cleanup()
    active.job.reject(error)
    const proc = active.proc ?? this.process
    if (proc !== null) void this.#stopProcess(proc, errorMessage(error))
    this.#armIdle()
    this.#drain()
  }

  #onProcessExit(proc, code, signal, error) {
    if (proc.exiting) return
    proc.exiting = true
    if (proc.startupTimer !== undefined) clearTimeout(proc.startupTimer)
    if (this.process === proc) this.process = null
    const detail = proc.stderr.trim()
    const exitText = error !== undefined
      ? errorMessage(error)
      : `worker exited with ${code === null ? `signal ${String(signal)}` : `code ${String(code)}`}`
    if (!proc.readySettled) {
      this.#failReady(proc, new VoiceWorkerError(
        `${exitText}${detail === '' ? '' : `: ${detail}`}`, 'worker-unavailable'))
    }
    const active = this.active
    if (!proc.intentional && active !== null && active.proc === proc) {
      if (active.timer !== undefined) clearTimeout(active.timer)
      this.active = null
      active.job.cleanup()
      active.job.reject(new VoiceWorkerError(
        `${exitText}${detail === '' ? '' : `: ${detail}`}`, 'worker-unavailable'))
      this.#drain()
    } else if (!proc.intentional && this.process === null) {
      this.#drain()
    }
  }

  #stopProcess(proc, reason) {
    if (proc.stopPromise !== null) return proc.stopPromise
    proc.intentional = true
    if (proc.startupTimer !== undefined) clearTimeout(proc.startupTimer)
    if (this.process === proc) this.process = null
    if (!proc.readySettled) {
      this.#failReady(proc, new VoiceWorkerError(`voice worker stopped (${reason})`, 'worker-unavailable'))
    }
    const child = proc.child
    if (child.exitCode !== null || child.signalCode !== null) {
      proc.stopPromise = Promise.resolve()
      return proc.stopPromise
    }
    proc.stopPromise = new Promise((resolve) => {
      const finish = () => { resolve() }
      child.once('exit', finish)
      child.once('error', finish)
      try {
        child.kill('SIGTERM')
      } catch {
        finish()
        return
      }
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already gone */ }
      }, 2000)
      timer.unref?.()
      void new Promise((done) => {
        child.once('exit', done)
        child.once('error', done)
      }).then(() => { clearTimeout(timer) })
    })
    return proc.stopPromise
  }

  #armIdle() {
    if (this.disposed || this.config.idleTimeoutMs === 0 || this.process === null) return
    if (this.idleTimer !== null) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.active !== null || this.queue.length > 0 || this.process === null) return
      void this.#stopProcess(this.process, 'idle timeout')
    }, this.config.idleTimeoutMs)
    this.idleTimer.unref?.()
  }

  #clearIdle() {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }
}
