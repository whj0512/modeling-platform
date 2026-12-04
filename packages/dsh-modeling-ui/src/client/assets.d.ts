/** Declares plugin-owned stylesheet text loaded by the client bundler. */
declare module '*.css?inline' {
  const css: string
  export { css as default }
}
