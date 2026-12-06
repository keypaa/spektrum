# TODO

Deliberately left behind when the hosting-neutral features were ported from
`free-serverless-deploy` to `main` (which keeps the Docker/TeX Live compile
worker and the S3/filesystem storage path):

- **Live collaboration transport / Yjs client** — realtime cursors, presence and
  shared editing. The collaboration schema is in place, but the collaboration
  flag stays off.
- **Serverless-only compile** — browser-WASM compilation with `@siglum/engine`;
  `main` keeps the Docker worker.
- **Signed R2 uploads** — presigned upload/download URLs and the R2-backed image
  attachment flow; `main` keeps its S3 storage path.
- **Vercel configuration** — `vercel.json`, serverless build stubs, Upstash Redis
  REST rate limiting, and the serverless deployment docs.
