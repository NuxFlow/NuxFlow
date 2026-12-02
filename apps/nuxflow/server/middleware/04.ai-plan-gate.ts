import { defineEventHandler, getRequestURL } from 'h3'
import { requirePlanFeature } from '../utils/hosting-plans'

export default defineEventHandler(async (event) => {
  if (!getRequestURL(event).pathname.startsWith('/api/v1/ai/')) return
  await requirePlanFeature(event, 'ai')
})
