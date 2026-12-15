export const RUNNER_ENVIRONMENT_ID = 'exepert-runner'
export const RUNNER_ENVIRONMENT_VERSION = 'runner-v1'
export const RESEARCH_PROTOCOL_VERSION = '1.0.0'
export const MANIFEST_SCHEMA_VERSION = 1
export const TRAJECTORY_SCHEMA_VERSION = 1

export type RunnerAction = 0 | 1

export interface EnvironmentManifest {
  access: 'open' | 'entitled'
  actionSpace: {
    labels: readonly ['wait', 'jump']
    size: 2
    type: 'discrete'
  }
  applicationVersion: string
  environmentId: string
  environmentVersion: string
  license: string
  limits: {
    fixedTimestepHz: number
    maxEpisodeSteps: number
  }
  manifestSchemaVersion: number
  observationSpace: {
    dtype: 'float32'
    fields: readonly string[]
    high: number
    low: number
    shape: readonly [12]
    type: 'box'
  }
  protocolVersion: string
  rewardVersion: 'reward-v1'
  trajectorySchemaVersion: number
}

export interface ResetInput {
  cosmeticSeed?: number
  gameplaySeed: number
  maxEpisodeSteps?: number
}

export interface RunnerObjectState {
  height: number
  present: boolean
  width: number
  x: number
  y: number
}

export interface RunnerSnapshot {
  closed: boolean
  cosmeticSeed: number
  distance: number
  gameplaySeed: number
  maxEpisodeSteps: number
  obstacle: RunnerObjectState
  pickup: RunnerObjectState
  pickupsCollected: number
  playerVelocityY: number
  playerY: number
  rngState: number
  score: number
  speedPerTick: number
  terminal: boolean
  tick: number
  version: 1
}

export interface ResetResult {
  manifest: EnvironmentManifest
  observation: readonly number[]
  snapshot: RunnerSnapshot
  stateDigest: string
}

export interface RunnerTransitionMetadata {
  actionApplied: 'jump' | 'wait'
  collision: boolean
  distanceDelta: number
  pickupCollected: boolean
  sequenceNo: number
}

export interface StepResult {
  observation: readonly number[]
  reward: number
  snapshot: RunnerSnapshot
  stateDigest: string
  terminated: boolean
  transition: RunnerTransitionMetadata
  truncated: boolean
}

export interface EnvironmentKernel {
  readonly manifest: EnvironmentManifest
  close(): void
  reset(input: ResetInput): ResetResult
  restore(snapshot: RunnerSnapshot): ResetResult
  snapshot(): RunnerSnapshot
  step(action: RunnerAction): StepResult
}
