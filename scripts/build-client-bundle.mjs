/** Emit a Harness-compatible browser factory from one plugin package. */
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const packageRoot = process.cwd()
const manifest = JSON.parse(await readFile(resolve(packageRoot, 'package.json'), 'utf8'))
const client = manifest.dsh?.client
if (!client || !Array.isArray(client.inject)) throw new Error('Missing dsh.client.inject')

// The offline loader serves only client.js. Embed the complete force simulation, including d3.
const define = { 'process.env.NODE_ENV': '"production"' }
if (manifest.name === '@modeling/dsh-modeling-visualizers') {
  const worker = await build({
    absWorkingDir: packageRoot,
    entryPoints: ['src/client/graph-g6/layout-worker.ts'],
    bundle: true, platform: 'browser', format: 'iife', target: 'es2024', minify: true, write: false,
  })
  define.__MODELING_GRAPH_WORKER__ = JSON.stringify(worker.outputFiles[0].text)
}

const output = await build({
  absWorkingDir: packageRoot,
  entryPoints: ['src/client/index.ts'],
  outfile: 'lib/client.js',
  bundle: true,
  minifySyntax: manifest.name === '@modeling/dsh-modeling-visualizers',
  minifyWhitespace: manifest.name === '@modeling/dsh-modeling-visualizers',
  platform: 'browser',
  format: 'cjs',
  jsx: 'automatic',
  target: 'es2024',
  external: [
    'react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-ui-primitives', ...client.inject,
  ],
  define,
  write: false,
  plugins: [{
    name: 'inline-plugin-css',
    setup(builder) {
      builder.onResolve({ filter: /\.css\?inline$/ }, async args => {
        const cssPath = args.path.slice(0, -'?inline'.length)
        const resolved = await builder.resolve(cssPath, { resolveDir: args.resolveDir, kind: args.kind })
        return { path: resolved.path, errors: resolved.errors, namespace: 'plugin-css' }
      })
      builder.onLoad({ filter: /.*/, namespace: 'plugin-css' }, async args => ({
        contents: await readFile(args.path, 'utf8'),
        loader: 'text',
      }))
    },
  }],
})
const artifact = output.outputFiles[0]
if (!artifact || output.outputFiles.length !== 1) throw new Error('Expected one lazy Client artifact')

await writeFile(artifact.path, [
  `window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory(require) {`,
  '  const module = { exports: {} }',
  artifact.text.trimEnd(),
  '  return module.exports',
  '} })',
  '',
].join('\n'))
