import {
  MANIFEST_SCHEMA_VERSION,
  RESEARCH_PROTOCOL_VERSION,
  RUNNER_ENVIRONMENT_ID,
  RUNNER_ENVIRONMENT_VERSION,
  TRAJECTORY_SCHEMA_VERSION,
  type EnvironmentManifest,
} from './types'

declare const __APP_VERSION__: string

export const RUNNER_OBSERVATION_FIELDS = [
  'player_y',
  'player_velocity_y',
  'player_grounded',
  'obstacle_dx',
  'obstacle_y',
  'obstacle_width',
  'obstacle_height',
  'obstacle_present',
  'pickup_dx',
  'pickup_y',
  'pickup_present',
  'game_speed',
] as const

function applicationVersion(): string {
  return typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.4.0-alpha.1'
}

export const RUNNER_MANIFEST = Object.freeze({
  access: 'open',
  actionSpace: {
    labels: ['wait', 'jump'] as const,
    size: 2,
    type: 'discrete',
  },
  applicationVersion: applicationVersion(),
  environmentId: RUNNER_ENVIRONMENT_ID,
  environmentVersion: RUNNER_ENVIRONMENT_VERSION,
  license: 'MIT',
  limits: {
    fixedTimestepHz: 60,
    maxEpisodeSteps: 10_800,
  },
  manifestSchemaVersion: MANIFEST_SCHEMA_VERSION,
  observationSpace: {
    dtype: 'float32',
    fields: RUNNER_OBSERVATION_FIELDS,
    high: 1,
    low: -1,
    shape: [12] as const,
    type: 'box',
  },
  protocolVersion: RESEARCH_PROTOCOL_VERSION,
  rewardVersion: 'reward-v1',
  trajectorySchemaVersion: TRAJECTORY_SCHEMA_VERSION,
} satisfies EnvironmentManifest)
