import type { Metadata } from "next";
import "./globals.css";
import { ThemeProvider } from "./lib/theme";
import { SiteNav } from "./components/shell";

export const metadata: Metadata = {
  title: "Offer Harvester · 岗位发现与投递看板",
  description: "本机岗位发现与私人投递管理；公开岗位只读，私人数据仅本机。",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" data-theme="light" suppressHydrationWarning>
      <body>
        <ThemeProvider>
          <SiteNav />
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
