import { describe, it, expect } from 'vitest'
import {
  BLOCK_ANCHOR_PROP,
  BLOCK_HIDE_DESKTOP_PROP,
  BLOCK_HIDE_MOBILE_PROP,
  BLOCK_HIDE_TABLET_PROP,
  blockVisibilityClasses,
  columnTemplateFor,
  hiddenDeviceLabels,
  toComponentProps,
} from '../../../../packages/canvas/src/utils/block-props'

describe('Canvas layout options helpers', () => {
  it('blockVisibilityClasses returns Tailwind breakpoint hide classes', () => {
    expect(blockVisibilityClasses(null)).toEqual([])
    expect(blockVisibilityClasses({})).toEqual([])
    expect(blockVisibilityClasses({ [BLOCK_HIDE_MOBILE_PROP]: true })).toEqual(['max-md:hidden'])
    expect(blockVisibilityClasses({
      [BLOCK_HIDE_MOBILE_PROP]: true,
      [BLOCK_HIDE_TABLET_PROP]: true,
      [BLOCK_HIDE_DESKTOP_PROP]: true,
    })).toEqual(['max-md:hidden', 'md:max-lg:hidden', 'lg:hidden'])
  })

  it('hiddenDeviceLabels lists hidden device names for editor badges', () => {
    expect(hiddenDeviceLabels({})).toEqual([])
    expect(hiddenDeviceLabels({ [BLOCK_HIDE_MOBILE_PROP]: true, [BLOCK_HIDE_DESKTOP_PROP]: true })).toEqual(['mobile', 'desktop'])
  })

  it('toComponentProps strips internal visibility flags and maps anchor to id', () => {
    const out = toComponentProps({
      headline: 'Hi',
      [BLOCK_ANCHOR_PROP]: 'Hero Section',
      [BLOCK_HIDE_MOBILE_PROP]: true,
      [BLOCK_HIDE_TABLET_PROP]: false,
      [BLOCK_HIDE_DESKTOP_PROP]: true,
    })
    expect(out).toEqual({ headline: 'Hi', id: 'hero-section' })
  })

  it('columnTemplateFor resolves 2-column and 3-column presets and falls back safely', () => {
    expect(columnTemplateFor('2', 'equal')).toBeUndefined()
    expect(columnTemplateFor('2', '2-1')).toBe('2fr 1fr')
    expect(columnTemplateFor('2', '1-2')).toBe('1fr 2fr')
    expect(columnTemplateFor('2', '3-1')).toBe('3fr 1fr')
    expect(columnTemplateFor('2', '1-3')).toBe('1fr 3fr')
    expect(columnTemplateFor('2', '3-2')).toBe('3fr 2fr')
    expect(columnTemplateFor('2', '2-3')).toBe('2fr 3fr')

    expect(columnTemplateFor('3', '2-1-1')).toBe('2fr 1fr 1fr')
    expect(columnTemplateFor('3', '1-2-1')).toBe('1fr 2fr 1fr')
    expect(columnTemplateFor('3', '1-1-2')).toBe('1fr 1fr 2fr')
    // Mismatched preset after changing column count falls back to equal
    expect(columnTemplateFor('3', '2-1')).toBeUndefined()
    expect(columnTemplateFor('4', '2-1')).toBeUndefined()
  })
})
