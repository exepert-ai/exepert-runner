import { canonicalJson } from './digest'
import { RUNNER_MANIFEST } from './manifest'
import { RunnerEnvironmentKernel } from './runner-kernel'
import type { EnvironmentManifest, ResetInput, ResetResult, RunnerAction, StepResult } from './types'

export interface TrajectoryHeader {
  kind: 'trajectory-header'
  manifest: EnvironmentManifest
  reset: ResetInput
  resetDigest: string
  schemaVersion: 1
}

export interface TrajectoryStep {
  action: RunnerAction
  kind: 'trajectory-step'
  result: StepResult
  schemaVersion: 1
}

export interface TrajectoryEnd {
  aborted?: boolean
  finalDigest: string
  kind: 'trajectory-end'
  schemaVersion: 1
  steps: number
  terminated: boolean
  truncated: boolean
}

export type TrajectoryRecord = TrajectoryHeader | TrajectoryStep | TrajectoryEnd

export class TrajectoryRecorder {
  private readonly records: TrajectoryRecord[]

  constructor(manifest: EnvironmentManifest, reset: ResetInput, result: ResetResult) {
    this.records = [{
      kind: 'trajectory-header',
      manifest,
      reset,
      resetDigest: result.stateDigest,
      schemaVersion: 1,
    }]
  }

  record(action: RunnerAction, result: StepResult): void {
    this.records.push({ action, kind: 'trajectory-step', result, schemaVersion: 1 })
  }

  finish(result: StepResult): void {
    this.records.push({
      finalDigest: result.stateDigest,
      kind: 'trajectory-end',
      schemaVersion: 1,
      steps: result.snapshot.tick,
      terminated: result.terminated,
      truncated: result.truncated,
    })
  }

  toArray(): readonly TrajectoryRecord[] {
    return this.records.map((record) => structuredClone(record))
  }

  toJsonLines(): string {
    return this.records.map(canonicalJson).join('\n') + '\n'
  }
}

export function parseTrajectoryJsonLines(input: string): TrajectoryRecord[] {
  const values = input.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as unknown)
  if (values.length < 2) throw new TypeError('Trajectory is incomplete.')
  const records = values.map((value, index): TrajectoryRecord => {
    if (!value || typeof value !== 'object') throw new TypeError(`Trajectory record ${index + 1} must be an object.`)
    const record = value as Partial<TrajectoryRecord>
    if (record.schemaVersion !== 1) throw new TypeError(`Trajectory record ${index + 1} uses an unsupported schema.`)
    if (record.kind === 'trajectory-header') {
      if (index !== 0 || !record.manifest || !record.reset || typeof record.resetDigest !== 'string') {
        throw new TypeError('Trajectory header is malformed.')
      }
      if (
        record.manifest.environmentId !== RUNNER_MANIFEST.environmentId ||
        record.manifest.environmentVersion !== RUNNER_MANIFEST.environmentVersion ||
        record.manifest.protocolVersion !== RUNNER_MANIFEST.protocolVersion ||
        record.manifest.trajectorySchemaVersion !== RUNNER_MANIFEST.trajectorySchemaVersion
      ) {
        throw new TypeError('Trajectory environment contract is incompatible.')
      }
      return record as TrajectoryHeader
    }
    if (record.kind === 'trajectory-step') {
      if ((record.action !== 0 && record.action !== 1) || !record.result || typeof record.result.stateDigest !== 'string') {
        throw new TypeError(`Trajectory step ${index} is malformed.`)
      }
      return record as TrajectoryStep
    }
    if (record.kind === 'trajectory-end') {
      if (index !== values.length - 1 || typeof record.finalDigest !== 'string' || !Number.isInteger(record.steps)) {
        throw new TypeError('Trajectory end record is malformed.')
      }
      return record as TrajectoryEnd
    }
    throw new TypeError(`Trajectory record ${index + 1} has an unknown kind.`)
  })
  if (records[0]?.kind !== 'trajectory-header') throw new TypeError('Trajectory header is missing.')
  if (records.at(-1)?.kind !== 'trajectory-end') throw new TypeError('Trajectory end record is missing.')
  return records
}

export interface VerifiedTrajectory {
  actions: readonly RunnerAction[]
  finalDigest: string
  seed: number
}

export function verifyTrajectory(records: readonly TrajectoryRecord[]): VerifiedTrajectory {
  const header = records[0]
  const end = records.at(-1)
  if (header?.kind !== 'trajectory-header' || end?.kind !== 'trajectory-end') {
    throw new TypeError('Trajectory boundary records are missing.')
  }

  const kernel = new RunnerEnvironmentKernel()
  try {
    const reset = kernel.reset(header.reset)
    if (reset.stateDigest !== header.resetDigest) throw new TypeError('Trajectory reset digest does not match.')

    const actions: RunnerAction[] = []
    let final: StepResult | null = null
    for (const record of records.slice(1, -1)) {
      if (record.kind !== 'trajectory-step') throw new TypeError('Trajectory step sequence is malformed.')
      final = kernel.step(record.action)
      actions.push(record.action)
      if (final.stateDigest !== record.result.stateDigest) {
        throw new TypeError(`Trajectory digest mismatch at step ${actions.length}.`)
      }
    }

    if (!final || final.stateDigest !== end.finalDigest || final.snapshot.tick !== end.steps) {
      throw new TypeError('Trajectory final state does not match its end record.')
    }
    if (!end.aborted && (final.terminated !== end.terminated || final.truncated !== end.truncated)) {
      throw new TypeError('Trajectory outcome does not match its end record.')
    }
    return { actions: Object.freeze(actions), finalDigest: final.stateDigest, seed: header.reset.gameplaySeed }
  } finally {
    kernel.close()
  }
}
