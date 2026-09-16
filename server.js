import { createServer } from "http"
import next from "next"

const port = parseInt(process.env.PORT || "3000", 10)
const dev = process.env.NODE_ENV !== "production"
const app = next({ dev })
const handle = app.getRequestHandler()

app.prepare().then(() => {
  const server = createServer((req, res) => {
    handle(req, res)
  })

  // 平台（Gitea/GitLab）的 webhook 客户端会复用空闲连接；
  // Node 默认 keepAliveTimeout=5s 过短，会造成复用竞态导致投递丢失。
  server.keepAliveTimeout = 120000
  server.headersTimeout = 125000

  server.listen(port, () => {
    console.log(
      `> Server listening at http://localhost:${port} as ${
        dev ? "development" : process.env.NODE_ENV
      }`
    )
  })
})
