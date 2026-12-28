/**
 * What the package exports, read from its `.d.ts` files, and which of it has no doc comment. A reader of
 * declarations as `tsc` writes them, not of TypeScript: one declaration or member begins a line.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const DECLARATION = /^(?:export )?(?:declare )?(?:abstract )?(function|const|class|interface|type) ([\w$]+)/

function linesOf(file: string): string[] {
  return readFileSync(file, 'utf8').replaceAll('\r\n', '\n').split('\n')
}

const target = (from: string, path: string) => join(dirname(from), path.replace(/\.js$/, '.d.ts'))

/** Where `name`, as `file` exports it, is declared. */
function declarationOf(file: string, name: string): { file: string; name: string } | undefined {
  const lines = linesOf(file)
  if (lines.some((line) => DECLARATION.exec(line)?.[2] === name)) return { file, name }
  const text = lines.join('\n')
  for (const found of text.matchAll(/^(?:import|export) (?:type )?\{([^}]*)\} from ['"](\.[^'"]+)['"]/gm)) {
    for (const part of found[1]!.split(',')) {
      const [from, as = from] = part
        .replace(/^\s*type /, '')
        .trim()
        .split(' as ')
      if (as === name) return declarationOf(target(file, found[2]!), from!)
    }
  }
  for (const found of text.matchAll(/^export \* from ['"](\.[^'"]+)['"]/gm)) {
    const declared = declarationOf(target(file, found[1]!), name)
    if (declared) return declared
  }
  return undefined
}

/** The names a file exports. */
export function exportsOf(file: string): string[] {
  const text = linesOf(file).join('\n')
  const names = new Set<string>()
  for (const found of text.matchAll(
    /^export (?:declare )?(?:abstract )?(?:function|const|class|interface|type) ([\w$]+)/gm,
  )) {
    names.add(found[1]!)
  }
  for (const found of text.matchAll(/^export (?:type )?\{([^}]*)\}/gm)) {
    for (const part of found[1]!.split(',')) {
      const name = part
        .replace(/^\s*type /, '')
        .trim()
        .split(' as ')
        .at(-1)!
      if (name) names.add(name)
    }
  }
  for (const found of text.matchAll(/^export \* from ['"](\.[^'"]+)['"]/gm)) {
    for (const name of exportsOf(target(file, found[1]!))) names.add(name)
  }
  return [...names]
}

const documented = (lines: readonly string[], at: number) => lines[at - 1]?.trim().endsWith('*/') ?? false

/** The declaration of an export, and each member of it, that has no doc comment. */
export function bare(entry: string, exported: string): string[] {
  const declared = declarationOf(entry, exported)
  if (!declared) return [`${exported}: not found`]
  const lines = linesOf(declared.file)
  const where = declared.file.split(/[\\/]/).at(-1)
  const missing: string[] = []
  const first = lines.findIndex((line) => DECLARATION.exec(line)?.[2] === declared.name)
  if (!documented(lines, first)) missing.push(`${where}: ${declared.name}`)
  if (!/^(export )?(declare )?(abstract )?(interface|class|type) /.test(lines[first]!)) return missing
  // A type that takes another apart, as with `infer`, has patterns and no members of its own.
  if (/^(export )?type /.test(lines[first]!) && `${lines[first]} ${lines[first + 1]}`.includes(' infer '))
    return missing
  // The members: what begins a line one step inside the braces of the declaration.
  let depth = 0
  const seen = new Set<string>()
  let comment = false
  for (let at = first; at < lines.length; at++) {
    const line = lines[at]!
    const trimmed = line.trim()
    if (trimmed.startsWith('/*')) comment = true
    if (comment) {
      if (trimmed.endsWith('*/')) comment = false
      continue
    }
    const member = depth === 1 ? /^ {4}(?:readonly )?([\w$]+|'[^']*'|"[^"]*")\??[:(<]/.exec(line) : null
    if (member) {
      // Of overloads, the first carries the comment.
      const name = member[1]!
      if (!seen.has(name) && !documented(lines, at) && name !== 'constructor') {
        missing.push(`${where}: ${declared.name}.${name}`)
      }
      seen.add(name)
    }
    const code = trimmed.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '')
    for (const char of code) depth += char === '{' ? 1 : char === '}' ? -1 : 0
    // The declaration ends where its braces do, or with its line when it has none.
    if (depth === 0 && (code.endsWith(';') || code.endsWith('}'))) break
  }
  return missing
}
