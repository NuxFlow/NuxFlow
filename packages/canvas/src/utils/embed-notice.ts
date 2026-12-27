// What a visitor is told next to the button that loads someone else's player or map. UK PECR
// (and the EU's ePrivacy rules) want that said before the visitor presses it, since pressing
// it lets that website store things on their device. Posts say the same in the page's
// language (`embedNotice` in the app's public-text.ts).

export function embedNotice(name: string): string {
  return `Loads ${name}, which may store cookies on your device.`
}
