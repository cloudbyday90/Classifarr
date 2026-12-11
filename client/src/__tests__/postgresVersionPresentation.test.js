/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it } from 'vitest'
import { getPostgresVersionPresentation } from '../utils/postgresVersionPresentation'

const postgres = (versionNum, supported) => ({ versionNum, major: Math.floor(versionNum / 10000), minimumMajor: 18, supported })

describe('PostgreSQL version presentation', () => {
  it('presents the server decision and plain guidance without commands', () => {
    const presentation = getPostgresVersionPresentation(postgres(170004, false), '17.4')
    expect(presentation).toEqual({
      known: true,
      unsupported: true,
      summary: 'PostgreSQL 18 or newer is required. This server reports 17.4.',
      message: 'PostgreSQL 18 or newer is required. This server reports 17.4. Embedded installs upgrade automatically; for an external server, upgrade PostgreSQL and restart Classifarr.',
    })
    expect(presentation.message).not.toMatch(/docker|npm|psql|pg_upgrade|`|\$ /i)
  })

  it.each([[180007, '18.7'], [190000, '19.0']])('does not warn on a supported server %i', (versionNum, text) => {
    expect(getPostgresVersionPresentation(postgres(versionNum, true), text)).toMatchObject({ known: true, unsupported: false })
  })

  it.each([
    [170004, undefined, '17.4'],
    [170004, 'PostgreSQL 17.4 on x86_64-pc-linux-gnu', '17.4'],
    [90624, null, '9.6.24'],
  ])('derives the reported version from %i when the string is %p', (versionNum, text, expected) => {
    expect(getPostgresVersionPresentation(postgres(versionNum, false), text).summary).toContain(`reports ${expected}.`)
  })

  it.each([
    null, undefined, 'x', [], {},
    { versionNum: '170004', major: 17, minimumMajor: 18, supported: false },
    { versionNum: 170004, major: 17, minimumMajor: 18, supported: 'false' },
    { versionNum: 170004, major: 17.5, minimumMajor: 18, supported: false },
  ])('treats %j as unknown, never as a warning', value => {
    expect(getPostgresVersionPresentation(value, '17.4')).toEqual({ known: false, unsupported: false, summary: '', message: '' })
  })
})
