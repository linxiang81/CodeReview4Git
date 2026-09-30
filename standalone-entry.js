// standalone 模式的启动包装：在 Next 生成的 .next/standalone/server.js 之上，
// 把根目录 server.js 里的两条 HTTP 约定补回来。
//
// 为什么是「包装」而不是自己写 server：standalone 必须由 Next 生成的 server.js 启动——
// 它把构建期已解析好的 next.config 序列化进 __NEXT_PRIVATE_STANDALONE_CONFIG，运行期
// 不再读 next.config.ts（tracing 产物里也没有它的加载器）。自己 new NextServer 走
// 配置文件那条路在 standalone 下加载不了。所以这里只拦截 http.createServer 注入行为。
//
// 1) 每响应 Connection: close：Go webhook 客户端会复用空闲 TCP 连接，服务端中途丢弃
//    时请求会挂起直到超时（与根目录 server.js 同因）。
// 2) headersTimeout 125s：keepAliveTimeout 收窄后，Node 默认 60s 的 headersTimeout 会
//    先于慢速 webhook 请求掐断连接。
//
// keepAliveTimeout 不在这里设：Next 生成的 server.js 会在 createServer 之后用
// KEEP_ALIVE_TIMEOUT 覆盖它（默认 10ms），由 Dockerfile 注入 KEEP_ALIVE_TIMEOUT=1000。
const http = require("node:http")
const path = require("node:path")

const HEADERS_TIMEOUT_MS = 125000

const createServer = http.createServer

http.createServer = function (listener, ...rest) {
  const server = createServer.call(
    this,
    listener
      ? (req, res) => {
          res.setHeader("Connection", "close")
          return listener(req, res)
        }
      : listener,
    ...rest
  )
  server.headersTimeout = HEADERS_TIMEOUT_MS
  return server
}

require(path.join(__dirname, "server.js"))
