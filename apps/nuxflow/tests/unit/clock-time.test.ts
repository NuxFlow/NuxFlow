import { describe, expect, it } from 'vitest'
import { clockTime, minutesOfDay } from '@nuxflow/canvas/business'

describe('minutesOfDay / clockTime', () => {
  it('round-trips wall-clock times', () => {
    for (const t of ['00:00', '09:05', '13:30', '23:59']) expect(clockTime(minutesOfDay(t))).toBe(t)
  })

  it('reads 24:00 as midnight at the end of the day', () => {
    expect(minutesOfDay('24:00')).toBe(1440)
  })
})
