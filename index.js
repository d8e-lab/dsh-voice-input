/** Host half of the local voice input bundle: config route, audio validation, and the Qwen worker. */
import { resolveConfig } from './src/config.js'
import { registerRoutes } from './src/routes.js'
import { VoiceWorker } from './src/worker.js'

export const name = 'voice-input'

/**
 * Mount the local voice input Host service.
 * @param ctx - the plugin context.
 * @param rawConfig - Loader row configuration validated by resolveConfig.
 */
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig ?? {})
  const worker = new VoiceWorker(config, 'dsh_voice_input_worker', ctx.logger)
  ctx.effect(() => () => worker.dispose(), 'voice-input: Python worker')
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => registerRoutes(webCtx.webServer, config, worker, ctx.logger),
      'voice-input: authenticated routes')
  })
  ctx.logger?.info?.('voice-input: model %s (python %s, device %s, dtype %s)',
    config.model, config.python, config.device, config.dtype)
}
