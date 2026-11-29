// npm run examples (last step): the browser examples never touch the API
// key. Their sources must not import @ibubbl/dialer-server, and their built
// bundles must not contain it (its browser stub or its code), the token
// route's backend path, or anything that reads the API key.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const FRONT_ENDS = ['examples/plain-js', 'examples/react']

/** Every file under `dir` (skipping node_modules). */
function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules') return []
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })
}

const FORBIDDEN_IN_SOURCE = [/@ibubbl\/dialer-server/, /IBUBBL_API_KEY/, /\bib_pk_/]
const FORBIDDEN_IN_BUNDLE = [
  /dialer-server is server-only/, // the package's browser stub
  /IbubblApiError/, // its code
  /\/v1\/dialer\/tokens/, // the API-key route: only the token server calls it
  /\/v1\/event-feed/,
  /IBUBBL_API_KEY/,
  /\bib_pk_/,
]

const problems = []
for (const app of FRONT_ENDS) {
  const dir = join(root, app)
  for (const file of files(join(dir, 'src'))) {
    const text = readFileSync(file, 'utf8')
    for (const re of FORBIDDEN_IN_SOURCE) if (re.test(text)) problems.push(`${relative(root, file)}: matches ${re}`)
  }
  let built
  try {
    built = files(join(dir, 'dist'))
  } catch {
    problems.push(`${app}/dist is missing: run the example's build first`)
    continue
  }
  for (const file of built.filter((f) => /\.(js|html|css)$/.test(f))) {
    const text = readFileSync(file, 'utf8')
    for (const re of FORBIDDEN_IN_BUNDLE) if (re.test(text)) problems.push(`${relative(root, file)}: matches ${re}`)
  }
}

if (problems.length) {
  console.error('A browser example reaches for server-only code or the API key:\n' + problems.map((p) => `  - ${p}`).join('\n'))
  process.exit(1)
}
console.log(`check-examples: ${FRONT_ENDS.join(', ')} carry no server-only code and no API key.`)
