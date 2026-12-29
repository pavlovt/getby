/** Angular with real components and no browser: the DOM of Angular's own server platform, and JIT. */
import '@angular/compiler'
import { IMAGE_CONFIG } from '@angular/common'
import {
  type ApplicationRef,
  Component,
  type ComponentRef,
  createComponent,
  DOCUMENT,
  type Provider,
  type Type,
} from '@angular/core'
import { createApplication } from '@angular/platform-browser'
// @ts-expect-error: its declarations are beside it under a name that TypeScript does not pair with it.
import domino from '../../node_modules/@angular/platform-server/third_party/domino/bundled-domino.mjs'

/** A page with this HTML, or an empty one. */
export const page = (html = '<!doctype html><html><head></head><body></body></html>') =>
  (domino as { createDocument(html: string): Document }).createDocument(html)

/** An app as a browser has it, on a page of its own. */
export const application = (providers: unknown[] = [], document = page()) =>
  createApplication({
    providers: [
      { provide: DOCUMENT, useValue: document },
      // Its warnings ask for the page of a browser, which there is none of.
      {
        provide: IMAGE_CONFIG,
        useValue: { disableImageSizeWarning: true, disableImageLazyLoadWarning: true },
      },
      ...(providers as Provider[]),
    ],
  })

let made = 0

/** A component with this template, whose class is made by `setup` in its injection context. */
export function component(
  // biome-ignore lint/suspicious/noConfusingVoidType: a setup may return nothing
  setup: () => object | void,
  template = '',
  options: { selector?: string; imports?: Type<unknown>[] } = {},
): Type<unknown> {
  class Made {
    constructor() {
      Object.assign(this, setup())
    }
  }
  // A selector of its own, as components with the same make-up are taken for one.
  return Component({
    selector: options.selector ?? `x-made-${++made}`,
    template,
    imports: options.imports ?? [],
  })(Made) as Type<unknown>
}

export interface Mounted {
  ref: ComponentRef<unknown>
  /** What the component shows. */
  text(): string
  destroy(): void
}

/** Makes the component in `app` and renders it. */
export function mount(app: ApplicationRef, type: Type<unknown>): Mounted {
  const ref = createComponent(type, { environmentInjector: app.injector })
  app.attachView(ref.hostView)
  app.tick()
  return {
    ref,
    text() {
      app.tick()
      return (ref.location.nativeElement as Element).textContent?.trim() ?? ''
    },
    destroy() {
      ref.destroy()
    },
  }
}
