export type EnvironmentAccess = 'open' | 'entitled'

export interface EnvironmentCatalogEntry {
  access: EnvironmentAccess
  environmentId: string
  license: string
  title: string
  version: string
}

export interface EntitlementDecision {
  allowed: boolean
  code: 'open_environment' | 'entitled' | 'denied' | 'provider_unavailable'
}

export interface EntitlementProvider {
  canAccess(entry: EnvironmentCatalogEntry): Promise<EntitlementDecision>
}

export class OpenEnvironmentProvider implements EntitlementProvider {
  async canAccess(entry: EnvironmentCatalogEntry): Promise<EntitlementDecision> {
    return entry.access === 'open'
      ? { allowed: true, code: 'open_environment' }
      : { allowed: false, code: 'provider_unavailable' }
  }
}
