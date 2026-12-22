/** Host configuration resolution and validation for the local voice input plugin. */
import os from 'node:os'
import path from 'node:path'

const DEFAULT_ANNOTATION = '【语音转文字，可能存在同音字或识别错误，请结合上下文理解用户意图】'
const CODE_PATTERN = /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-9]|2[0-4])|Space|Comma|Period|Slash|Backslash|Backquote|Minus|Equal|BracketLeft|BracketRight|Semicolon|Quote|Enter|Escape|Tab|Backspace|Delete|ArrowUp|ArrowDown|ArrowLeft|ArrowRight)$/u
const MODIFIERS = ['control', 'alt', 'shift', 'meta']
const DEVICE_PATTERN = /^(auto|cpu|cuda(?::[0-9]+)?|mps)$/u
const DTYPES = new Set(['auto', 'bf16', 'fp16', 'fp32'])

function fail(message) {
  throw new Error(`voice-input: ${message}`)
}

function positiveInteger(raw, name, fallback, options = {}) {
  const value = raw[name] ?? fallback
  const min = options.min ?? 1
  if (!Number.isSafeInteger(value) || value < min || (options.max !== undefined && value > options.max)) {
    const range = options.max === undefined ? `an integer >= ${min}` : `an integer from ${min} to ${options.max}`
    fail(`${name} must be ${range}, got ${String(value)}`)
  }
  return value
}

function stringValue(raw, name, fallback) {
  const value = raw[name] ?? fallback
  if (typeof value !== 'string' || value.trim() === '') fail(`${name} must be a non-empty string`)
  return value
}

function positiveNumber(raw, name, fallback, options = {}) {
  const value = raw[name] ?? fallback
  const min = options.min ?? 0
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= min
    || (options.max !== undefined && value > options.max)) {
    const range = options.max === undefined ? `a number greater than ${min}` : `a number greater than ${min} and at most ${options.max}`
    fail(`${name} must be ${range}, got ${String(value)}`)
  }
  return value
}

function resolveShortcut(raw) {
  const value = raw.shortcut ?? { code: 'KeyV', modifiers: ['alt', 'shift'] }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('shortcut must be an object with code and modifiers')
  }
  const code = value.code ?? 'KeyV'
  if (typeof code !== 'string' || !CODE_PATTERN.test(code)) fail(`shortcut.code is not a supported key code: ${String(code)}`)
  const modifiers = value.modifiers ?? ['alt', 'shift']
  if (!Array.isArray(modifiers) || modifiers.length === 0) fail('shortcut.modifiers must list at least one modifier')
  for (const modifier of modifiers) {
    if (!MODIFIERS.includes(modifier)) fail(`shortcut.modifiers contains unsupported modifier: ${String(modifier)}`)
  }
  if (new Set(modifiers).size !== modifiers.length) fail('shortcut.modifiers must not repeat a modifier')
  return { code, modifiers: MODIFIERS.filter(modifier => modifiers.includes(modifier)) }
}

/**
 * Resolve defaults and validate raw Loader configuration.
 * @param raw - the Loader row's config object.
 * @returns complete validated Host configuration.
 */
export function resolveConfig(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('config must be an object')
  const defaultHome = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
  const dataDir = path.resolve(stringValue(raw, 'dataDir', path.join(defaultHome, 'voice-input')))
  const python = path.resolve(stringValue(raw, 'python',
    process.platform === 'win32'
      ? path.join(dataDir, 'venv', 'Scripts', 'python.exe')
      : path.join(dataDir, 'venv', 'bin', 'python')))
  const model = stringValue(raw, 'model', path.join(dataDir, 'model'))
  const device = stringValue(raw, 'device', 'auto')
  if (!DEVICE_PATTERN.test(device)) fail(`device must be auto, cpu, mps, or cuda[:N], got ${device}`)
  const dtype = stringValue(raw, 'dtype', 'auto')
  if (!DTYPES.has(dtype)) fail(`dtype must be auto, bf16, fp16, or fp32, got ${dtype}`)
  const language = stringValue(raw, 'language', 'auto')
  const annotation = raw.annotation ?? DEFAULT_ANNOTATION
  if (typeof annotation !== 'string') fail('annotation must be a string')
  const hfEndpoint = raw.hfEndpoint ?? ''
  if (typeof hfEndpoint !== 'string') fail('hfEndpoint must be a string')
  if (hfEndpoint !== '') {
    try { new URL(hfEndpoint) } catch { fail(`hfEndpoint is not a valid URL: ${hfEndpoint}`) }
  }
  const streaming = raw.streaming ?? true
  if (typeof streaming !== 'boolean') fail(`streaming must be a boolean, got ${String(streaming)}`)
  return {
    dataDir,
    python,
    model,
    device,
    dtype,
    language,
    annotation,
    shortcut: resolveShortcut(raw),
    hfEndpoint,
    streaming,
    threads: positiveInteger(raw, 'threads', 0, { min: 0, max: 256 }),
    maxNewTokens: positiveInteger(raw, 'maxNewTokens', 512, { min: 1, max: 16384 }),
    maxAudioBytes: positiveInteger(raw, 'maxAudioBytes', 4 * 1024 * 1024, { min: 46, max: 64 * 1024 * 1024 }),
    maxDurationSeconds: positiveInteger(raw, 'maxDurationSeconds', 120, { min: 1, max: 1200 }),
    streamingIntervalMs: positiveInteger(raw, 'streamingIntervalMs', 600, { min: 250, max: 5000 }),
    segmentSilenceMs: positiveInteger(raw, 'segmentSilenceMs', 450, { min: 100, max: 5000 }),
    maxSegmentSeconds: positiveInteger(raw, 'maxSegmentSeconds', 8, { min: 1, max: 60 }),
    vadThreshold: positiveNumber(raw, 'vadThreshold', 0.01, { min: 0, max: 1 }),
    idleTimeoutMs: positiveInteger(raw, 'idleTimeoutMs', 30 * 60 * 1000, { min: 0 }),
    startupTimeoutMs: positiveInteger(raw, 'startupTimeoutMs', 5 * 60 * 1000, { min: 1 }),
    requestTimeoutMs: positiveInteger(raw, 'requestTimeoutMs', 5 * 60 * 1000, { min: 1 }),
  }
}
