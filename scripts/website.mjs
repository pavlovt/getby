// Generates the getby section of the website from docs/, README.md and CHANGELOG.md:
//
//   pnpm website <folder of pavlovt.github.io>
//
// It writes projects/getby/ there: a landing page with the banner of the README, a page per file in
// docs/, the markdown of each, and llms.txt and llms-full.txt. The header, with the site's navigation, is taken from the site's
// home page, and the layout from the site's docs.css, which every project's documentation shares. It
// fails if a link in what it wrote leads nowhere. It publishes nothing.
// Adapted from hino/scripts/website.mjs.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Marked } from 'marked'
import { createHighlighter } from 'shiki'
import { sections as indexSections, llmsFullTxt, llmsTxt, markdownOf, plain, TAGLINE } from './llms.mjs'

const GITHUB = 'https://github.com/pavlovt/getby'
const NPM = 'https://www.npmjs.com/package/getby.js'
const COVER = 'getby.png?v=2'
// A WebP copy of the README's banner: a ninth of the PNG's size, for a page that shows it first.
const BANNER = 'banner.webp?v=1'
const ORIGIN = 'https://pavlovt.github.io/'

const repo = fileURLToPath(new URL('../', import.meta.url))
if (!process.argv[2]) throw new Error('Usage: pnpm website <folder of pavlovt.github.io>')
const site = resolve(process.argv[2])
const home = readFileSync(join(site, 'index.html'), 'utf8')

const read = (file) => readFileSync(join(repo, file), 'utf8').replaceAll('\r\n', '\n')
const escapeHtml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')

const highlighter = await createHighlighter({
  themes: ['github-light', 'github-dark'],
  langs: ['ts', 'tsx', 'svelte', 'vue', 'powershell', 'json'],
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
    ? `<figure class="sample"><figcaption>${escapeHtml(file)}</figcaption>${html}</figure>\n`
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
        return `<a href="${escapeHtml(rewrite(href, page))}">${this.parser.parseInline(tokens)}</a>`
      },
    },
  })
  return marked
    .parse(markdown)
    .replaceAll('<table>', '<div class="table-scroll"><table>')
    .replaceAll('</table>', '</table></div>')
}

/** The site's header, seen from `depth` folders down, with getby current. */
function header(depth) {
  const found = /<header class="site-header">[\s\S]*?<\/header>/.exec(home)
  if (!found) throw new Error('no header in the home page of the site')
  const up = '../'.repeat(depth)
  const html = found[0]
    .replaceAll(' aria-current="page"', '')
    .replace(/href="(?![a-z]+:|#)([^"]*)"/g, (_, href) => `href="${up}${href.replace(/^\.\//, '')}"`)
  const current = `href="${up}projects/getby/"`
  if (!html.includes(current)) throw new Error('the home page navigation has no link to projects/getby/')
  return html.replace(current, `${current} aria-current="page"`)
}

// A docs page names its markdown copy and llms.txt, for AI tools. The index page's copy is README.md.
function aiLinks(path) {
  const page = /^projects\/getby\/docs\/(?:([\w-]+)\/)?$/.exec(path)
  if (!page) return ''
  return `
<link rel="alternate" type="text/markdown" href="${ORIGIN}projects/getby/docs/${page[1] ?? 'README'}.md">
<link rel="describedby" type="text/plain" href="${ORIGIN}projects/getby/llms.txt" title="llms.txt">`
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
<title>${escapeHtml(title)} · pavlovt</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${ORIGIN}${path}">${aiLinks(path)}
<meta property="og:type" content="website">
<meta property="og:site_name" content="pavlovt">
<meta property="og:title" content="${escapeHtml(title)} · pavlovt">
<meta property="og:description" content="${escapeHtml(description)}">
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
const sections = indexSections()
const pages = sections.flatMap((section) => section.pages)

function sidebar(current) {
  const up = current === 'README' ? '' : '../'
  const item = ({ title, name }) =>
    `<li><a href="${up}${name}/"${name === current ? ' aria-current="page"' : ''}>${escapeHtml(plain(title))}</a></li>`
  return sections
    .map(({ title, pages }) => `<p>${escapeHtml(title)}</p>\n<ul>\n${pages.map(item).join('\n')}\n</ul>`)
    .join('\n')
}

/**
 * The description of a page: the line about it in the index, then as many whole sentences of its first
 * paragraph as fit in the 155 characters that a search result shows. When that leaves it under 100
 * characters, the next sentence follows up to its last comma that fits, if that is 40 characters or more.
 */
function describe(about, text, limit = 155) {
  let description = about
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean)
  while (sentences.length && `${description} ${sentences[0]}`.length <= limit)
    description = `${description} ${sentences.shift()}`
  if (description.length >= 100 || !sentences.length) return description
  const cut = sentences[0].slice(0, limit - description.length - 2)
  const clause = cut.lastIndexOf(', ')
  return clause >= 40 ? `${description} ${cut.slice(0, clause)}.` : description
}

/** The first paragraph of a page as plain text: what follows the line about it in its description. */
function lead(markdown) {
  const paragraph = markdown
    .replace(/```[\s\S]*?```/g, '')
    .split(/\n\n+/)
    .map((block) => block.trim())
    .find((block) => block && !/^(#|[-*>|]|\d+\.|<|!\[)/.test(block))
  if (!paragraph) return ''
  return plain(paragraph.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_]/g, '')).replace(/\s+/g, ' ')
}

function docsPage(name) {
  const markdown = markdownOf(name)
  const title = plain(/^# (.+)$/m.exec(markdown)[1])
  const index = pages.findIndex((page) => page.name === name)
  const turn = (page, label) =>
    page ? `<a href="../${page.name}/">${label} ${escapeHtml(plain(page.title))}</a>` : '<span></span>'
  const turns =
    index < 0
      ? ''
      : `<nav class="turns">${turn(pages[index - 1], '←')}${turn(pages[index + 1], 'Next:')}</nav>`
  const isIndex = name === 'README'
  return document_(
    isIndex ? 3 : 4,
    isIndex ? 'getby documentation' : `${title} · getby`,
    isIndex
      ? `getby documentation. ${TAGLINE}`
      : describe(`getby, ${title}: ${pages[index].blurb}`, name === 'changelog' ? '' : lead(markdown)),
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
    isIndex ? 'projects/getby/docs/' : `projects/getby/docs/${name}/`,
  )
}

// What people ask before they choose, answered from the guides. Backticks mark code. The same text goes into
// the page and into its Schema.org FAQPage data, so the two cannot differ.
const FAQ = [
  {
    q: 'How is getby different from TanStack Query?',
    a: 'There are no query keys: the method and the URL are the key. There is no `useMutation`: call `api.post`, and the queries at that path load again. There is no provider in the browser: the client is a value that you import. TanStack Query has infinite queries and devtools; getby has no devtools, so if you need them, stay with it.',
    more: ['Coming from TanStack Query', 'docs/coming-from/#from-tanstack-query'],
  },
  {
    q: 'How is getby different from axios and ofetch?',
    a: "A call gives the parsed body, so `await api('/users')` is what `(await axios.get('/users')).data` is, and a status outside 200 to 299 throws. Unlike ofetch, nothing is retried unless you set `retry`. And there is a cache inside: identical calls that run together share one request.",
    more: ['Coming from ofetch or axios', 'docs/coming-from/#from-ofetch'],
  },
  {
    q: 'What happened to torioki?',
    a: 'getby is torioki under a new name. Version 0.32.0 is the first one called getby, and torioki gets no more versions. Install `getby.js` and import from `getby.js` instead.',
    more: ['What to change in an app', 'docs/coming-from/#from-torioki'],
  },
  {
    q: 'Is getby ready for production?',
    a: 'getby is new, before 1.0, and has had little use outside its own tests. It has no dependencies and is MIT licensed.',
    more: ['Limits', 'docs/limits/'],
  },
]

function faq() {
  const html = (text) =>
    text
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
  const plain = (text) => text.replaceAll('`', '')
  const data = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: FAQ.map(({ q, a }) => ({
      '@type': 'Question',
      name: plain(q),
      acceptedAnswer: { '@type': 'Answer', text: plain(a) },
    })),
  }
  return {
    section: `  <h2 id="questions">Questions</h2>\n${FAQ.map(
      ({ q, a, more }) =>
        `  <h3>${html(q)}</h3>\n  <p>${html(a)} See <a href="${more[1]}">${html(more[0])}</a>.</p>`,
    ).join('\n')}`,
    data: `<script type="application/ld+json">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`,
  }
}

function landing() {
  const questions = faq()
  const sample = (page, file) => {
    const found = new RegExp(
      `^\`\`\`(\\w+) (file=${file.replaceAll('.', '\\.')})\\n([\\s\\S]*?)^\`\`\``,
      'm',
    ).exec(read(`docs/${page}.md`))
    if (!found) throw new Error(`docs/${page}.md has no sample ${file}`)
    return highlight(found[3], `${found[1]} ${found[2]}`)
  }
  const calls = `const users = await api<User[]>('/users', { query: { page: 1 } }) // parsed, or it throws

await api.post('/users', { name: 'Ada' }) // and what was kept of /users is dropped

await api('/reports', { cache: { staleTime: 300_000 } }) // no request for five minutes
`
  return document_(
    2,
    'getby: fetch with a cache inside',
    TAGLINE,
    `<main class="wrap">
  <img src="${BANNER}" width="2400" height="800" alt="getby: fetch with a cache inside. Four calls in an editor: a read from the network, the same read from the cache, a write that drops it, and the read asked again." style="display: block; width: 100%; height: auto; margin-bottom: 2rem; border-radius: var(--radius); outline: 1px solid light-dark(rgb(0 0 0 / 0.08), rgb(255 255 255 / 0.16)); outline-offset: -1px;">
  <div class="hero">
    <div>
    <h1>getby</h1>
    <p class="lead"><strong>An HTTP client built on <code>fetch</code>, with a cache inside it.</strong> For the browser and the server. You ask for a URL and get the data. The cache needs no keys, and a write drops what it made old. No dependencies. MIT licensed. Before 1.0; these pages describe version ${JSON.parse(read('package.json')).version}.</p>
    <div class="actions">
      <a class="button" href="docs/">Documentation</a>
      <a class="button secondary" href="docs/getting-started/">Getting started</a>
      <a class="button secondary" href="${NPM}">npm</a>
      <a class="button secondary" href="${GITHUB}">Source on GitHub</a>
    </div>
    <p>A coding assistant should start at <a href="docs/for-agents/">getby for agents</a>.</p>
    </div>
    <img class="hero-cover" src="../../covers/${COVER}" width="300" height="450" alt="">
  </div>

  <h2>Install</h2>
${highlight('npm install getby.js\n', 'powershell')}
  <h2>Calls give data</h2>
  <p>JSON is parsed and a status outside 200 to 299 throws, so there is no <code>.json()</code> to call and no <code>ok</code> to check.</p>
${highlight(calls, 'ts')}
  <h2>Reactive in Svelte, React, Vue and Angular</h2>
  <p>A query follows the state that its URL is made of. Nothing is fetched until something reads it, and a write loads it again. In React it is <a href="docs/react/"><code>useQuery()</code></a>; in Vue <a href="docs/vue/"><code>query()</code></a> and in Angular <a href="docs/angular/"><code>query()</code></a>; in Svelte:</p>
${sample('svelte', 'todos.svelte.ts')}${sample('svelte', 'Todos.svelte')}
  <h2>What you get</h2>
  <ul class="features">
    <li><strong><a href="docs/cache/">A cache without keys:</a></strong> the method and the URL say what an answer is. Identical calls that run together share one request, and <code>ETag</code> is sent back.</li>
    <li><strong><a href="docs/invalidation/">Writes that drop what they made old:</a></strong> <code>PATCH /users/7</code> drops that user and the lists at <code>/users</code>.</li>
    <li><strong><a href="docs/server/">A rule for servers:</a></strong> a request with credentials is not cached until you say whose it is.</li>
    <li><strong><a href="docs/errors/">Errors you can read,</a></strong> with the parsed body, a time limit and retries when you ask for them.</li>
    <li><strong><a href="docs/stores/">Stores:</a></strong> memory, IndexedDB in the browser, Redis through Hino, or your own.</li>
    <li><strong><a href="docs/hino/">Works with Hino</a>, <a href="docs/openapi/">OpenAPI clients</a> and <a href="docs/re-runes/">re-runes:</a></strong> <code>api.fetch</code> fits any library that takes a <code>fetch</code>.</li>
  </ul>
  <p>getby is new. Read its <a href="docs/limits/">limits</a> before you rely on it.</p>
${questions.section}
</main>
${questions.data}`,
    'projects/getby/',
  )
}

const written = new Map()
function write(file, text) {
  const path = join(site, 'projects', 'getby', file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  written.set(path, text)
}

write('index.html', landing())
// The banner of the README, which the landing page shows.
copyFileSync(join(repo, 'docs/banner.webp'), join(site, 'projects', 'getby', 'banner.webp'))
write('docs/index.html', docsPage('README'))
write('docs/README.md', markdownOf('README'))
for (const { name } of pages) {
  write(`docs/${name}/index.html`, docsPage(name))
  write(`docs/${name}.md`, markdownOf(name))
}

// llms.txt and llms-full.txt, for AI assistants: the text of the package, and in llms.txt the size of the other.
const full = llmsFullTxt()
// The site's llms.txt says how large llms-full.txt is, as some tools cannot load all of it.
const size = (Buffer.byteLength(full) / 1e6).toFixed(2)
write('llms-full.txt', full)
write(
  'llms.txt',
  llmsTxt().replace(
    '\n## ',
    `\nEverything in one file: ${ORIGIN}projects/getby/llms-full.txt (${size} MB)\n\n## `,
  ),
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
console.log(`${written.size} files in ${join(site, 'projects', 'getby')}, no broken links`)
