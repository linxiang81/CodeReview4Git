import type { Metadata } from "next";
import { connection } from "next/server";
import { getSiteTitle } from "@/lib/settings";
import { DEFAULT_SITE_TITLE } from "@/lib/site-title";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  // better-sqlite3 是同步驱动，必须显式声明请求期渲染，避免标题在构建时固化
  await connection();
  let title = DEFAULT_SITE_TITLE;
  try {
    title = getSiteTitle();
  } catch (err) {
    console.error("[layout] 读取站点标题失败，回退默认值", err);
  }
  return {
    title,
    description: "自托管代码审核平台",
  };
}

const themeScript = `(function(){try{var m=window.matchMedia('(prefers-color-scheme: dark)');var a=function(){document.documentElement.classList.toggle('dark',m.matches)};a();m.addEventListener('change',a)}catch(e){}})()`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="zh-CN"
      suppressHydrationWarning
      className="h-full antialiased"
    >
      <body className="min-h-full flex flex-col">
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        {children}
      </body>
    </html>
  );
}
