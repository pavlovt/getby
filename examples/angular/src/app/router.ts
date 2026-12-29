/** The address of the page as state, changed without loading the page again. */
import { PlatformLocation } from '@angular/common'
import { Injectable, inject, signal } from '@angular/core'

@Injectable({ providedIn: 'root' })
export class Router {
  private readonly location = inject(PlatformLocation)
  readonly path = signal(this.location.pathname)

  constructor() {
    this.location.onPopState(() => this.path.set(this.location.pathname))
  }

  go(href: string): void {
    // The cache is kept: the page is not loaded again.
    this.location.pushState(null, '', href)
    this.path.set(href)
  }
}
