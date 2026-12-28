// Written by `torioki paths` from an OpenAPI document. Do not change it by hand: run the command again.
export const apiPaths = {
  signIn: '/api/sign-in',
  signOut: '/api/sign-out',
  me: '/api/me',
  todos: {
    $: '/api/todos',
    $id: '/api/todos/{id}',
  },
  changes: '/api/changes',
} as const
