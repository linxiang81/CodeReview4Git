import { createServer } from "http"
import next from "next"

const port = parseInt(process.env.PORT || "3000", 10)
// 默认以生产模式运行；如需开发模式热更新，设置 NEXT_DEV=1
const dev = process.env.NEXT_DEV === "1"
const app = next({ dev })
const handle = app.getRequestHandler()

app.prepare().then(() => {
  const server = createServer((req, res) => {
    // WSL mirrored 网络会静默丢弃空闲 TCP 连接，客户端（Go/Gitea）复用此类连接会
    // 导致请求挂起直到超时。强制每响应 Connection: close，杜绝空闲连接复用。
    res.setHeader("Connection", "close")
    handle(req, res)
  })

  server.keepAliveTimeout = 1000
  server.headersTimeout = 125000

  server.listen(port, () => {
    console.log(
      `> Server listening at http://localhost:${port} as ${
        dev ? "development" : process.env.NODE_ENV
      }`
    )
  })
})
