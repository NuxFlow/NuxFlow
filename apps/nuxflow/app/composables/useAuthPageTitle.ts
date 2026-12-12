import type { Ref } from 'vue'

/**
 * The tab title for the sign-in pages (QA BUG-002: they had none). On a site's own domain the
 * app's title template adds the site name; on the accounts origin there's no site, so the
 * site being signed in to (`?site=`) is named here instead.
 */
export function useAuthPageTitle(title: string, siteName?: Ref<string | null | undefined>) {
  useHead({ title: computed(() => (siteName?.value ? `${title} | ${siteName.value}` : title)) })
}
