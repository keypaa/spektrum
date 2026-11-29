// Server-only stub for y-monaco. Monaco touches `window` at import time, so
// importing the real binding into the server graph (client components are
// server-rendered) crashes the editor page. The binding is only ever used in
// useEffect in the browser; this stub keeps the server side import-safe.
export class MonacoBinding {
  constructor() {}
  destroy() {}
}
