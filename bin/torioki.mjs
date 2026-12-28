#!/usr/bin/env node
// The `torioki` command: `torioki paths <document> -o <file>`. What it does is in src/command.ts;
// this gives it the files, the network and the terminal.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { run } from '../dist/command.js'

process.exitCode = await run(process.argv.slice(2), {
  read: (path) =>
    readFile(path, 'utf8').catch((error) => (error.code === 'ENOENT' ? undefined : Promise.reject(error))),
  write: async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  },
  fetch: (url, init) => fetch(url, init),
  print: (text) => process.stdout.write(text.endsWith('\n') ? text : `${text}\n`),
  note: (text) => process.stderr.write(`${text}\n`),
})
