export default defineAppConfig({
  ui: {
    colors: {
      primary: 'indigo',
      neutral: 'zinc',
    },
    // A drop-down list is at least as wide as its box and grows to fit its options (up to
    // 24rem), so narrow selects no longer cut options off ("Memb…", "Mainte…", QA GAP-003/
    // 004/015/021). Descriptions wrap instead of being cut short.
    select: {
      slots: {
        content: 'min-w-(--reka-select-trigger-width) w-max max-w-[min(24rem,calc(100vw-2rem))]',
        itemDescription: 'whitespace-normal',
      },
    },
    selectMenu: {
      slots: {
        content: 'min-w-(--reka-combobox-trigger-width) w-max max-w-[min(24rem,calc(100vw-2rem))]',
        itemDescription: 'whitespace-normal',
      },
    },
  },
})
