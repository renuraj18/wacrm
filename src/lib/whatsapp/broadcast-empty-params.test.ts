import { describe, expect, it } from 'vitest'

import { EMPTY_PARAM_FALLBACK, fillEmptyParams } from './broadcast-core'

describe('fillEmptyParams', () => {
  it('replaces blank params so Meta does not reject with #131008', () => {
    expect(fillEmptyParams(['', '  ', 'Ravi'])).toEqual([EMPTY_PARAM_FALLBACK, EMPTY_PARAM_FALLBACK, 'Ravi'])
  })
  it('leaves filled params and missing lists alone', () => {
    expect(fillEmptyParams(['Ravi', '850'])).toEqual(['Ravi', '850'])
    expect(fillEmptyParams(undefined)).toBeUndefined()
    expect(fillEmptyParams([])).toEqual([])
  })
})
