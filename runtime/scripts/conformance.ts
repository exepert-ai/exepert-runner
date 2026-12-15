// Conformance: the direct kernel, the browser adapter, the stdio worker and
// trajectory replay must agree on every state digest.
//
//   npm run conformance                       check the bundled worker (what the wheel ships)
//   npm run conformance -- --source           check src/worker.ts through tsx instead
//   npm run conformance -- --trajectory a.jsonl [b.jsonl ...]
//                                             also replay trajectories written by the Python package
//
// Prints one JSON line. `digest` covers every case's final state digest, so two
// copies of the runtime agree when they print the same value.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import * as readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  RESEARCH_PROTOCOL_VERSION,
  RunnerBrowserAdapter,
  RunnerEnvironmentKernel,
  TrajectoryRecorder,
  deterministicDigest,
  parseTrajectoryJsonLines,
  verifyTrajectory,
  type RunnerAction,
  type StepResult,
} from '../src/index'

const runtimeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundledWorker = resolve(runtimeRoot, '..', 'python', 'src', 'exepert_runner', '_worker', 'worker.mjs')

interface ProtocolResponse {
  id: number
  ok: boolean
  result?: Record<string, unknown>
  error?: { code?: string; message?: string }
}

function workerCommand(source: boolean): string[] {
  if (source) return [resolve(runtimeRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), resolve(runtimeRoot, 'src', 'worker.ts')]
  if (!existsSync(bundledWorker)) throw new Error('The bundled worker is missing: run `npm run build` first.')
  return [bundledWorker]
}

class WorkerClient {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<number, { reject: (error: Error) => void; resolve: (value: Record<string, unknown>) => void }>()
  private nextId = 0
  private stderr = ''

  constructor(args: string[]) {
    this.child = spawn(process.execPath, args, { cwd: runtimeRoot, stdio: ['pipe', 'pipe', 'pipe'] })
    readline.createInterface({ input: this.child.stdout }).on('line', (line) => this.receive(line))
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = `${this.stderr}${chunk.toString('utf8')}`.slice(-1_000)
    })
    this.child.on('exit', () => {
      for (const waiter of this.pending.values()) waiter.reject(new Error(`Runner worker exited. ${this.stderr}`.trim()))
      this.pending.clear()
    })
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = ++this.nextId
    return new Promise((resolveRequest, reject) => {
      this.pending.set(id, { reject, resolve: resolveRequest })
      this.child.stdin.write(`${JSON.stringify({ id, method, params, protocolVersion: RESEARCH_PROTOCOL_VERSION })}\n`)
    })
  }

  async close(): Promise<void> {
    try {
      await this.request('close')
    } finally {
      if (!this.child.killed) this.child.kill()
    }
  }

  private receive(line: string): void {
    let response: ProtocolResponse
    try {
      response = JSON.parse(line) as ProtocolResponse
    } catch {
      throw new Error(`Worker emitted non-protocol stdout: ${line.slice(0, 200)}`)
    }
    const waiter = this.pending.get(response.id)
    if (!waiter) throw new Error(`Worker returned unknown request id ${response.id}.`)
    this.pending.delete(response.id)
    if (!response.ok || !response.result) {
      waiter.reject(new Error(`${response.error?.code ?? 'worker_failure'}: ${response.error?.message ?? 'Worker request failed.'}`))
      return
    }
    waiter.resolve(response.result)
  }
}

function workloads(): ReadonlyArray<{ actions: RunnerAction[]; name: string }> {
  return [
    { actions: Array.from({ length: 240 }, () => 0 as RunnerAction), name: 'idle' },
    { actions: Array.from({ length: 240 }, (_, index) => index % 45 === 8 ? 1 : 0), name: 'jump' },
    { actions: Array.from({ length: 240 }, (_, index) => index % 37 === 5 || index % 61 === 17 ? 1 : 0), name: 'mixed' },
    { actions: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0].flatMap((value) => Array.from({ length: 20 }, () => value as RunnerAction)), name: 'replay' },
  ]
}

async function verifyCase(worker: WorkerClient, seed: number, workload: { actions: RunnerAction[]; name: string }): Promise<string> {
  const resetInput = { gameplaySeed: seed, maxEpisodeSteps: workload.actions.length }
  const direct = new RunnerEnvironmentKernel()
  const browser = new RunnerBrowserAdapter()
  const directReset = direct.reset(resetInput)
  const browserReset = browser.reset(resetInput)
  const workerReset = await worker.request('reset', resetInput)
  if (directReset.stateDigest !== browserReset.stateDigest || directReset.stateDigest !== workerReset.stateDigest) {
    throw new Error(`${workload.name} seed ${seed}: reset digests differ.`)
  }

  const recorder = new TrajectoryRecorder(direct.manifest, resetInput, directReset)
  let final: StepResult | null = null
  for (const action of workload.actions) {
    const directResult = direct.step(action)
    const browserResult = browser.stepWithAction(action)
    const workerResult = await worker.request('step', { action }) as unknown as StepResult
    if (directResult.stateDigest !== browserResult.stateDigest || directResult.stateDigest !== workerResult.stateDigest) {
      throw new Error(`${workload.name} seed ${seed}: transition ${directResult.snapshot.tick} digests differ.`)
    }
    recorder.record(action, directResult)
    final = directResult
    if (directResult.terminated || directResult.truncated) break
  }
  if (!final) throw new Error(`${workload.name} seed ${seed}: workload produced no transition.`)
  recorder.finish(final)
  const verified = verifyTrajectory(parseTrajectoryJsonLines(recorder.toJsonLines()))
  if (verified.finalDigest !== final.stateDigest) throw new Error(`${workload.name} seed ${seed}: replay digest differs.`)
  direct.close()
  browser.close()
  return final.stateDigest
}

// A trajectory the Python package closed right after a reset has no steps:
// only its reset digest can be checked.
function replayTrajectory(path: string): Record<string, unknown> {
  const records = parseTrajectoryJsonLines(readFileSync(path, 'utf8'))
  const header = records[0]
  const end = records.at(-1)
  if (header?.kind !== 'trajectory-header' || end?.kind !== 'trajectory-end') throw new Error(`${basename(path)}: boundary records are missing.`)
  if (records.length === 2) {
    const kernel = new RunnerEnvironmentKernel()
    const reset = kernel.reset(header.reset)
    if (reset.stateDigest !== header.resetDigest) throw new Error(`${basename(path)}: reset digest does not match.`)
    return { file: basename(path), finalDigest: reset.stateDigest, seed: header.reset.gameplaySeed, steps: 0 }
  }
  const verified = verifyTrajectory(records)
  return { file: basename(path), finalDigest: verified.finalDigest, seed: verified.seed, steps: verified.actions.length }
}

function trajectoryArgs(argv: readonly string[]): string[] {
  const at = argv.indexOf('--trajectory')
  if (at === -1) return []
  return argv.slice(at + 1).filter((value) => !value.startsWith('--'))
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const source = argv.includes('--source')
  const worker = new WorkerClient(workerCommand(source))
  try {
    const hello = await worker.request('hello')
    if (hello.protocolVersion !== RESEARCH_PROTOCOL_VERSION) throw new Error('Worker protocol version mismatch.')
    const finals: Array<{ finalDigest: string; seed: number; workload: string }> = []
    for (let seed = 0; seed < 10; seed += 1) {
      for (const workload of workloads()) {
        finals.push({ finalDigest: await verifyCase(worker, seed, workload), seed, workload: workload.name })
      }
    }
    const trajectories = trajectoryArgs(argv).map((path) => replayTrajectory(resolve(path)))
    const summary: Record<string, unknown> = {
      adapters: ['direct', 'browser', 'worker', 'replay'],
      cases: finals.length,
      digest: deterministicDigest(finals),
      seeds: 10,
      status: 'passed',
      worker: source ? 'source' : 'bundle',
      workerNode: hello.nodeVersion,
    }
    if (trajectories.length > 0) {
      summary.trajectories = trajectories
      summary.trajectoryDigest = deterministicDigest(trajectories.map(({ file: _file, ...rest }) => rest))
    }
    process.stdout.write(`${JSON.stringify(summary)}\n`)
  } finally {
    await worker.close()
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exitCode = 1
})
