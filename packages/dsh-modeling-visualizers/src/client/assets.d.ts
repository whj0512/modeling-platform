/** Resolves inline, plugin-scoped CSS during the Client build. */
declare module '*.css?inline' {
  const css: string
  export { css as default }
}
