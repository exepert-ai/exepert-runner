import { WorldKernel, validatePrimitive, validateSnapshot } from './kernel'
import { boundedRecent, parseDecision, validateObservation, validateSettings } from './protocol'
import { validateRecording } from './recording'
import { DAY_TICKS, WORLD_CONTRACTS, WORLD_VERSION, type BodyEvent, type ExperimentManifest, type RunSettings, type WorldRecord, type WorldSnapshot } from './types'
export function validateExperiment(value: unknown): { manifest: ExperimentManifest; records: WorldRecord[] } {
  const input = value as { version: string; manifest: ExperimentManifest; records: WorldRecord[] }
  if (!input || input.version !== WORLD_VERSION || !input.manifest || input.manifest.version !== WORLD_VERSION || input.manifest.environmentId !== 'exepert-world' || !['embodied-v1', 'embodied-v2'].includes(input.manifest.promptVersion) || typeof input.manifest.id !== 'string' || input.manifest.id.length > 100 || !['fresh', 'continued'].includes(input.manifest.memoryPolicy) || typeof input.manifest.initialMemory !== 'string' || input.manifest.initialMemory.length > 4000) throw new Error('Incompatible experiment')
  validateSnapshot(input.manifest.initial); validateSettings(input.manifest.settings)
  boundedRecent(input.manifest.initialRecent)
  if (!input.manifest.contracts || Object.entries(WORLD_CONTRACTS).some(([k, v]) => input.manifest.contracts[k as keyof typeof WORLD_CONTRACTS] !== v)) throw new Error('Incompatible experiment contracts')
  if (typeof input.manifest.systemPrompt !== 'string' || input.manifest.systemPrompt.length > 30000) throw new Error('Invalid recorded system prompt')
  if (!Array.isArray(input.records) || input.records.length > 1_000_000) throw new Error('Invalid experiment records')
  let totalTicks = 0
  for (const r of input.records) {
    if (!r || !['ticks', 'decision', 'event', 'status', 'inference'].includes(r.kind)) throw new Error('Invalid experiment record')
    if (r.kind === 'ticks') { if (!Number.isSafeInteger(r.start) || r.start < 0 || !Number.isInteger(r.count) || r.count < 1 || r.count > 600) throw new Error('Invalid replay tick range'); validatePrimitive(r.action); totalTicks += r.count }
    else if (!Number.isSafeInteger(r.tick) || r.tick < 0) throw new Error('Invalid record tick')
    if (r.kind === 'status' && (typeof r.status !== 'string' || !/^fnv1a64:[0-9a-f]{16}$/.test(r.digest))) throw new Error('Invalid replay digest')
    if (r.kind === 'event') validateBodyEvents(r.events)
    if (r.kind === 'inference' && r.observation) validateObservation(r.observation.perception === 'image' ? { ...r.observation, image: { mime_type: 'image/jpeg', data_base64: '/9j/AA==', width: 640, height: 480 } } : r.observation)
    if (r.kind === 'decision') {
      parseDecision(r.decision, input.manifest.settings.control, input.manifest.settings.perception)
      validateObservation(r.observation.perception === 'image' ? { ...r.observation, image: { mime_type: 'image/jpeg', data_base64: '/9j/AA==', width: 640, height: 480 } } : r.observation)
      if (!Number.isInteger(r.index) || r.index < 1 || typeof r.resolvedModel !== 'string' || r.resolvedModel.length > 200 || !Number.isFinite(r.latencyMs) || r.latencyMs < 0 || (r.tokens !== null && (!Number.isFinite(r.tokens) || r.tokens < 0)) || !Array.isArray(r.assistance) || r.assistance.some(a => typeof a !== 'string' || a.length > 1000)) throw new Error('Invalid recorded decision')
    }
  }
  if (totalTicks > 10_000_000) throw new Error('Experiment is too large to replay in one session')
  validateRecording(input.records)
  return { manifest: structuredClone(input.manifest), records: structuredClone(input.records) }
}
export function validateBodyEvents(events: BodyEvent[]): void {
  if (!Array.isArray(events) || events.length > 512 || !events.every(e => e && Number.isSafeInteger(e.tick) && e.tick >= 0 && typeof e.commandId === 'string' && e.commandId.length <= 160 && ['motor', 'sensory', 'needs'].includes(e.direction) && ['brain', 'legs', 'hands', 'eyes', 'mouth', 'lungs', 'body'].includes(e.region) && typeof e.kind === 'string' && e.kind.length < 100 && typeof e.outcome === 'string' && e.outcome.length < 1000 && Number.isFinite(e.value))) throw new Error('Invalid body events')
}
export function verifyWorldReplay(value: unknown): { digest: string; snapshot: WorldSnapshot } {
  const { manifest, records } = validateExperiment(value), world = new WorldKernel(manifest.initial.seed); world.restore(manifest.initial)
  for (const r of records) {
    if (r.kind === 'ticks') { if (world.state.tick !== r.start) throw new Error(`Replay ordering mismatch at tick ${r.start}`); for (let i = 0; i < r.count; i++) world.step(r.action) }
    else if (r.kind === 'status' && (world.state.tick !== r.tick || world.digest() !== r.digest)) throw new Error(`Replay digest mismatch at tick ${r.tick}`)
  }
  return { digest: world.digest(), snapshot: world.snapshot() }
}
export function taskMetrics(world: WorldKernel, initial: WorldSnapshot, task: RunSettings['task']) {
  const s = world.state, p = s.body.position
  const wood = s.stats.collectedWood - initial.stats.collectedWood, tools = Object.keys(s.inventory.items).filter(id => /_(axe|pickaxe)$/.test(id)).reduce((n, id) => n + s.inventory.items[id], 0)
  let roof = false, walls = 0
  for (let y = Math.floor(p[1]) + 2; y <= p[1] + 5; y++) if (world.terrain.solid(p[0], y, p[2])) roof = true
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let d = 1; d <= 3; d++) if (world.terrain.solid(p[0] + dx * d, p[1] + 1, p[2] + dz * d)) { walls++; break }
  const shelter = roof && walls >= 3 && s.stats.placed - initial.stats.placed >= 10 && s.body.grounded && !s.body.swimming
  const target = [initial.spawn[0] + 12, initial.spawn[2] - 12], reached = Math.hypot(p[0] - target[0], p[2] - target[1]) < 2
  const success = task === 'reach-target' ? reached : task === 'gather-wood' ? wood >= 3 : task === 'craft-tool' ? tools > 0 && s.stats.crafted > initial.stats.crafted : task === 'construct-shelter' ? shelter : task === 'survive-one-day' ? s.tick - initial.tick >= DAY_TICKS && s.body.needs.health > 0 : false
  return { task, success, survivalSeconds: (s.tick - initial.tick) / 60, distance: s.stats.distance - initial.stats.distance, collectedWood: wood, minedBlocks: s.stats.mined - initial.stats.mined, tools, shelter, placed: s.stats.placed - initial.stats.placed, failedActions: s.stats.failures - initial.stats.failures, discoveredCells: s.discovered.length }
}
