import { Component, inject, input } from '@angular/core'
import { Router } from './router'

@Component({
  selector: 'app-link',
  template: '<a [href]="href()" (click)="go($event)"><ng-content /></a>',
})
export class Link {
  readonly href = input.required<string>()
  private readonly router = inject(Router)

  go(event: Event): void {
    event.preventDefault()
    this.router.go(this.href())
  }
}
