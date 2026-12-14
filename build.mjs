import { build } from 'esbuild'
import { mkdir, copyFile } from 'node:fs/promises'
await mkdir('dist/src', { recursive: true })
for (const file of [
  'orca-plugin.json',
  'LICENSE',
  'README.md',
  'src/panel.tsx',
  'src/model.ts',
  'src/form.tsx',
  'src/schedule.tsx',
])
  await copyFile(file, 'dist/' + file)
await build({
  entryPoints: ['src/worker.ts'],
  outfile: 'dist/worker.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'eof',
})
await copyFile('node_modules/@xmldom/xmldom/LICENSE', 'dist/XMLDOM-LICENSE')
await copyFile('dist/worker.mjs', 'worker.mjs')
