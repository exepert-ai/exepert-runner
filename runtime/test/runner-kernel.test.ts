import { describe, expect, it } from 'vitest'
import {
  OpenEnvironmentProvider,
  RunnerEnvironmentKernel,
  TrajectoryRecorder,
  deterministicDigest,
  parseTrajectoryJsonLines,
  verifyTrajectory,
  type RunnerAction,
} from '../src/index'

function actionScript(length: number): RunnerAction[] {
  return Array.from({ length }, (_, index) => index % 41 === 7 || index % 53 === 11 ? 1 : 0)
}

function run(seed: number, actions: readonly RunnerAction[]) {
  const kernel = new RunnerEnvironmentKernel()
  const reset = kernel.reset({ gameplaySeed: seed, maxEpisodeSteps: actions.length + 10 })
  const digests = [reset.stateDigest]
  let final = null
  for (const action of actions) {
    final = kernel.step(action)
    digests.push(final.stateDigest)
    if (final.terminated || final.truncated) break
  }
  return { digests, final, reset }
}

describe('RunnerEnvironmentKernel', () => {
  it('reproduces identical transitions across ten seeds', () => {
    const actions = actionScript(240)
    for (let seed = 0; seed < 10; seed += 1) {
      expect(run(seed, actions).digests).toEqual(run(seed, actions).digests)
    }
  })

  it('separates cosmetic seed from gameplay state digests', () => {
    const first = new RunnerEnvironmentKernel().reset({ gameplaySeed: 51, cosmeticSeed: 1 })
    const second = new RunnerEnvironmentKernel().reset({ gameplaySeed: 51, cosmeticSeed: 999 })
    expect(first.stateDigest).toBe(second.stateDigest)
    expect(first.snapshot.cosmeticSeed).not.toBe(second.snapshot.cosmeticSeed)
  })

  it('restores snapshots without changing the next transition', () => {
    const kernel = new RunnerEnvironmentKernel()
    kernel.reset({ gameplaySeed: 92 })
    for (const action of actionScript(30)) kernel.step(action)
    const snapshot = kernel.snapshot()
    const expected = kernel.step(1)
    const restored = new RunnerEnvironmentKernel()
    restored.restore(snapshot)
    expect(restored.step(1)).toEqual(expected)
  })

  it('rejects malformed snapshots before they can corrupt state', () => {
    const kernel = new RunnerEnvironmentKernel()
    const snapshot = kernel.reset({ gameplaySeed: 5 }).snapshot
    expect(() => kernel.restore({ ...snapshot, obstacle: { ...snapshot.obstacle, x: Number.NaN } })).toThrow(/obstacle.x/)
    expect(() => kernel.restore({ ...snapshot, maxEpisodeSteps: 10_801 })).toThrow(/maxEpisodeSteps/)
  })

  it('enforces the action contract and episode limit', () => {
    const kernel = new RunnerEnvironmentKernel()
    expect(() => kernel.reset({ gameplaySeed: 4, maxEpisodeSteps: 10_801 })).toThrow(/between 1 and 10800/)
    kernel.reset({ gameplaySeed: 4, maxEpisodeSteps: 2 })
    expect(() => kernel.step(2 as RunnerAction)).toThrow(/0 \(wait\) or 1 \(jump\)/)
    expect(kernel.step(0).truncated).toBe(false)
    expect(kernel.step(0).truncated).toBe(true)
    expect(() => kernel.step(0)).toThrow(/Episode has ended/)
  })

  it('keeps every observation inside the declared 12-value box', () => {
    const kernel = new RunnerEnvironmentKernel()
    const reset = kernel.reset({ gameplaySeed: 77 })
    expect(reset.observation).toHaveLength(12)
    for (const action of actionScript(180)) {
      const result = kernel.step(action)
      expect(result.observation).toHaveLength(12)
      expect(result.observation.every((value) => value >= -1 && value <= 1)).toBe(true)
      if (result.terminated) break
    }
  })

  it('round-trips versioned JSONL trajectories', () => {
    const kernel = new RunnerEnvironmentKernel()
    const resetInput = { gameplaySeed: 13, maxEpisodeSteps: 3 }
    const reset = kernel.reset(resetInput)
    const recorder = new TrajectoryRecorder(kernel.manifest, resetInput, reset)
    let result = kernel.step(1)
    recorder.record(1, result)
    result = kernel.step(0)
    recorder.record(0, result)
    result = kernel.step(0)
    recorder.record(0, result)
    recorder.finish(result)
    const parsed = parseTrajectoryJsonLines(recorder.toJsonLines())
    expect(parsed).toHaveLength(5)
    expect(verifyTrajectory(parsed)).toEqual({
      actions: [1, 0, 0],
      finalDigest: result.stateDigest,
      seed: 13,
    })
    expect(deterministicDigest(parsed)).toMatch(/^fnv1a64:/)
  })

  it('rejects a trajectory whose transition digest was altered', () => {
    const kernel = new RunnerEnvironmentKernel()
    const resetInput = { gameplaySeed: 22, maxEpisodeSteps: 2 }
    const reset = kernel.reset(resetInput)
    const recorder = new TrajectoryRecorder(kernel.manifest, resetInput, reset)
    let result = kernel.step(0)
    recorder.record(0, result)
    result = kernel.step(0)
    recorder.record(0, result)
    recorder.finish(result)
    const tampered = structuredClone(recorder.toArray())
    const tamperedStep = tampered[1]
    if (tamperedStep.kind !== 'trajectory-step') throw new Error('Expected trajectory step.')
    tamperedStep.result.stateDigest = 'fnv1a64:0000000000000000'
    expect(() => verifyTrajectory(tampered)).toThrow(/digest mismatch/)
  })
})

describe('open-core entitlement boundary', () => {
  it('allows open environments and truthfully denies unavailable premium access', async () => {
    const provider = new OpenEnvironmentProvider()
    await expect(provider.canAccess({ access: 'open', environmentId: 'runner', license: 'MIT', title: 'Runner', version: 'v1' }))
      .resolves.toEqual({ allowed: true, code: 'open_environment' })
    await expect(provider.canAccess({ access: 'entitled', environmentId: 'future-pack', license: 'commercial', title: 'Future pack', version: 'v1' }))
      .resolves.toEqual({ allowed: false, code: 'provider_unavailable' })
  })
})
