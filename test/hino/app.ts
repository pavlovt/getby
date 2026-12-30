import { Controller, Get, Post } from 'hinojs'

/** A small API of Hino for the tests. It needs the decorator plugin of `hinojs/vite`. */
@Controller('todos')
export class TodoController {
  private todos = [{ id: 1, title: 'Read the guide' }]

  @Get()
  list(): { id: number; title: string }[] {
    return this.todos
  }

  @Post()
  add(): { id: number; title: string } {
    const todo = { id: this.todos.length + 1, title: 'New' }
    this.todos.push(todo)
    return todo
  }
}
