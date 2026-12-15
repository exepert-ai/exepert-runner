import { deterministicDigest } from './digest'
import { RUNNER_MANIFEST } from './manifest'
import { deriveCosmeticSeed, DeterministicRandom, normalizeSeed } from './random'
import type {
  EnvironmentKernel,
  ResetInput,
  ResetResult,
  RunnerAction,
  RunnerObjectState,
  RunnerSnapshot,
  StepResult,
} from './types'

const UNITS_PER_PIXEL = 1_000
const WORLD_WIDTH = 320 * UNITS_PER_PIXEL
const WORLD_HEIGHT = 180 * UNITS_PER_PIXEL
const PLAYER_X = 60 * UNITS_PER_PIXEL
const PLAYER_WIDTH = 12 * UNITS_PER_PIXEL
const PLAYER_HEIGHT = 24 * UNITS_PER_PIXEL
const JUMP_VELOCITY = 13_000
const GRAVITY_PER_TICK = 800
const BASE_SPEED_PER_TICK = 3_333
const MAX_SPEED_PER_TICK = 7_500

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function cloneObject(value: RunnerObjectState): RunnerObjectState {
  return { ...value }
}

function finiteInteger(value: unknown, name: string, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
    throw new TypeError(`${name} must be an integer between ${min} and ${max}.`)
  }
  return value as number
}

function validateObject(value: unknown, name: string): RunnerObjectState {
  if (!value || typeof value !== 'object') throw new TypeError(`${name} must be an object.`)
  const object = value as Partial<RunnerObjectState>
  if (typeof object.present !== 'boolean') throw new TypeError(`${name}.present must be boolean.`)
  return {
    height: finiteInteger(object.height, `${name}.height`, 0),
    present: object.present,
    width: finiteInteger(object.width, `${name}.width`, 0),
    x: finiteInteger(object.x, `${name}.x`),
    y: finiteInteger(object.y, `${name}.y`),
  }
}

function overlaps(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  object: RunnerObjectState,
): boolean {
  if (!object.present) return false
  return Math.abs(ax - object.x) * 2 < aw + object.width &&
    ay < object.y + object.height &&
    ay + ah > object.y
}

export class RunnerEnvironmentKernel implements EnvironmentKernel {
  readonly manifest = RUNNER_MANIFEST

  private random = new DeterministicRandom(0)
  private state: RunnerSnapshot = this.initialState(0, deriveCosmeticSeed(0), this.manifest.limits.maxEpisodeSteps)

  reset(input: ResetInput): ResetResult {
    const gameplaySeed = normalizeSeed(input.gameplaySeed)
    const cosmeticSeed = normalizeSeed(input.cosmeticSeed ?? deriveCosmeticSeed(gameplaySeed))
    const maxEpisodeSteps = input.maxEpisodeSteps ?? this.manifest.limits.maxEpisodeSteps
    if (!Number.isInteger(maxEpisodeSteps) || maxEpisodeSteps < 1 || maxEpisodeSteps > this.manifest.limits.maxEpisodeSteps) {
      throw new RangeError(`maxEpisodeSteps must be an integer between 1 and ${this.manifest.limits.maxEpisodeSteps}.`)
    }

    this.random = new DeterministicRandom(gameplaySeed)
    this.state = this.initialState(gameplaySeed, cosmeticSeed, maxEpisodeSteps)
    this.spawnObstacle(true)
    this.spawnPickup(true)
    return this.resetResult()
  }

  step(action: RunnerAction): StepResult {
    this.assertOpen()
    if (action !== 0 && action !== 1) throw new RangeError('Runner action must be 0 (wait) or 1 (jump).')
    if (this.state.terminal) throw new Error('Episode has ended. Reset before stepping again.')

    const previousDistance = this.state.distance
    const jumpApplied = action === 1 && this.state.playerY === 0
    if (jumpApplied) this.state.playerVelocityY = JUMP_VELOCITY

    this.state.tick += 1
    this.state.speedPerTick = Math.min(
      MAX_SPEED_PER_TICK,
      BASE_SPEED_PER_TICK + Math.floor(this.state.tick / 600) * 100,
    )
    this.state.playerY += this.state.playerVelocityY
    this.state.playerVelocityY -= GRAVITY_PER_TICK
    if (this.state.playerY <= 0) {
      this.state.playerY = 0
      this.state.playerVelocityY = 0
    }

    this.state.obstacle.x -= this.state.speedPerTick
    this.state.pickup.x -= this.state.speedPerTick
    this.state.distance += this.state.speedPerTick

    const collision = overlaps(
      PLAYER_X,
      this.state.playerY,
      PLAYER_WIDTH,
      PLAYER_HEIGHT,
      this.state.obstacle,
    )
    const pickupCollected = overlaps(
      PLAYER_X,
      this.state.playerY,
      PLAYER_WIDTH,
      PLAYER_HEIGHT,
      this.state.pickup,
    )

    if (pickupCollected) {
      this.state.pickupsCollected += 1
      this.spawnPickup(false)
    } else if (this.state.pickup.x < -32 * UNITS_PER_PIXEL) {
      this.spawnPickup(false)
    }
    if (!collision && this.state.obstacle.x < -48 * UNITS_PER_PIXEL) this.spawnObstacle(false)

    this.state.score = Math.floor(this.state.distance / (10 * UNITS_PER_PIXEL)) + this.state.pickupsCollected * 25
    const truncated = !collision && this.state.tick >= this.state.maxEpisodeSteps
    this.state.terminal = collision || truncated

    const snapshot = this.snapshot()
    return {
      observation: this.observation(snapshot),
      reward: collision ? -1 : 0.01 + (pickupCollected ? 1 : 0),
      snapshot,
      stateDigest: deterministicDigest(this.digestState(snapshot)),
      terminated: collision,
      transition: {
        actionApplied: jumpApplied ? 'jump' : 'wait',
        collision,
        distanceDelta: snapshot.distance - previousDistance,
        pickupCollected,
        sequenceNo: snapshot.tick,
      },
      truncated,
    }
  }

  snapshot(): RunnerSnapshot {
    return {
      ...this.state,
      obstacle: cloneObject(this.state.obstacle),
      pickup: cloneObject(this.state.pickup),
      rngState: this.random.state,
    }
  }

  restore(snapshot: RunnerSnapshot): ResetResult {
    if (!snapshot || typeof snapshot !== 'object' || snapshot.version !== 1) {
      throw new TypeError('Unsupported or malformed Runner snapshot.')
    }
    if (typeof snapshot.closed !== 'boolean' || typeof snapshot.terminal !== 'boolean') {
      throw new TypeError('Runner snapshot flags must be boolean.')
    }
    const validated: RunnerSnapshot = {
      closed: snapshot.closed,
      cosmeticSeed: finiteInteger(snapshot.cosmeticSeed, 'cosmeticSeed', 0, 0xffff_ffff),
      distance: finiteInteger(snapshot.distance, 'distance', 0),
      gameplaySeed: finiteInteger(snapshot.gameplaySeed, 'gameplaySeed', 0, 0xffff_ffff),
      maxEpisodeSteps: finiteInteger(snapshot.maxEpisodeSteps, 'maxEpisodeSteps', 1, this.manifest.limits.maxEpisodeSteps),
      obstacle: validateObject(snapshot.obstacle, 'obstacle'),
      pickup: validateObject(snapshot.pickup, 'pickup'),
      pickupsCollected: finiteInteger(snapshot.pickupsCollected, 'pickupsCollected', 0),
      playerVelocityY: finiteInteger(snapshot.playerVelocityY, 'playerVelocityY'),
      playerY: finiteInteger(snapshot.playerY, 'playerY', 0),
      rngState: finiteInteger(snapshot.rngState, 'rngState', 0, 0xffff_ffff),
      score: finiteInteger(snapshot.score, 'score', 0),
      speedPerTick: finiteInteger(snapshot.speedPerTick, 'speedPerTick', 0, MAX_SPEED_PER_TICK),
      terminal: snapshot.terminal,
      tick: finiteInteger(snapshot.tick, 'tick', 0, snapshot.maxEpisodeSteps),
      version: 1,
    }
    this.state = {
      ...validated,
      obstacle: cloneObject(validated.obstacle),
      pickup: cloneObject(validated.pickup),
    }
    this.random = new DeterministicRandom(validated.gameplaySeed)
    this.random.restore(validated.rngState)
    return this.resetResult()
  }

  close(): void {
    this.state.closed = true
  }

  private initialState(gameplaySeed: number, cosmeticSeed: number, maxEpisodeSteps: number): RunnerSnapshot {
    return {
      closed: false,
      cosmeticSeed,
      distance: 0,
      gameplaySeed,
      maxEpisodeSteps,
      obstacle: { height: 0, present: false, width: 0, x: 0, y: 0 },
      pickup: { height: 0, present: false, width: 0, x: 0, y: 0 },
      pickupsCollected: 0,
      playerVelocityY: 0,
      playerY: 0,
      rngState: gameplaySeed,
      score: 0,
      speedPerTick: BASE_SPEED_PER_TICK,
      terminal: false,
      tick: 0,
      version: 1,
    }
  }

  private spawnObstacle(initial: boolean): void {
    const width = this.random.integer(16, 30) * UNITS_PER_PIXEL
    const height = this.random.integer(20, 38) * UNITS_PER_PIXEL
    const offset = this.random.integer(initial ? 80 : 160, initial ? 190 : 320) * UNITS_PER_PIXEL
    this.state.obstacle = {
      height,
      present: true,
      width,
      x: WORLD_WIDTH + offset,
      y: 0,
    }
    this.state.rngState = this.random.state
  }

  private spawnPickup(initial: boolean): void {
    const offset = this.random.integer(initial ? 120 : 220, initial ? 260 : 420) * UNITS_PER_PIXEL
    this.state.pickup = {
      height: 10 * UNITS_PER_PIXEL,
      present: true,
      width: 10 * UNITS_PER_PIXEL,
      x: WORLD_WIDTH + offset,
      y: this.random.integer(28, 72) * UNITS_PER_PIXEL,
    }
    this.state.rngState = this.random.state
  }

  private resetResult(): ResetResult {
    const snapshot = this.snapshot()
    return {
      manifest: this.manifest,
      observation: this.observation(snapshot),
      snapshot,
      stateDigest: deterministicDigest(this.digestState(snapshot)),
    }
  }

  private observation(snapshot: RunnerSnapshot): readonly number[] {
    return Object.freeze([
      clamp(snapshot.playerY / (100 * UNITS_PER_PIXEL), -1, 1),
      clamp(snapshot.playerVelocityY / JUMP_VELOCITY, -1, 1),
      snapshot.playerY === 0 ? 1 : 0,
      clamp((snapshot.obstacle.x - PLAYER_X) / WORLD_WIDTH, -1, 1),
      clamp(snapshot.obstacle.y / WORLD_HEIGHT, -1, 1),
      clamp(snapshot.obstacle.width / (64 * UNITS_PER_PIXEL), -1, 1),
      clamp(snapshot.obstacle.height / (64 * UNITS_PER_PIXEL), -1, 1),
      snapshot.obstacle.present ? 1 : 0,
      clamp((snapshot.pickup.x - PLAYER_X) / WORLD_WIDTH, -1, 1),
      clamp(snapshot.pickup.y / WORLD_HEIGHT, -1, 1),
      snapshot.pickup.present ? 1 : 0,
      clamp(snapshot.speedPerTick / MAX_SPEED_PER_TICK, -1, 1),
    ])
  }

  private digestState(snapshot: RunnerSnapshot): Omit<RunnerSnapshot, 'cosmeticSeed' | 'closed'> {
    const { cosmeticSeed: _cosmeticSeed, closed: _closed, ...state } = snapshot
    return state
  }

  private assertOpen(): void {
    if (this.state.closed) throw new Error('Runner environment is closed.')
  }
}
