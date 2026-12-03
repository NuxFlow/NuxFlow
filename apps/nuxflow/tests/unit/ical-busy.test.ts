import { describe, expect, it } from 'vitest'
import { zonedToUtc } from '@nuxflow/canvas/events'
import { parseIcalBusyTimes, resolveTimeZone } from '../../shared/lib/ical-busy'

const ics = (...events: string[][]) => ['BEGIN:VCALENDAR', ...events.flatMap(e => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n')

const london = { timeZone: 'Europe/London', toUtc: zonedToUtc }
const year2027 = { fromIso: '2027-01-01T00:00:00.000Z', toIso: '2028-01-01T00:00:00.000Z' }

describe('parseIcalBusyTimes: time zones', () => {
  it('reads a TZID time on that zone\'s clock, not as UTC', () => {
    const busy = parseIcalBusyTimes(ics(['UID:a', 'DTSTART;TZID=Europe/London:20270601T090000', 'DTEND;TZID=Europe/London:20270601T100000']), london)
    // 9:00 in a British summer is 8:00 UTC.
    expect(busy).toEqual([{ start: '2027-06-01T08:00:00.000Z', end: '2027-06-01T09:00:00.000Z' }])
  })

  it('maps the Windows zone names Outlook writes, including quoted TZIDs', () => {
    const busy = parseIcalBusyTimes(ics(
      ['UID:a', 'DTSTART;TZID="Eastern Standard Time":20270115T090000', 'DTEND;TZID="Eastern Standard Time":20270115T093000'],
      ['UID:b', 'DTSTART;TZID=/mozilla.org/20071231_1/Europe/Paris:20270115T120000', 'DTEND;TZID=/mozilla.org/20071231_1/Europe/Paris:20270115T130000'],
    ), london)
    expect(busy).toEqual([
      { start: '2027-01-15T11:00:00.000Z', end: '2027-01-15T12:00:00.000Z' },
      { start: '2027-01-15T14:00:00.000Z', end: '2027-01-15T14:30:00.000Z' },
    ])
  })

  it('falls back to the site\'s zone for an unknown TZID and for floating times', () => {
    const busy = parseIcalBusyTimes(ics(
      ['UID:a', 'DTSTART;TZID="(UTC+00:00) Somewhere: Odd":20270701T090000', 'DTEND;TZID="(UTC+00:00) Somewhere: Odd":20270701T100000'],
      ['UID:b', 'DTSTART:20270701T140000', 'DTEND:20270701T150000'],
    ), london)
    expect(busy).toEqual([
      { start: '2027-07-01T08:00:00.000Z', end: '2027-07-01T09:00:00.000Z' },
      { start: '2027-07-01T13:00:00.000Z', end: '2027-07-01T14:00:00.000Z' },
    ])
  })

  it('blocks an all-day event across the site\'s whole day', () => {
    const busy = parseIcalBusyTimes(ics(['UID:a', 'DTSTART;VALUE=DATE:20270310', 'DTEND;VALUE=DATE:20270312']), { timeZone: 'America/New_York', toUtc: zonedToUtc })
    expect(busy).toEqual([{ start: '2027-03-10T05:00:00.000Z', end: '2027-03-12T05:00:00.000Z' }])
  })

  it('resolves zones', () => {
    expect(resolveTimeZone('GMT Standard Time', 'UTC')).toBe('Europe/London')
    expect(resolveTimeZone('"America/Chicago"', 'UTC')).toBe('America/Chicago')
    expect(resolveTimeZone('Not a zone', 'Europe/Dublin')).toBe('Europe/Dublin')
  })
})

describe('parseIcalBusyTimes: repeating events', () => {
  it('expands a weekly meeting and keeps it at 9:00 across the clock change', () => {
    const busy = parseIcalBusyTimes(ics([
      'UID:weekly',
      'DTSTART;TZID=Europe/London:20270318T090000',
      'DTEND;TZID=Europe/London:20270318T100000',
      'RRULE:FREQ=WEEKLY;COUNT=3',
    ]), { ...london, ...year2027 })
    expect(busy).toEqual([
      { start: '2027-03-18T09:00:00.000Z', end: '2027-03-18T10:00:00.000Z' },
      { start: '2027-03-25T09:00:00.000Z', end: '2027-03-25T10:00:00.000Z' },
      // British Summer Time from 28 March: 9:00 is 8:00 UTC.
      { start: '2027-04-01T08:00:00.000Z', end: '2027-04-01T09:00:00.000Z' },
    ])
  })

  it('handles BYDAY, INTERVAL and UNTIL', () => {
    const busy = parseIcalBusyTimes(ics([
      'UID:mw',
      'DTSTART:20270104T120000Z',
      'DTEND:20270104T123000Z',
      'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270125T000000Z',
    ]), year2027)
    expect(busy.map(b => b.start)).toEqual([
      '2027-01-04T12:00:00.000Z',
      '2027-01-06T12:00:00.000Z',
      '2027-01-18T12:00:00.000Z',
      '2027-01-20T12:00:00.000Z',
    ])
  })

  it('drops EXDATE dates and replaces a moved date (RECURRENCE-ID)', () => {
    const busy = parseIcalBusyTimes(ics(
      [
        'UID:daily',
        'DTSTART;TZID=Europe/London:20270104T090000',
        'DTEND;TZID=Europe/London:20270104T091500',
        'RRULE:FREQ=DAILY;COUNT=4',
        'EXDATE;TZID=Europe/London:20270105T090000',
      ],
      [
        'UID:daily',
        'RECURRENCE-ID;TZID=Europe/London:20270106T090000',
        'DTSTART;TZID=Europe/London:20270106T150000',
        'DTEND;TZID=Europe/London:20270106T151500',
      ],
    ), { ...london, ...year2027 })
    expect(busy.map(b => b.start)).toEqual([
      '2027-01-04T09:00:00.000Z',
      '2027-01-06T15:00:00.000Z',
      '2027-01-07T09:00:00.000Z',
    ])
  })

  it('expands monthly rules by weekday position and by day of the month', () => {
    const busy = parseIcalBusyTimes(ics(
      ['UID:lastfri', 'DTSTART:20270129T160000Z', 'DTEND:20270129T170000Z', 'RRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=3'],
      ['UID:15th', 'DTSTART:20270115T080000Z', 'DTEND:20270115T083000Z', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=15;COUNT=2'],
    ), year2027)
    expect(busy.map(b => b.start)).toEqual([
      '2027-01-15T08:00:00.000Z',
      '2027-01-29T16:00:00.000Z',
      '2027-02-15T08:00:00.000Z',
      '2027-02-26T16:00:00.000Z',
      '2027-03-26T16:00:00.000Z',
    ])
  })

  it('expands a series that started years ago only inside the window', () => {
    const busy = parseIcalBusyTimes(ics(['UID:old', 'DTSTART:20150105T090000Z', 'DTEND:20150105T100000Z', 'RRULE:FREQ=WEEKLY']), {
      fromIso: '2027-02-01T00:00:00.000Z',
      toIso: '2027-02-15T00:00:00.000Z',
    })
    expect(busy.map(b => b.start)).toEqual(['2027-02-01T09:00:00.000Z', '2027-02-08T09:00:00.000Z'])
  })

  it('keeps only the first date of a rule it can\'t read rather than guessing', () => {
    const busy = parseIcalBusyTimes(ics(['UID:x', 'DTSTART:20270104T090000Z', 'DTEND:20270104T100000Z', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=-1']), year2027)
    expect(busy).toEqual([{ start: '2027-01-04T09:00:00.000Z', end: '2027-01-04T10:00:00.000Z' }])
  })
})

describe('parseIcalBusyTimes: other details', () => {
  it('uses DURATION, ignores alarms and cancelled or free events', () => {
    const busy = parseIcalBusyTimes(ics(
      ['UID:a', 'DTSTART:20270301T090000Z', 'DURATION:PT45M', 'BEGIN:VALARM', 'TRIGGER:-PT10M', 'DTSTART:20990101T000000Z', 'END:VALARM'],
      ['UID:b', 'DTSTART:20270302T090000Z', 'DTEND:20270302T100000Z', 'STATUS:CANCELLED'],
      ['UID:c', 'DTSTART:20270303T090000Z', 'DTEND:20270303T100000Z', 'TRANSP:TRANSPARENT'],
    ), year2027)
    expect(busy).toEqual([{ start: '2027-03-01T09:00:00.000Z', end: '2027-03-01T09:45:00.000Z' }])
  })
})
