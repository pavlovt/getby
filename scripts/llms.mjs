// llms.txt and llms-full.txt: the documentation for a coding assistant.
//
//   node scripts/llms.mjs          writes docs/llms.txt and docs/llms-full.txt
//   node scripts/llms.mjs --check  fails if docs/llms.txt is not what would be written
//
// docs/llms.txt is committed; a test runs the check. docs/llms-full.txt is every page in one file.
// The build writes it, it is not committed, and it goes into the npm package with the rest of docs/.
// scripts/website.mjs uses the functions below for the site and its copies.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../', import.meta.url))
const read = (file) => readFileSync(join(repo, file), 'utf8').replaceAll('\r\n', '\n')

export const SITE_DOCS = 'https://pavlovt.github.io/projects/torioki/docs/'
export const TAGLINE =
  'An HTTP client built on fetch, for the browser and the server, with a cache inside it.'

export const plain = (markdown) => markdown.replaceAll('`', '')
// The changelog is beside docs/, and the pages are not: its links lose the folder.
export const markdownOf = (name) =>
  name === 'changelog'
    ? read('CHANGELOG.md').replace(/\]\(docs\/([\w-]+\.md)/g, ']($1')
    : read(`docs/${name}.md`)

/** The lists of docs/README.md: the order of everything that is made from the docs. */
export function sections() {
  const found = []
  for (const line of read('docs/README.md').split('\n')) {
    const section = /^## (.+)$/.exec(line)?.[1]
    if (section) found.push({ title: section, pages: [] })
    else if (line.startsWith('- [')) {
      const entry = /^- \[(.+?)\]\(([\w-]+)\.md\): (.+)$/.exec(line)
      if (!entry) throw new Error(`docs/README.md: not "- [Name](page.md): what it is for": ${line}`)
      found.at(-1).pages.push({ title: entry[1], name: entry[2], blurb: plain(entry[3]) })
    }
  }
  // The changelog is the repository's CHANGELOG.md, not a file in docs/.
  const reference = found.find(({ title }) => title === 'Reference')
  reference.pages.push({
    title: 'Changelog',
    name: 'changelog',
    blurb: 'what changed in each release, newest first.',
  })
  return found
}

/** The sections with the page for assistants first: where an assistant is to start. */
function forAssistants() {
  const found = sections()
  const first = found.findIndex((section) => section.pages.some((page) => page.name === 'for-agents'))
  return [...found.splice(first, 1), ...found]
}

const HEAD = `# torioki\n\n> ${TAGLINE}\n\n`

export function llmsTxt() {
  const list = ({ title, pages }) =>
    `## ${title}\n\n${pages.map((page) => `- [${plain(page.title)}](${SITE_DOCS}${page.name}.md): ${page.blurb}`).join('\n')}\n`
  return HEAD + forAssistants().map(list).join('\n')
}

// In the long file a link to another page is absolute, so that a page makes sense on its own: with an
// anchor to the page of the site, without one to the .md. Code is left as it is.
const absolute = (markdown, name) =>
  markdown
    .split(/(^```[\s\S]*?^```)/m)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(/\]\(([\w-]+)\.md(#[^)]*)?\)/g, (_, page, hash) =>
              hash ? `](${SITE_DOCS}${page}/${hash})` : `](${SITE_DOCS}${page}.md)`,
            )
            .replace(/\]\((#[^)\s]*)\)/g, `](${SITE_DOCS}${name}/$1)`),
    )
    .join('')

export function llmsFullTxt() {
  const pages = forAssistants().flatMap((section) => section.pages)
  const whole = ({ name }) =>
    `---\n\n${absolute(markdownOf(name), name).replace(/^(# .+)\n/, `$1\n\nURL: ${SITE_DOCS}${name}.md\n`)}`
  return HEAD + pages.map(whole).join('\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const committed = join(repo, 'docs/llms.txt')
  if (process.argv.includes('--check')) {
    if (read('docs/llms.txt') !== llmsTxt()) {
      console.error('docs/llms.txt is not what would be written. Run `node scripts/llms.mjs`.')
      process.exit(1)
    }
  } else {
    writeFileSync(committed, llmsTxt())
    writeFileSync(join(repo, 'docs/llms-full.txt'), llmsFullTxt())
  }
}
