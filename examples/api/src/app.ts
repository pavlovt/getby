/**
 * The API of the examples: a list of todos for each visitor, one todo, writes, a sign-in with a
 * cookie, and a stream of events that says when the list changed. It is kept in memory. The todo
 * routes are also tools for an AI agent, at `/api/mcp`. The routes that call a model are those of
 * `examples/ai/server`.
 */
import {
  type AppOptions,
  Controller,
  createApp,
  EventLogs,
  Get,
  HttpCode,
  Injectable,
  type Input,
  inject,
  NotFoundException,
  Patch,
  Post,
  Public,
  Sse,
} from 'hinojs'
import { auth, SignedIn } from 'hinojs/auth'
import { mcp, Tool } from 'hinojs/mcp'
import { ApiResponse } from 'hinojs/openapi'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { ModelController } from '../../ai/server/chat.ts'
import { Caller } from './caller.js'

export interface Todo {
  id: number
  title: string
  done: boolean
}

export { Caller }

@Injectable()
export class Sessions {
  private names = new Map<string, string>()

  start(name: string): string {
    const id = crypto.randomUUID()
    this.names.set(id, name)
    return id
  }

  find(id: string | undefined): string | undefined {
    return id === undefined ? undefined : this.names.get(id)
  }

  end(id: string | undefined): void {
    if (id !== undefined) this.names.delete(id)
  }
}

@Injectable()
export class Lists {
  private lists = new Map<string, Todo[]>()
  readonly changes = new EventLogs<{ changed: true; write?: string }>({ size: 20 })

  of(user: string): Todo[] {
    let list = this.lists.get(user)
    if (!list) {
      list = [
        { id: 1, title: 'Read the guide', done: true },
        { id: 2, title: 'Try the cache', done: false },
      ]
      this.lists.set(user, list)
    }
    return list
  }

  /** `write` is the id that the client gave the write, which its page knows again in the event. */
  changed(user: string, write?: string): void {
    this.changes.add(user, { changed: true, write })
  }
}

// The `response` of a route is what its OpenAPI description says it answers.
const todo = z.object({ id: z.number(), title: z.string(), done: z.boolean() })
const signInInput = { body: z.object({ name: z.string().regex(/^[a-z0-9-]{1,30}$/) }) }
const meInput = { response: z.object({ name: z.string() }) }
const listInput = {
  query: z.object({ status: z.enum(['all', 'open']).default('all') }),
  response: z.array(todo),
}
const idInput = { params: z.object({ id: z.coerce.number() }), response: todo }
const addInput = { body: z.object({ title: z.string().min(1).max(200) }), response: todo }
const patchInput = { ...idInput, body: z.object({ done: z.boolean() }) }
// What `NotFoundException` sends, for the description: an exception is not in the schemas of a route.
const noTodo = {
  status: 404,
  description: 'No todo with this id',
  contentType: 'application/problem+json',
  schema: { $ref: '#/components/schemas/Problem' },
}

@Controller()
export class SessionController {
  private sessions = inject(Sessions)

  @Public()
  @Post('sign-in', signInInput)
  @HttpCode(204)
  signIn({ body }: Input<typeof signInInput>, c: Context): void {
    setCookie(c, 'session', this.sessions.start(body.name), { httpOnly: true, sameSite: 'Lax', path: '/' })
  }

  @Public()
  @Post('sign-out')
  @HttpCode(204)
  signOut(_input: Input, c: Context): void {
    this.sessions.end(getCookie(c, 'session'))
    deleteCookie(c, 'session')
  }

  @Get('me', meInput)
  me(_input: Input<typeof meInput>, c: Context): { name: string } {
    return { name: Caller.get(c) }
  }
}

@Controller('todos')
export class TodoController {
  private lists = inject(Lists)

  @Get('', listInput)
  @Tool({ description: 'Lists your todos. Use it to find the id of one.' })
  list({ query }: Input<typeof listInput>, c: Context): Todo[] {
    const all = this.lists.of(Caller.get(c))
    return query.status === 'open' ? all.filter((todo) => !todo.done) : all
  }

  @Get(':id', idInput)
  @Tool({ description: 'One of your todos, by its id.' })
  @ApiResponse(noTodo)
  get({ params }: Input<typeof idInput>, c: Context): Todo {
    return this.find(Caller.get(c), params.id)
  }

  @Post('', addInput)
  @Tool({ description: 'Adds a todo to your list.' })
  add({ body }: Input<typeof addInput>, c: Context): Todo {
    const user = Caller.get(c)
    const list = this.lists.of(user)
    const todo = { id: Math.max(0, ...list.map((entry) => entry.id)) + 1, title: body.title, done: false }
    list.push(todo)
    this.lists.changed(user, c.req.header('x-torioki-write'))
    return todo
  }

  @Patch(':id', patchInput)
  @Tool({ description: 'Marks one of your todos as done or open.' })
  @ApiResponse(noTodo)
  patch({ params, body }: Input<typeof patchInput>, c: Context): Todo {
    const user = Caller.get(c)
    const todo = this.find(user, params.id)
    todo.done = body.done
    this.lists.changed(user, c.req.header('x-torioki-write'))
    return todo
  }

  private find(user: string, id: number): Todo {
    const todo = this.lists.of(user).find((entry) => entry.id === id)
    if (!todo) throw new NotFoundException(`No todo with id ${id}`)
    return todo
  }
}

@Controller('changes')
export class ChangesController {
  private lists = inject(Lists)

  @Get()
  @Sse()
  async *changes({ signal }: Input, c: Context) {
    yield* this.lists.changes.read(Caller.get(c), undefined, signal)
  }
}

export const options = (): AppOptions => ({
  prefix: '/api',
  controllers: [SessionController, TodoController, ChangesController, ModelController],
  plugins: [
    // The cookie says whose todos a tool call sees, as it does over HTTP.
    mcp({ name: 'todos', version: '1.0.0', forward: ['cookie'] }),
    auth<string>({
      authenticator: () => {
        const sessions = inject(Sessions)
        return {
          authenticate: (c) => sessions.find(getCookie(c, 'session')),
        }
      },
    }),
  ],
  guards: [SignedIn],
})

export const buildApp = () => createApp(options())
