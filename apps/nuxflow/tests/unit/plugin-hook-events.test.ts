import { describe, it, expect } from 'vitest'
import {
  describePermission,
  isPluginHookEvent,
  PLUGIN_HOOK_EVENTS,
  validatePermission,
} from '../../shared/lib/plugin-permissions'

describe('PLUGIN_HOOK_EVENTS — expanded lifecycle events', () => {
  const newEvents = [
    'order.paid',
    'booking.created',
    'member.registered',
    'mailing_list.subscribed',
    'media.uploaded',
    'comment.approved',
  ] as const

  it('recognizes and validates all six new hook permissions', () => {
    for (const ev of newEvents) {
      expect(isPluginHookEvent(ev)).toBe(true)
      expect(PLUGIN_HOOK_EVENTS[ev]).toBeTruthy()
      expect(validatePermission(`hook:${ev}`)).toBeNull()
    }
  })

  it('classifies personal-data hooks as high risk and media/comment approval as low risk', () => {
    expect(describePermission('hook:order.paid').risk).toBe('high')
    expect(describePermission('hook:booking.created').risk).toBe('high')
    expect(describePermission('hook:booking.cancelled').risk).toBe('high')
    expect(isPluginHookEvent('booking.cancelled')).toBe(true)
    expect(describePermission('hook:member.registered').risk).toBe('high')
    expect(describePermission('hook:mailing_list.subscribed').risk).toBe('high')
    expect(describePermission('hook:media.uploaded').risk).toBe('low')
    expect(describePermission('hook:comment.approved').risk).toBe('low')
  })
})
