import { type App, type Component, createRenderer, defineComponent } from 'vue'

/** Vue with real components and no page: a renderer that draws nothing. */
const { createApp } = createRenderer<object, object>({
  insert: () => {},
  remove: () => {},
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  setText: () => {},
  setElementText: () => {},
  parentNode: () => null,
  nextSibling: () => null,
  patchProp: () => {},
})

/** An app of `root`, mounted. `use` runs before the mount, as for plugins. */
export function mount(root: Component, use?: (app: App) => void) {
  const app = createApp(root)
  use?.(app)
  app.mount({})
  return app
}

/** A component that runs `setup` and draws what its render function gives. */
export const component = (setup: () => () => unknown) =>
  defineComponent({
    setup() {
      const render = setup()
      return () => {
        render()
        return null
      }
    },
  })
