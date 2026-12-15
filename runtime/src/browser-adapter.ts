import { RunnerEnvironmentKernel } from './runner-kernel'
import type { ResetInput, ResetResult, RunnerAction, RunnerSnapshot, StepResult } from './types'

/**
 * Input and presentation boundary used by browser renderers. The adapter owns
 * no simulation values: it queues a discrete action and delegates every state
 * transition to the shared deterministic kernel.
 */
export class RunnerBrowserAdapter {
  private readonly kernel = new RunnerEnvironmentKernel()
  private pendingAction: RunnerAction = 0

  readonly manifest = this.kernel.manifest

  reset(input: ResetInput): ResetResult {
    this.pendingAction = 0
    return this.kernel.reset(input)
  }

  queue(action: RunnerAction): void {
    this.pendingAction = action
  }

  step(): StepResult {
    const action = this.pendingAction
    this.pendingAction = 0
    return this.kernel.step(action)
  }

  stepWithAction(action: RunnerAction): StepResult {
    this.pendingAction = 0
    return this.kernel.step(action)
  }

  snapshot(): RunnerSnapshot {
    return this.kernel.snapshot()
  }

  close(): void {
    this.kernel.close()
  }
}
