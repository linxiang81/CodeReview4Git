import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import { ReportComments } from "@/components/report-comments"

it("renders escaped code and preserves line numbers when highlighted HTML is unavailable", () => {
  const html = renderToStaticMarkup(
    <ReportComments
      severityCounts={{}}
      categoryCounts={{}}
      groups={[{
        path: "file.ts",
        comments: [{
          path: "file.ts",
          content: "Example comment",
          startLine: 5,
          endLine: 7,
          severity: null,
          category: null,
          existingCode: "<example>&\r\nsecond line\r\n",
          existingHtml: null,
          existingLines: 3,
          existingLineStart: 5,
          suggestionCode: "replacement",
          suggestionHtml: '<pre class="shiki">replacement</pre>',
          suggestionLines: 1,
        }],
      }]}
    />,
  )

  expect(html).toContain('--ln-start:4')
  expect(html).toContain('<span class="line">&lt;example&gt;&amp;</span>\n<span class="line">second line</span>\n<span class="line"></span>')
  expect(html).toContain('<pre class="shiki">replacement</pre>')
})
