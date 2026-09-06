"use client";

// 连接设备：D1 明确标注为「即将推出」的未来界面；不伪装成真实配对。

import Link from "next/link";
import { Notice } from "@/app/components/ui";
import { useDemo } from "@/app/lib/demo/store";

export default function DevicesPage() {
  const demo = useDemo();
  return (
    <main className="page" style={{ maxWidth: 680 }}>
      <Link className="text-btn" style={{ marginLeft: -8 }} href="/me">‹ 返回我的</Link>
      <h1 className="page-h1" style={{ marginTop: 8, fontSize: 24 }}>连接设备</h1>
      <p className="page-sub">把手机和这台电脑连起来：手机上看进度与材料，电脑负责实际填写。</p>

      <div className="card" style={{ marginTop: 16 }}>
        <Notice tone="info" title="即将推出">
          跨设备连接（浏览手机端、查看进度、把填写任务交给这台电脑）还没有实现。
          <div className="notice-detail">
            当前版本只能在电脑本机使用；本机服务只监听本机地址，手机现在还打不开它。
            实现后会在这里完成配对与授权，不会要求你输入命令。
          </div>
        </Notice>
        <div className="row-list" style={{ marginTop: 8 }}>
          <div className="row" style={{ cursor: "default", opacity: 0.65 }}>
            <span className="logo-badge" aria-hidden>📱</span>
            <span className="row-main">
              <span className="row-title" style={{ fontSize: 15 }}>我的手机</span>
              <span className="row-sub">未连接 · 配对功能开发中</span>
            </span>
          </div>
          <div className="row" style={{ cursor: "default" }}>
            <span className="logo-badge" aria-hidden>💻</span>
            <span className="row-main">
              <span className="row-title" style={{ fontSize: 15 }}>这台电脑</span>
              <span className="row-sub">{demo.mode === "demo" ? "演示模式运行中" : "本机模式运行中"} · 负责受支持网站的填写</span>
            </span>
          </div>
        </div>
      </div>
    </main>
  );
}
