import { describe, expect, it } from 'vitest'
import { migrateSettings } from './config-migration'

describe('heading-numbering presentation migration', () => {
  it('defaults the independent display switch on for legacy settings', () => {
    const migrated = migrateSettings({ enabled: false } as any)
    expect(migrated.enabled).toBe(false)
    expect(migrated.headingNumberingVisible).toBe(true)
  })

  it('preserves an explicit display switch without changing maintenance', () => {
    const migrated = migrateSettings({ enabled: true, headingNumberingVisible: false } as any)
    expect(migrated.enabled).toBe(true)
    expect(migrated.headingNumberingVisible).toBe(false)
  })
})
