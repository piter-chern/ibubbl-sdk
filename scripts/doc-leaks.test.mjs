// checkDocLeaks and scanText on hand-built trees: each pattern fails where it
// should and not on the look-alikes (entities, heading anchors), and an empty
// target group fails instead of passing vacuously.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { checkDocLeaks, PACKAGES, scanText } from './doc-leaks.mjs'

const dirs = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** A repo root holding `files` (path → content). */
function tree(files) {
  const dir = mkdtempSync(join(tmpdir(), 'doc-leaks-'))
  dirs.push(dir)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  return dir
}

/** A clean tree with every group populated. */
const clean = () => ({
  'README.md': '# SDK\n',
  ...Object.fromEntries(PACKAGES.flatMap((p) => [
    [`packages/${p}/README.md`, `# ${p}\nSee [errors](#10-errors).\n`],
    [`packages/${p}/dist/index.d.ts`, '/** A call. */\nexport type A = 1\n'],
  ])),
  'docs/mintlify/sdk-reference/index.mdx': '---\ntitle: "x"\n---\n\n- [@ibubbl/dialer](/sdk-reference/dialer/index)\n',
})

describe('scanText', () => {
  test.each([
    ['(Task #457)', 'an internal ticket number'],
    ['waits (#466/#476).', 'an internal ticket number'],
    ['one retry (#73).', 'an internal ticket number'],
    ['(backend migration 0203)', 'a database migration'],
    ['GET /embed/dialer/calls/{id}', 'an internal /embed/ route'],
    ['the Twilio SDK', 'the voice provider'],
    ['plan §6A', 'an internal plan section'],
    ["lib/embed-dialer-core.ts", 'an internal source file'],
    ["Ported from the dashboard", 'an internal porting note'],
    ['(origin/main 91bab12)', 'an internal commit reference'],
  ])('%s is a leak', (line, why) => {
    expect(scanText(line).map((h) => h.why)).toContain(why)
  })

  test.each([
    'see [Incoming calls](#6-incoming-calls)',
    'see [Errors](#10-errors)',
    'an entity &#123; here',
    'a hash#12 inside a word',
    'the embedded dialer',
    'call #1',
  ])('%s is not a leak', (line) => {
    expect(scanText(line)).toEqual([])
  })

  test('reports the line number', () => {
    expect(scanText('ok\nok\n(#457)')).toEqual([{ line: 3, why: 'an internal ticket number', match: '#457' }])
  })
})

describe('checkDocLeaks', () => {
  test('a clean tree passes and counts every file', () => {
    const { problems, scanned } = checkDocLeaks(tree(clean()))
    expect(problems).toEqual([])
    expect(scanned).toBe(1 + PACKAGES.length * 2 + 1)
  })

  test('a leak in a .d.ts fails with file and line', () => {
    const root = tree({ ...clean(), 'packages/protocol/dist/index.d.ts': '/** x\n *  (Task #457) */\n' })
    expect(checkDocLeaks(root).problems).toEqual(['packages/protocol/dist/index.d.ts:2: an internal ticket number ("#457")'])
  })

  test('.d.cts files are scanned too', () => {
    const root = tree({ ...clean(), 'packages/dialer/dist/index.d.cts': '/** /embed/dialer */\n' })
    expect(checkDocLeaks(root).problems).toEqual(['packages/dialer/dist/index.d.cts:1: an internal /embed/ route ("/embed/")'])
  })

  test('a missing build fails instead of passing on the READMEs alone', () => {
    const files = clean()
    delete files['packages/dialer-react/dist/index.d.ts']
    expect(checkDocLeaks(tree(files)).problems).toEqual(['dts: nothing to scan in packages/dialer-react/dist (run `npm run build` first)'])
  })

  test('a missing reference fails', () => {
    const files = clean()
    delete files['docs/mintlify/sdk-reference/index.mdx']
    expect(checkDocLeaks(tree(files), ['reference', 'readmes']).problems)
      .toEqual(['reference: nothing to scan in docs/mintlify/sdk-reference (run `npm run docs` first)'])
  })

  test('a protocol page or a link to one fails', () => {
    const root = tree({
      ...clean(),
      'docs/mintlify/sdk-reference/dialer-protocol/index.mdx': '---\ntitle: "p"\n---\n',
      'docs/mintlify/sdk-reference/dialer/x.mdx': '[`A`](/sdk-reference/dialer-protocol/type-aliases/A)\n',
    })
    expect(checkDocLeaks(root, ['reference']).problems.sort()).toEqual([
      'docs/mintlify/sdk-reference/dialer-protocol/index.mdx: a page of the internal @ibubbl/dialer-protocol package',
      'docs/mintlify/sdk-reference/dialer/x.mdx: links to an internal @ibubbl/dialer-protocol page',
    ])
  })

  test('only the named groups run; an unknown group fails', () => {
    const files = Object.fromEntries(Object.entries(clean()).filter(([path]) => !path.includes('/dist/')))
    expect(checkDocLeaks(tree(files), ['readmes']).problems).toEqual([])
    expect(checkDocLeaks(tree(files), ['nope']).problems).toEqual(['unknown group "nope" (known: dts, reference, readmes)'])
  })
})
