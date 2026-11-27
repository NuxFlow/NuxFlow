import { defineEventHandler } from 'h3'
import { getSignInCaptcha } from '../../../utils/sign-in-captcha'
import { enabledSocialProviders } from '../../../utils/better-auth'

// What the sign-in pages need before showing their form: the Turnstile site key (null when
// sign-in Turnstile is off — see sign-in-captcha.ts) and which social sign-in buttons work.
// Public: a site key and a provider list are public by design.
export default defineEventHandler(async (event) => {
  const [captcha, socialProviders] = await Promise.all([
    getSignInCaptcha(event).catch(() => null),
    enabledSocialProviders(event).catch(() => [] as Array<'google' | 'github'>),
  ])
  return { siteKey: captcha?.siteKey ?? null, socialProviders }
})
