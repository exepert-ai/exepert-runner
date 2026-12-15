import type { ProviderTelemetryEvent, ProviderUsage } from './types.ts'
/** UTF-8, CRLF and multi-line SSE parser shared by the gateway and browser. */
export async function* readSSE(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<string> {
  const reader = body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = '', data: string[] = []
  const abort = () => { void reader.cancel(signal?.reason) }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    while (true) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      if (buffer.length > 1_100_000) throw new Error('SSE frame exceeds recording limit')
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, ''); buffer = buffer.slice(newline + 1)
        if (!line) { if (data.length) yield data.join('\n'); data = [] }
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
        if (data.reduce((n, s) => n + s.length, 0) > 1_100_000) throw new Error('SSE event exceeds recording limit')
      }
      if (done) { signal?.throwIfAborted(); if (buffer.trim() || data.length) throw new Error('Incomplete SSE event'); break }
    }
  } finally { signal?.removeEventListener('abort', abort); await reader.cancel().catch(() => {}); reader.releaseLock() }
}
const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null
export function normalizeUsage(raw: any): ProviderUsage { return { input: count(raw?.prompt_tokens), output: count(raw?.completion_tokens), reasoning: count(raw?.completion_tokens_details?.reasoning_tokens), total: count(raw?.total_tokens) } }
export type TelemetryPayload = Omit<ProviderTelemetryEvent, 'version' | 'sequence' | 'requestId' | 'elapsedMs'>
/** Only explicitly supplied summaries are accepted. Private reasoning channels are ignored. */
export function providerTelemetry(raw: any): TelemetryPayload[] {
  const out: TelemetryPayload[] = [], choice = raw?.choices?.[0], delta = choice?.delta ?? choice?.message
  if (typeof delta?.content === 'string' && delta.content) out.push({ kind: 'output', text: delta.content.slice(0, 65536) })
  if (typeof delta?.reasoning_summary === 'string' && delta.reasoning_summary) out.push({ kind: 'summary', text: delta.reasoning_summary.slice(0, 65536) })
  if (raw?.usage && typeof raw.usage === 'object') out.push({ kind: 'usage', usage: normalizeUsage(raw.usage) })
  if (Array.isArray(choice?.logprobs?.content)) {
    const valid = (p: any) => typeof p?.token === 'string' && p.token.length <= 1000 && typeof p.logprob === 'number' && Number.isFinite(p.logprob) && p.logprob <= 0
    const probabilities = choice.logprobs.content.filter(valid).slice(0, 1600).map((p: any) => ({ token: p.token, logprob: p.logprob, alternatives: (Array.isArray(p.top_logprobs) ? p.top_logprobs : []).filter(valid).slice(0, 5).map((a: any) => ({ token: a.token, logprob: a.logprob })) }))
    if (probabilities.length) out.push({ kind: 'probabilities', probabilities })
  }
  return out
}
