// Generates the torioki section of the website from docs/, README.md and CHANGELOG.md:
//
//   pnpm website <folder of pavlovt.github.io>
//
// It writes projects/torioki/ there: a landing page with the banner of the README, a page per file in
// docs/, the markdown of each, and llms.txt and llms-full.txt. The header, with the site's navigation, is taken from the site's
// home page, and the layout from the site's docs.css, which every project's documentation shares. It
// fails if a link in what it wrote leads nowhere. It publishes nothing.
// Adapted from hino/scripts/website.mjs.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Marked } from 'marked'
import { createHighlighter } from 'shiki'

const GITHUB = 'https://github.com/pavlovt/torioki'
const NPM = 'https://www.npmjs.com/package/torioki'
const COVER = 'torioki.png?v=1'
const BANNER = 'banner.png?v=1'
const ORIGIN = 'https://pavlovt.github.io/'
const SITE_DOCS = `${ORIGIN}projects/torioki/docs/`
const TAGLINE =
  'An HTTP client built on fetch, for the browser and the server, with a cache inside it: parsed answers, no query keys, and a query() for Svelte 5.'

const repo = fileURLToPath(new URL('../', import.meta.url))
if (!process.argv[2]) throw new Error('Usage: pnpm website <folder of pavlovt.github.io>')
const site = resolve(process.argv[2])
const home = readFileSync(join(site, 'index.html'), 'utf8')

const read = (file) => readFileSync(join(repo, file), 'utf8').replaceAll('\r\n', '\n')
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
const plain = (markdown) => markdown.replaceAll('`', '')

const highlighter = await createHighlighter({
  themes: ['github-light', 'github-dark'],
  langs: ['ts', 'svelte', 'powershell'],
})

function highlight(code, info) {
  const [language] = info.split(' ')
  const file = /\bfile=(\S+)/.exec(info)?.[1]
  const html = highlighter.codeToHtml(code.replace(/\n$/, ''), {
    lang: language || 'text',
    themes: { light: 'github-light', dark: 'github-dark' },
    defaultColor: 'light-dark()',
  })
  return file
    ? `<figure class="sample"><figcaption>${escape(file)}</figcaption>${html}</figure>\n`
    : `${html}\n`
}

/** The ids that GitHub gives headings, so that links work in both places. */
const anchor = (title) =>
  title
    .toLowerCase()
    .replace(/[^\w\- ]/g, '')
    .replaceAll(' ', '-')

/** Where a link written in a docs page leads on the site, seen from that page. */
function rewrite(href, page) {
  const found = /^([\w-]+)\.md(#.*)?$/i.exec(href)
  if (!found) return href
  const [, name, hash = ''] = found
  return `${page === 'README' ? '' : '../'}${name === 'README' ? '' : `${name}/`}${hash}` || './'
}

function render(markdown, page) {
  const ids = new Set()
  const marked = new Marked({
    renderer: {
      code: ({ text, lang }) => highlight(`${text}\n`, lang ?? ''),
      heading({ tokens, depth, text }) {
        const id = anchor(text)
        if (ids.has(id)) throw new Error(`${page}: two headings make the id "${id}"`)
        ids.add(id)
        return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`
      },
      link({ href, tokens }) {
        return `<a href="${escape(rewrite(href, page))}">${this.parser.parseInline(tokens)}</a>`
      },
    },
  })
  return marked
    .parse(markdown)
    .replaceAll('<table>', '<div class="table-scroll"><table>')
    .replaceAll('</table>', '</table></div>')
}

/** The site's header, seen from `depth` folders down, with torioki current. */
function header(depth) {
  const found = /<header class="site-header">[\s\S]*?<\/header>/.exec(home)
  if (!found) throw new Error('no header in the home page of the site')
  const up = '../'.repeat(depth)
  const html = found[0]
    .replaceAll(' aria-current="page"', '')
    .replace(/href="(?![a-z]+:|#)([^"]*)"/g, (_, href) => `href="${up}${href.replace(/^\.\//, '')}"`)
  const current = `href="${up}projects/torioki/"`
  if (!html.includes(current))
    throw new Error('the home page navigation has no link to projects/torioki/')
  return html.replace(current, `${current} aria-current="page"`)
}

function document_(depth, title, description, body, path) {
  const up = '../'.repeat(depth)
  const style = /href="(style\.css[^"]*)"/.exec(home)?.[1] ?? 'style.css'
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<script>try { document.querySelector('meta[name="color-scheme"]').content = localStorage.getItem('color-scheme') ?? 'light dark'; } catch {}</script>
<title>${escape(title)} · pavlovt</title>
<meta name="description" content="${escape(description)}">
<link rel="canonical" href="${ORIGIN}${path}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="pavlovt">
<meta property="og:title" content="${escape(title)} · pavlovt">
<meta property="og:description" content="${escape(description)}">
<meta property="og:url" content="${ORIGIN}${path}">
<meta property="og:image" content="${ORIGIN}covers/${COVER}">
<meta name="twitter:card" content="summary">
<link rel="stylesheet" href="${up}${style}">
<link rel="stylesheet" href="${up}docs.css">
<script src="${up}theme.js" defer></script>
</head>
<body>
${header(depth)}

${body}

<footer class="site-footer">
  <div class="wrap"><a href="${up}">← All projects</a></div>
</footer>
</body>
</html>
`
}

// The sidebar is the index of docs/: its sections, and the pages of each with a line about them.
const sections = []
for (const line of read('docs/README.md').split('\n')) {
  const section = /^## (.+)$/.exec(line)?.[1]
  const entry = /^- \[(.+?)\]\(([\w-]+)\.md\): (.+)$/.exec(line)
  if (section) sections.push({ title: section, pages: [] })
  else if (entry) sections.at(-1).pages.push({ title: entry[1], name: entry[2], blurb: plain(entry[3]) })
}
// The changelog is the repository's CHANGELOG.md, not a file in docs/.
sections
  .find(({ title }) => title === 'Reference')
  .pages.push({ title: 'Changelog', name: 'changelog', blurb: 'what changed in each release, newest first.' })
const pages = sections.flatMap((section) => section.pages)
const markdownOf = (name) => read(name === 'changelog' ? 'CHANGELOG.md' : `docs/${name}.md`)

function sidebar(current) {
  const up = current === 'README' ? '' : '../'
  const item = ({ title, name }) =>
    `<li><a href="${up}${name}/"${name === current ? ' aria-current="page"' : ''}>${escape(plain(title))}</a></li>`
  return sections
    .map(({ title, pages }) => `<p>${escape(title)}</p>\n<ul>\n${pages.map(item).join('\n')}\n</ul>`)
    .join('\n')
}

function docsPage(name) {
  const markdown = markdownOf(name)
  const title = plain(/^# (.+)$/m.exec(markdown)[1])
  const index = pages.findIndex((page) => page.name === name)
  const turn = (page, label) =>
    page ? `<a href="../${page.name}/">${label} ${escape(plain(page.title))}</a>` : '<span></span>'
  const turns =
    index < 0
      ? ''
      : `<nav class="turns">${turn(pages[index - 1], '←')}${turn(pages[index + 1], 'Next:')}</nav>`
  const isIndex = name === 'README'
  return document_(
    isIndex ? 3 : 4,
    isIndex ? 'torioki documentation' : `${title} · torioki`,
    isIndex ? `torioki documentation. ${TAGLINE}` : `torioki, ${title}: ${pages[index].blurb}`,
    `<div class="wrap docs">
<details class="docs-menu">
<summary>Documentation pages</summary>
${sidebar(name)}
</details>
<nav class="docs-side" aria-label="Documentation">
${sidebar(name)}
</nav>
<main>
${render(markdown, name)}${turns}
</main>
</div>`,
    isIndex ? 'projects/torioki/docs/' : `projects/torioki/docs/${name}/`,
  )
}

function landing() {
  const sample = (page, file) => {
    const found = new RegExp(`^\`\`\`(\\w+) (file=${file.replaceAll('.', '\\.')})\\n([\\s\\S]*?)^\`\`\``, 'm').exec(
      read(`docs/${page}.md`),
    )
    if (!found) throw new Error(`docs/${page}.md has no sample ${file}`)
    return highlight(found[3], `${found[1]} ${found[2]}`)
  }
  const calls = `const users = await api<User[]>('/users', { query: { page: 1 } }) // parsed, or it throws

await api.post('/users', { name: 'Ada' }) // and what was kept of /users is dropped

await api('/reports', { cache: { staleTime: 300_000 } }) // no request for five minutes
`
  return document_(
    2,
    'torioki: fetch with a cache inside',
    TAGLINE,
    `<main class="wrap">
  <img src="${BANNER}" width="2400" height="800" alt="torioki: fetch with a cache inside. Four calls in an editor: a read from the network, the same read from the cache, a write that drops it, and the read asked again." style="display: block; width: 100%; height: auto; margin-bottom: 2rem; border-radius: var(--radius); outline: 1px solid light-dark(rgb(0 0 0 / 0.08), rgb(255 255 255 / 0.16)); outline-offset: -1px;">
  <div class="hero">
    <div>
    <h1>torioki</h1>
    <p class="lead"><strong>An HTTP client built on <code>fetch</code>, with a cache inside it.</strong> For the browser and the server. You ask for a URL and get the data. The cache needs no keys, and a write drops what it made old. No dependencies. MIT licensed. Before 1.0; these pages describe version ${JSON.parse(read('package.json')).version}.</p>
    <p>"Torioki" (<span lang="ja">取り置き</span>) is Japanese for something taken off the shelf and held for you.</p>
    <div class="actions">
      <a class="button" href="docs/">Documentation</a>
      <a class="button secondary" href="docs/getting-started/">Getting started</a>
      <a class="button secondary" href="${NPM}">npm</a>
      <a class="button secondary" href="${GITHUB}">Source on GitHub</a>
    </div>
    </div>
    <img class="hero-cover" src="../../covers/${COVER}" width="300" height="450" alt="">
  </div>

  <h2>Install</h2>
${highlight('npm install torioki\n', 'powershell')}
  <h2>Calls give data</h2>
  <p>JSON is parsed and a status outside 200 to 299 throws, so there is no <code>.json()</code> to call and no <code>ok</code> to check.</p>
${highlight(calls, 'ts')}
  <h2>Reactive in Svelte</h2>
  <p>A query follows the state that its URL is made of. Nothing is fetched until something reads it, and a write loads it again.</p>
${sample('svelte', 'todos.svelte.ts')}${sample('svelte', 'Todos.svelte')}
  <h2>What you get</h2>
  <ul class="features">
    <li><strong><a href="docs/cache/">A cache without keys:</a></strong> the method and the URL say what an answer is. Identical calls that run together share one request, and <code>ETag</code> is sent back.</li>
    <li><strong><a href="docs/invalidation/">Writes that drop what they made old:</a></strong> <code>PATCH /users/7</code> drops that user and the lists at <code>/users</code>.</li>
    <li><strong><a href="docs/server/">A rule for servers:</a></strong> a request with credentials is not cached until you say whose it is.</li>
    <li><strong><a href="docs/errors/">Errors you can read,</a></strong> with the parsed body, a time limit and retries when you ask for them.</li>
    <li><strong><a href="docs/stores/">Stores:</a></strong> memory, Redis through Hino, or your own.</li>
    <li><strong><a href="docs/hino/">Works with Hino</a> and <a href="docs/re-runes/">re-runes:</a></strong> <code>api.fetch</code> fits any library that takes a <code>fetch</code>.</li>
  </ul>
  <p>torioki is new. Read its <a href="docs/limits/">limits</a> before you rely on it.</p>
</main>`,
    'projects/torioki/',
  )
}

const written = new Map()
function write(file, text) {
  const path = join(site, 'projects', 'torioki', file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  written.set(path, text)
}

write('index.html', landing())
// The banner of the README, which the landing page shows.
copyFileSync(join(repo, 'docs/banner.png'), join(site, 'projects', 'torioki', 'banner.png'))
write('docs/index.html', docsPage('README'))
write('docs/README.md', markdownOf('README'))
for (const { name } of pages) {
  write(`docs/${name}/index.html`, docsPage(name))
  write(`docs/${name}.md`, markdownOf(name))
}

// llms.txt and llms-full.txt, for AI assistants. In the long file a link to another page is absolute,
// so that a page makes sense on its own: with an anchor to the page of the site, without one to the .md.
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
const LLMS_HEAD = `# torioki\n\n> ${TAGLINE}\n\n`
const list = ({ title, pages }) =>
  `## ${title}\n\n${pages.map((page) => `- [${plain(page.title)}](${SITE_DOCS}${page.name}.md): ${page.blurb}`).join('\n')}\n`
write('llms.txt', LLMS_HEAD + sections.map(list).join('\n'))
write(
  'llms-full.txt',
  LLMS_HEAD +
    pages
      .map(
        ({ name }) =>
          `---\n\n${absolute(markdownOf(name), name).replace(/^(# .+)\n/, `$1\n\nURL: ${SITE_DOCS}${name}.md\n`)}`,
      )
      .join('\n'),
)

// Every link and image that stays on the site must lead somewhere.
const broken = []
for (const [file, text] of written) {
  if (file.endsWith('.html')) {
    for (const [, target] of text.replace(/<pre[\s\S]*?<\/pre>/g, '').matchAll(/(?:href|src)="([^"]*)"/g)) {
      if (/^([a-z]+:|\/\/)/.test(target)) continue
      const [path, hash] = target.split('#')
      let found = path ? resolve(dirname(file), path.split('?')[0]) : file
      if (path.endsWith('/') || path === '.') found = join(found, 'index.html')
      if (!existsSync(found)) broken.push(`${file}: ${target}`)
      else if (hash && !readFileSync(found, 'utf8').includes(`id="${hash}"`))
        broken.push(`${file}: no #${hash} in ${target}`)
    }
  } else {
    for (const [, target] of text.replace(/^```[\s\S]*?^```/gm, '').matchAll(/\]\(([^)\s]+)\)/g)) {
      const [url] = target.split('#')
      const local = url.startsWith(`${ORIGIN}projects/`)
        ? join(site, url.slice(ORIGIN.length), url.endsWith('/') ? 'index.html' : '')
        : /^[\w-]+\.md$/.test(url)
          ? join(dirname(file), url)
          : undefined
      if (local && !existsSync(local)) broken.push(`${file}: ${target}`)
    }
  }
}
if (broken.length) throw new Error(`broken links:\n${broken.join('\n')}`)
const sitemap = readFileSync(join(site, 'sitemap.xml'), 'utf8')
const unlisted = [...written.keys()]
  .filter((file) => file.endsWith('index.html'))
  .map((file) => `${ORIGIN}${relative(site, dirname(file)).replaceAll('\\', '/')}/`)
  .filter((url) => !sitemap.includes(`<loc>${url}</loc>`))
if (unlisted.length) console.warn(`not in sitemap.xml of the site:\n${unlisted.join('\n')}`)
console.log(`${written.size} files in ${join(site, 'projects', 'torioki')}, no broken links`)
