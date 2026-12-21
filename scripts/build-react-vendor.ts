/**
 * Build the browser ESM React runtime served by flowx-client-modules under
 * /flowx/vendor/react.js.  React, React DOM and the JSX runtimes are bundled
 * into one module so every view plugin shares exactly one React instance.
 * The generated file is committed; rerun this script after changing the
 * react / react-dom versions in package.json.
 */
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('..', import.meta.url))
const outdir = join(root, 'packages/client-modules/vendor')
mkdirSync(outdir, { recursive: true })

for (const obsolete of [
  'react-dom-client.js',
  'react-jsx-runtime.js',
  'react-jsx-dev-runtime.js',
]) {
  rmSync(join(outdir, obsolete), { force: true })
}

const reactModules: Array<[variable: string, specifier: string]> = [
  ['React', 'react'],
  ['ReactDOM', 'react-dom'],
  ['ReactDOMClient', 'react-dom/client'],
  ['JsxRuntime', 'react/jsx-runtime'],
  ['JsxDevRuntime', 'react/jsx-dev-runtime'],
]

const imported = new Map<string, Record<string, unknown>>()
for (const [variable, specifier] of reactModules) {
  imported.set(variable, (await import(specifier)) as Record<string, unknown>)
}

// esbuild cannot infer named exports of CommonJS packages from `export *`, so
// emit explicit re-exports.  All specifiers share this one browser module, so
// first-wins deduplication (React before React DOM before JSX runtime) is fine.
const names = new Map<string, string>()
for (const [variable, specifier] of reactModules) {
  const mod = imported.get(variable)!
  for (const name of Object.keys(mod)) {
    if (name === 'default' || name === 'module.exports' || name.startsWith('__')) continue
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) continue
    if (!names.has(name)) names.set(name, `${variable}.${name}`)
  }
}

const entry = [
  ...reactModules.map(([variable, specifier]) => `import * as ${variable} from ${JSON.stringify(specifier)}`),
  ...Array.from(names, ([name, expression]) => `export const ${name} = ${expression}`),
  'export default React',
  '',
].join('\n')

await build({
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  legalComments: 'none',
  banner: {
    js: '/*! React, ReactDOM and the JSX runtime, bundled for flowx. React is MIT licensed. */',
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
  stdin: {
    contents: entry,
    resolveDir: root,
    sourcefile: 'react-vendor.entry.js',
    loader: 'js',
  },
  outfile: join(outdir, 'react.js'),
})

console.log(`wrote shared React vendor bundle to ${join(outdir, 'react.js')}`)
