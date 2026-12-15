export const WORLD_VERSION = 'world-v1' as const
export const WORLD_ID = 'exepert-world' as const
export const TICK_HZ = 60
export const DAY_TICKS = 72_000
export const WORLD_CONTRACTS = { simulation: 'fixed-60hz-v1', controller: 'body-actions-v1', perception: 'first-person-v1', clock: 'sim-clock-v1', generation: 'terrain-hash-v1', rng: 'stateless-seed-tick-v1' } as const
export type Vec3 = [number, number, number]
export type PerceptionMode = 'image' | 'structured'
export type ControlMode = 'direct' | 'assisted'
export type ClockMode = 'stepped' | 'realtime'
export interface Needs { health: number; hunger: number; thirst: number; stamina: number; fatigue: number; oxygen: number }
export interface BodyState { position: Vec3; velocity: Vec3; yaw: number; pitch: number; grounded: boolean; swimming: boolean; needs: Needs; animation: string; animationUntil?: number; fallStart: number }
export interface Inventory { items: Record<string, number>; durability: Record<string, number>; selected: string }
export interface WorldEntity { id: string; kind: 'sheep' | 'drop' | 'beacon'; position: Vec3; item: string; quantity: number; phase: number }
export interface BodyEvent { tick: number; commandId: string; direction: 'motor' | 'sensory' | 'needs'; region: 'brain' | 'legs' | 'hands' | 'eyes' | 'mouth' | 'lungs' | 'body'; kind: string; outcome: string; value: number }
export interface PrimitiveAction {
  commandId?: string; forward?: number; right?: number; yaw?: number; pitch?: number;
  jump?: boolean; sprint?: boolean; selected?: string;
  interaction?: 'mine' | 'place' | 'eat' | 'drink' | 'rest' | 'craft' | 'attack'; recipe?: string;
  expectedBlock?: Vec3;
}
export interface WorldSnapshot {
  version: typeof WORLD_VERSION; seed: number; tick: number; body: BodyState; inventory: Inventory;
  edits: [string, number][]; entities: WorldEntity[]; discovered: [string, number][];
  mining: { key: string; progress: number }; spawn: Vec3; closed: boolean;
  stats: { mined: number; collectedWood: number; crafted: number; placed: number; distance: number; failures: number };
}
export interface RayHit { position: Vec3; normal: Vec3; block: number; distance: number }
export interface VisibleObject { id: string; name: string; position: Vec3; distance: number }
export interface WorldObservation {
  version: typeof WORLD_VERSION; id: string; tick: number; perception: PerceptionMode;
  body: BodyState; inventory: Inventory; lastEvents: BodyEvent[]; visible?: VisibleObject[];
  image?: { mime_type: 'image/jpeg'; data_base64: string; width: number; height: number };
}
export const ACTIONS = ['move', 'look', 'jump', 'sprint', 'swim', 'mine', 'place', 'use', 'craft', 'rest', 'navigate', 'gather'] as const
export interface AgentDecision {
  action: typeof ACTIONS[number]; seconds: number; forward: number; right: number; yaw: number; pitch: number;
  target: { id: string | null; screen: [number, number] | null } | null;
  item: string | null; recipe: string | null; intent: string; memory: string;
}
export interface RunSettings { model: string; goal: string; perception: PerceptionMode; control: ControlMode; clock: ClockMode; decisionLimit: number; task: 'free-life' | 'reach-target' | 'gather-wood' | 'craft-tool' | 'construct-shelter' | 'survive-one-day' }
export interface ExperimentManifest {
  recordingVersion?: 2;
  id: string; environmentId: typeof WORLD_ID; version: typeof WORLD_VERSION; promptVersion: 'embodied-v1' | 'embodied-v2';
  startedAt: string; settings: RunSettings; initial: WorldSnapshot; memoryPolicy: 'fresh' | 'continued'; initialMemory: string;
  contracts: typeof WORLD_CONTRACTS;
  systemPrompt: string;
  initialRecent?: unknown[];
  result?: { termination: string; finishedAt: string; decisions: number; tokens: number; latencyMs: number; metrics: Record<string, string | number | boolean> };
}
export interface TickRecord { kind: 'ticks'; start: number; count: number; action: PrimitiveAction }
export interface DecisionRecord {
  kind: 'decision'; index: number; tick: number; observation: WorldObservation; imageId?: string;
  decision: AgentDecision; resolvedModel: string; latencyMs: number; tokens: number | null; usage?: ProviderUsage; firstOutputMs?: number | null; assistance: string[];
}
export interface RecordTiming { sequence: number; elapsedMs: number; endElapsedMs?: number; requestId?: string }
export interface ProviderUsage { input: number | null; output: number | null; reasoning: number | null; total: number | null }
export interface TokenProbability { token: string; logprob: number; alternatives: { token: string; logprob: number }[] }
export interface ProviderTelemetryEvent {
  version: 1; requestId: string; sequence: number; elapsedMs: number;
  kind: 'output' | 'summary' | 'usage' | 'probabilities' | 'truncated';
  text?: string; usage?: ProviderUsage; probabilities?: TokenProbability[];
}
export interface InferenceRecord { kind: 'inference'; tick: number; requestId: string; phase: 'start' | 'update' | 'end'; observation?: WorldObservation; imageId?: string; telemetry?: ProviderTelemetryEvent }
export type WorldRecord = (TickRecord | DecisionRecord | InferenceRecord | { kind: 'event'; tick: number; events: BodyEvent[]; needs?: Needs } | { kind: 'status'; tick: number; status: string; digest: string }) & { timing?: RecordTiming }
export interface ResearchAnnotation { id: string; runId: string; label: string; note: string; start: number; end: number; clock: 'elapsed' | 'simulation' }
export interface WorldEnvironment {
  reset(seed: number): WorldSnapshot; step(action?: PrimitiveAction): BodyEvent[];
  observe(mode: PerceptionMode): WorldObservation; snapshot(): WorldSnapshot; restore(value: unknown): void; close(): void;
}
export const DEFAULT_SETTINGS: RunSettings = { model: 'example-model', goal: 'Explore, gather resources, build a shelter, and keep your body alive.', perception: 'structured', control: 'assisted', clock: 'stepped', decisionLimit: 100, task: 'free-life' }
export const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v))
export const quantize = (v: number): number => Math.round(v * 1000) / 1000
export const key3 = (x: number, y: number, z: number): string => `${x},${y},${z}`
