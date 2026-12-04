// npm run check:doc-leaks [-- --only reference,readmes]: the public
// documentation (built .d.ts files, the generated reference, the READMEs)
// carries no internal ticket, plan, migration, route or provider name. Needs
// `npm run build` (dts) and `npm run docs` (reference) first; see doc-leaks.mjs.
import { checkDocLeaks } from './doc-leaks.mjs'

const root = new URL('..', import.meta.url).pathname
const at = process.argv.indexOf('--only')
const only = at === -1 ? undefined : (process.argv[at + 1] ?? '').split(',').filter(Boolean)

const { problems, scanned } = checkDocLeaks(root, only)
if (problems.length) {
  console.error('check:doc-leaks:\n' + problems.map((p) => `  - ${p}`).join('\n'))
  process.exit(1)
}
console.log(`check:doc-leaks: ${scanned} files clean`)
