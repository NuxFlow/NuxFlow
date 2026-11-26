import { describe, it, expect } from 'vitest'
import { parseIcalBusyTimes } from '../../shared/lib/ical-import'
import {
  localizeSeoDefaults,
  localizeSiteName,
  localizeSiteTagline,
  localizeTaxonomyName,
  localizeTermName,
  parseSiteTranslations,
} from '../../shared/lib/site-translations'

describe('parseIcalBusyTimes', () => {
  it('parses timed and all-day events, skips cancelled and transparent events, and merges overlaps', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'DTSTART:20270310T090000Z',
      'DTEND:20270310T103000Z',
      'SUMMARY:Dentist',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART:20270310T100000Z',
      'DTEND:20270310T110000Z',
      'SUMMARY:Overlapping call',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART:20270311T140000Z',
      'DTEND:20270311T150000Z',
      'STATUS:CANCELLED',
      'SUMMARY:Cancelled meeting',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART:20270312T120000Z',
      'DTEND:20270312T130000Z',
      'TRANSP:TRANSPARENT',
      'SUMMARY:Free reminder',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART;VALUE=DATE:20270315',
      'DTEND;VALUE=DATE:20270316',
      'SUMMARY:All day out',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n')

    const busy = parseIcalBusyTimes(ics)
    expect(busy).toEqual([
      { start: '2027-03-10T09:00:00.000Z', end: '2027-03-10T11:00:00.000Z' },
      { start: '2027-03-15T00:00:00.000Z', end: '2027-03-16T00:00:00.000Z' },
    ])
  })

  it('filters busy events to the requested [fromIso, toIso] window', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'DTSTART:20250101T090000Z',
      'DTEND:20250101T100000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART:20270601T090000Z',
      'DTEND:20270601T100000Z',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n')

    const busy = parseIcalBusyTimes(ics, { fromIso: '2027-01-01T00:00:00.000Z', toIso: '2027-12-31T23:59:59.000Z' })
    expect(busy).toEqual([{ start: '2027-06-01T09:00:00.000Z', end: '2027-06-01T10:00:00.000Z' }])
  })
})

describe('site-translations', () => {
  it('parses and normalizes site translations leniently', () => {
    const parsed = parseSiteTranslations({
      ' ES ': {
        siteName: ' Mi Sitio ',
        tagline: 'Hola mundo',
        seoTitle: 'Título SEO',
        seoDescription: 'Descripción SEO',
        taxonomies: { category: 'Categorías', empty: '   ' },
        terms: { 'category:news': 'Noticias' },
      },
      'bad locale!': { siteName: 'Ignored' },
      fr: { siteName: '   ' },
    })

    expect(parsed).toEqual({
      es: {
        siteName: 'Mi Sitio',
        tagline: 'Hola mundo',
        seoTitle: 'Título SEO',
        seoDescription: 'Descripción SEO',
        taxonomies: { category: 'Categorías' },
        terms: { 'category:news': 'Noticias' },
      },
    })
  })

  it('localizes site name, tagline, SEO defaults, taxonomies, and terms with clean fallbacks', () => {
    const site = {
      name: 'My Site',
      tagline: 'Hello world',
      locale: 'en',
      seo: { title: 'Default Title', description: 'Default Description' },
      translations: {
        es: {
          siteName: 'Mi Sitio',
          tagline: 'Hola mundo',
          seoTitle: 'Título por defecto',
          seoDescription: 'Descripción por defecto',
          taxonomies: { category: 'Categorías' },
          terms: { 'category:news': 'Noticias' },
        },
      },
    }

    expect(localizeSiteName(site, 'es')).toBe('Mi Sitio')
    expect(localizeSiteName(site, 'en')).toBe('My Site')
    expect(localizeSiteName(site, 'fr')).toBe('My Site')
    expect(localizeSiteTagline(site, 'es')).toBe('Hola mundo')
    expect(localizeSeoDefaults(site, 'es')).toEqual({ title: 'Título por defecto', description: 'Descripción por defecto' })
    expect(localizeSeoDefaults(site, 'en')).toEqual({ title: 'Default Title', description: 'Default Description' })
    expect(localizeTaxonomyName(site, 'category', 'Categories', 'es')).toBe('Categorías')
    expect(localizeTaxonomyName(site, 'tag', 'Tags', 'es')).toBe('Tags')
    expect(localizeTermName(site, 'category', 'news', 'News', 'es')).toBe('Noticias')
    expect(localizeTermName(site, 'category', 'updates', 'Updates', 'es')).toBe('Updates')
  })
})
