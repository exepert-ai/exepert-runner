import * as readline from 'node:readline'
import {
  RESEARCH_PROTOCOL_VERSION,
  RunnerEnvironmentKernel,
  type RunnerAction,
  type RunnerSnapshot,
} from './index'

interface WorkerRequest {
  id: string | number
  method: 'close' | 'hello' | 'ping' | 'reset' | 'restore' | 'snapshot' | 'step'
  params?: Record<string, unknown>
  protocolVersion?: string
}

interface WorkerError {
  code: string
  message: string
}

const kernel = new RunnerEnvironmentKernel()
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

function write(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

function errorCode(error: unknown): WorkerError {
  if (error instanceof RangeError) return { code: 'invalid_range', message: error.message }
  if (error instanceof TypeError) return { code: 'invalid_request', message: error.message }
  return {
    code: 'worker_failure',
    message: error instanceof Error ? error.message : 'Runner worker failed.',
  }
}

function requireRequest(value: unknown): WorkerRequest {
  if (!value || typeof value !== 'object') throw new TypeError('Request must be an object.')
  const request = value as Partial<WorkerRequest>
  if ((typeof request.id !== 'string' && typeof request.id !== 'number') || !request.method) {
    throw new TypeError('Request id and method are required.')
  }
  if (request.protocolVersion && request.protocolVersion !== RESEARCH_PROTOCOL_VERSION) {
    throw new RangeError(`Unsupported protocol version ${request.protocolVersion}.`)
  }
  return request as WorkerRequest
}

function numberParam(params: Record<string, unknown> | undefined, key: string, fallback?: number): number {
  const value = params?.[key] ?? fallback
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${key} must be a finite number.`)
  return value
}

async function dispatch(request: WorkerRequest): Promise<unknown> {
  switch (request.method) {
    case 'hello':
      return {
        manifest: kernel.manifest,
        nodeVersion: process.version,
        protocolVersion: RESEARCH_PROTOCOL_VERSION,
        worker: 'exepert-runner-node',
      }
    case 'ping':
      return { alive: true }
    case 'reset':
      return kernel.reset({
        cosmeticSeed: request.params?.cosmeticSeed === undefined
          ? undefined
          : numberParam(request.params, 'cosmeticSeed'),
        gameplaySeed: numberParam(request.params, 'gameplaySeed'),
        maxEpisodeSteps: request.params?.maxEpisodeSteps === undefined
          ? undefined
          : numberParam(request.params, 'maxEpisodeSteps'),
      })
    case 'step':
      return kernel.step(numberParam(request.params, 'action') as RunnerAction)
    case 'snapshot':
      return kernel.snapshot()
    case 'restore': {
      const snapshot = request.params?.snapshot
      if (!snapshot || typeof snapshot !== 'object') throw new TypeError('snapshot is required.')
      return kernel.restore(snapshot as RunnerSnapshot)
    }
    case 'close':
      kernel.close()
      return { closed: true }
    default:
      throw new TypeError(`Unknown worker method ${(request as { method: string }).method}.`)
  }
}

let chain = Promise.resolve()
input.on('line', (line) => {
  chain = chain.then(async () => {
    let id: string | number | null = null
    try {
      const request = requireRequest(JSON.parse(line) as unknown)
      id = request.id
      const result = await dispatch(request)
      write({ id, ok: true, protocolVersion: RESEARCH_PROTOCOL_VERSION, result })
      if (request.method === 'close') {
        input.close()
        process.exitCode = 0
      }
    } catch (error) {
      write({ id, ok: false, protocolVersion: RESEARCH_PROTOCOL_VERSION, error: errorCode(error) })
    }
  })
})

input.on('close', () => {
  kernel.close()
})
