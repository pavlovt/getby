import { callerKey } from 'hinojs/auth'

/** Who is signed in: what a route reads with `Caller.get(c)`. */
export const Caller = callerKey<string>()
