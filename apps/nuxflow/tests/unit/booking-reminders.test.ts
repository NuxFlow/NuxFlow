import { describe, it, expect } from 'vitest'
import { reminderHoursText, reminderTiming } from '../../shared/lib/booking-reminders'
import { parseAppointmentSettings, parseFollowUp } from '../../shared/lib/appointments'
import { normalizeAppointmentSetting } from '../../server/utils/appointments/shared'

describe('reminder timing', () => {
  it('defaults to one reminder a day before', () => {
    expect(reminderTiming(null, null)).toEqual({ first: 24, second: 0 })
    expect(reminderTiming(undefined, '')).toEqual({ first: 24, second: 0 })
  })

  it('keeps 0 as "no reminder" and clamps the rest', () => {
    expect(reminderTiming(0, 0)).toEqual({ first: 0, second: 0 })
    expect(reminderTiming(0, 3)).toEqual({ first: 0, second: 3 })
    expect(reminderTiming(9999, -4)).toEqual({ first: 336, second: 0 })
    expect(reminderTiming('48', '2.4')).toEqual({ first: 48, second: 2 })
  })

  it('drops a second reminder that is not closer to the start than the first', () => {
    expect(reminderTiming(24, 24).second).toBe(0)
    expect(reminderTiming(24, 30).second).toBe(0)
    expect(reminderTiming(24, 2).second).toBe(2)
  })

  it('says the lead time in words', () => {
    expect(reminderHoursText(0)).toBe('none')
    expect(reminderHoursText(1)).toBe('1 hour')
    expect(reminderHoursText(24)).toBe('1 day')
    expect(reminderHoursText(52)).toBe('2 days 4 hours')
  })

  it('is part of the appointment settings, and a save the wrong way round is refused', () => {
    expect(parseAppointmentSettings({})).toMatchObject({ reminderHours: 24, secondReminderHours: 0 })
    expect(parseAppointmentSettings({ reminderHours: 48, secondReminderHours: 3 })).toMatchObject({ reminderHours: 48, secondReminderHours: 3 })
    expect(() => normalizeAppointmentSetting({ useOpeningHours: true, hours: {}, daysOff: [], reminderHours: 2, secondReminderHours: 5 })).toThrow(/closer to the start/)
    expect(normalizeAppointmentSetting({ useOpeningHours: true, hours: {}, daysOff: [], reminderHours: 0 }).reminderHours).toBe(0)
  })
})

describe('event reminder checks on save', async () => {
  const { checkContentDates } = await import('../../server/utils/content-dates')
  const db = {} as never
  const existing = { typeId: 't', status: 'draft', eventReminderHours: 48, eventSecondReminderHours: null }

  it('refuses a second reminder that is not closer than the first, counting what is stored', async () => {
    expect((await checkContentDates(db, 's', { eventSecondReminderHours: 2 }, { existing, timeZone: 'UTC' })).problem).toBeUndefined()
    expect((await checkContentDates(db, 's', { eventSecondReminderHours: 60 }, { existing, timeZone: 'UTC' })).problem).toMatch(/closer to the start/)
    // Unset first = 24.
    expect((await checkContentDates(db, 's', { eventReminderHours: null, eventSecondReminderHours: 30 }, { existing, timeZone: 'UTC' })).problem).toMatch(/closer/)
    // No first reminder: a second on its own is fine.
    expect((await checkContentDates(db, 's', { eventReminderHours: 0, eventSecondReminderHours: 30 }, { existing, timeZone: 'UTC' })).problem).toBeUndefined()
  })
})

describe('follow-up email settings', () => {
  it('is off by default, with safe limits', () => {
    expect(parseAppointmentSettings({}).followUp).toEqual({ enabled: false, hoursAfter: 2, message: '', reviewUrl: '' })
    expect(parseFollowUp({ enabled: true, hoursAfter: 9999, message: '  Hi  ', reviewUrl: ' https://g.page/r/x/review ' }))
      .toEqual({ enabled: true, hoursAfter: 168, message: 'Hi', reviewUrl: 'https://g.page/r/x/review' })
  })

  it('only keeps an https review link, and refuses another on save', () => {
    expect(parseFollowUp({ reviewUrl: 'javascript:alert(1)' }).reviewUrl).toBe('')
    expect(parseFollowUp({ reviewUrl: 'http://x.test' }).reviewUrl).toBe('')
    expect(() => normalizeAppointmentSetting({ useOpeningHours: true, hours: {}, daysOff: [], followUp: { enabled: true, reviewUrl: 'x.test/review' } })).toThrow(/https/)
  })
})
