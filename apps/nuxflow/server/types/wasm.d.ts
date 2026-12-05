// WebAssembly modules imported with `?module` (Nitro `experimental.wasm`, unwasm): the
// cloudflare-module preset bundles them as Worker modules, so they arrive compiled —
// Workers can't compile WebAssembly from bytes at runtime.
declare module '*.wasm?module' {
  const mod: WebAssembly.Module
  export default mod
}
