import type { Metadata } from "next";
import "./globals.css";
import "./legacy-dashboard.css";
import { ThemeProvider } from "./lib/theme";
import { DemoProvider } from "./lib/demo/store";
import { AppShell } from "./components/app-shell";

export const metadata: Metadata = {
  title: "Offer Harvester · 找到适合你的工作",
  description: "帮你找岗位、准备简历和填写申请，每次提交由你确认。",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" data-theme="light" suppressHydrationWarning>
      <body>
        <ThemeProvider>
          <DemoProvider>
            <AppShell>{children}</AppShell>
          </DemoProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
