import type { ProviderTelemetryEvent, ProviderUsage, ResearchAnnotation, WorldRecord } from './types'

export const TELEMETRY_LIMIT = 1024 * 1024
const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0
export function validateUsage(value: unknown): ProviderUsage {
  const usage = value as ProviderUsage
  if (!usage || typeof usage !== 'object' || Array.isArray(usage) || !['input', 'output', 'reasoning', 'total'].every(k => k in usage && (usage[k as keyof ProviderUsage] === null || (finite(usage[k as keyof ProviderUsage]) && Number.isSafeInteger(usage[k as keyof ProviderUsage]))))) throw new Error('Invalid provider usage')
  return usage
}
export function validateTelemetry(value: unknown): ProviderTelemetryEvent {
  const e = value as ProviderTelemetryEvent
  if (!e || e.version !== 1 || typeof e.requestId !== 'string' || e.requestId.length > 160 || !Number.isSafeInteger(e.sequence) || e.sequence < 0 || !finite(e.elapsedMs) || !['output', 'summary', 'usage', 'probabilities', 'truncated'].includes(e.kind)) throw new Error('Invalid provider telemetry')
  if (e.text !== undefined && (typeof e.text !== 'string' || e.text.length > 65536)) throw new Error('Invalid telemetry text')
  if (e.usage !== undefined) validateUsage(e.usage)
  if (e.probabilities && (!Array.isArray(e.probabilities) || e.probabilities.length > 1600 || e.probabilities.some(p => typeof p.token !== 'string' || p.token.length > 1000 || !Number.isFinite(p.logprob) || p.logprob > 0 || !Array.isArray(p.alternatives) || p.alternatives.length > 5 || p.alternatives.some(a => typeof a.token !== 'string' || a.token.length > 1000 || !Number.isFinite(a.logprob) || a.logprob > 0)))) throw new Error('Invalid token probabilities')
  if (new TextEncoder().encode(JSON.stringify(e)).length > TELEMETRY_LIMIT) throw new Error('Telemetry event too large')
  return e
}
export function validateAnnotation(value: unknown): ResearchAnnotation {
  const a = value as ResearchAnnotation
  if (!a || typeof a.id !== 'string' || a.id.length > 150 || typeof a.runId !== 'string' || a.runId.length > 100 || typeof a.label !== 'string' || !a.label.trim() || a.label.length > 120 || typeof a.note !== 'string' || a.note.length > 4000 || !finite(a.start) || !finite(a.end) || a.end < a.start || !['elapsed', 'simulation'].includes(a.clock)) throw new Error('Invalid research annotation')
  return a
}
export function validateRecording(records: WorldRecord[]): void {
  let previousSequence = -1, previousTime = 0
  const streamSequence = new Map<string, number>(), sizes = new Map<string, number>()
  for (const r of records) {
    if (r.timing) {
      if (!Number.isSafeInteger(r.timing.sequence) || r.timing.sequence <= previousSequence || !finite(r.timing.elapsedMs) || r.timing.elapsedMs < previousTime || (r.timing.endElapsedMs !== undefined && (!finite(r.timing.endElapsedMs) || r.timing.endElapsedMs < r.timing.elapsedMs))) throw new Error('Invalid recording chronology')
      previousSequence = r.timing.sequence; previousTime = r.timing.elapsedMs
    }
    if (r.kind === 'decision') { if (r.usage !== undefined) validateUsage(r.usage); if (r.firstOutputMs !== undefined && r.firstOutputMs !== null && !finite(r.firstOutputMs)) throw new Error('Invalid first-output timing') }
    if (r.kind === 'inference') {
      if (typeof r.requestId !== 'string' || r.requestId.length > 160 || !['start', 'update', 'end'].includes(r.phase)) throw new Error('Invalid inference record')
      if (r.telemetry) {
        const e = validateTelemetry(r.telemetry), prior = streamSequence.get(e.requestId) ?? -1
        if (e.sequence <= prior) throw new Error('Duplicate telemetry sequence')
        streamSequence.set(e.requestId, e.sequence)
        const size = (sizes.get(r.requestId) ?? 0) + new TextEncoder().encode(JSON.stringify(e)).length
        if (size > TELEMETRY_LIMIT + 65536) throw new Error('Recording telemetry exceeds its limit')
        sizes.set(r.requestId, size)
      }
    }
  }
}
