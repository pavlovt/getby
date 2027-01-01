/**
 * All a framework has to give `getby.js/reactive`: a way to hear that a value was read, and to say
 * that it changed. Here a `view` draws a part of the page, and draws it again after a change.
 */
import { type CreateSubscriber, createQuery, createStream } from 'getby.js/reactive'

interface View {
  draw(): void
  leave: (() => void)[]
}

let drawing: View | undefined

const createSubscriber: CreateSubscriber = (start) => {
  const views = new Set<View>()
  let stop: (() => void) | undefined
  const update = () => {
    for (const view of views) view.draw()
  }
  // A query calls this wherever one of its values is read.
  return () => {
    const view = drawing
    if (!view || views.has(view)) return
    views.add(view)
    if (views.size === 1) stop = start(update)
    view.leave.push(() => {
      views.delete(view)
      if (views.size === 0) stop?.()
    })
  }
}

export const query = createQuery(createSubscriber)
export const stream = createStream(createSubscriber)

/** Draws now and after every change of what it read, until `stop`. */
export function view(render: () => void): { draw(): void; stop(): void } {
  const self: View = {
    leave: [],
    draw() {
      const before = drawing
      drawing = self
      try {
        render()
      } finally {
        drawing = before
      }
    },
  }
  self.draw()
  return {
    draw: () => self.draw(),
    stop() {
      for (const leave of self.leave.splice(0)) leave()
    },
  }
}
