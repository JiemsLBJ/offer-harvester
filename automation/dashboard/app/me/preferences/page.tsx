"use client";

// 个人资料 + 求职偏好：就地补充缺失项；说明每项资料的用途。

import Link from "next/link";
import { useState } from "react";
import { useDemo } from "@/app/lib/demo/store";
import { Notice } from "@/app/components/ui";

const MISSING_HINTS: Record<string, string> = {
  "每周可到岗天数": "多数实习岗位会明确要求到岗天数；填写后只有符合要求时才用于匹配。",
  "最早到岗时间": "部分岗位要求尽快到岗；不确定可暂时留空。",
};

export default function PreferencesPage() {
  const demo = useDemo();
  const profile = demo.state.profile;
  const [newSkill, setNewSkill] = useState("");

  return (
    <main className="page" style={{ maxWidth: 720 }}>
      <Link className="text-btn" style={{ marginLeft: -8 }} href="/me">‹ 返回我的</Link>
      <h1 className="page-h1" style={{ marginTop: 8, fontSize: 24 }}>个人资料与求职偏好</h1>
      <p className="page-sub">这些内容用于匹配岗位和生成简历；只有你确认过的信息才会被使用。<span style={{ marginLeft: 6 }}><DemoBadgeInline /></span></p>

      {profile.missing.length > 0 && (
        <div className="card" style={{ marginTop: 14 }}>
          <b style={{ fontSize: 15 }}>还需补充 {profile.missing.length} 项</b>
          {profile.missing.map((field) => (
            <div className="field" key={field} style={{ marginTop: 10 }}>
              <label htmlFor={`mf-${field}`}>{field}</label>
              <input id={`mf-${field}`} className="input" placeholder="填写后用于岗位匹配"
                onBlur={(e) => { if (e.target.value.trim()) demo.updateProfile({ missing: profile.missing.filter((f) => f !== field) }); }} />
              <span className="hint">{MISSING_HINTS[field] ?? "填写后可帮助更准确地匹配岗位。"}</span>
            </div>
          ))}
        </div>
      )}

      <div className="card" style={{ marginTop: 14 }}>
        <b style={{ fontSize: 15 }}>求职偏好</b>
        <div className="field" style={{ marginTop: 10 }}>
          <label htmlFor="pref-stage">工作类型</label>
          <select id="pref-stage" className="select" value={demo.state.prefs.stage}
            onChange={(e) => demo.completeOnboarding({ stage: e.target.value })}>
            <option>实习</option><option>应届</option><option>社招</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="pref-field">方向</label>
          <input id="pref-field" className="input" value={demo.state.prefs.field}
            onChange={(e) => demo.completeOnboarding({ field: e.target.value })} />
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="pref-city">城市</label>
          <input id="pref-city" className="input" value={demo.state.prefs.city}
            onChange={(e) => demo.completeOnboarding({ city: e.target.value })} />
          <span className="hint">「今天」和「找工作」的推荐会使用这些偏好。</span>
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <b style={{ fontSize: 15 }}>联系方式</b>
        <div className="field" style={{ marginTop: 10 }}>
          <label htmlFor="pf-name">姓名</label>
          <input id="pf-name" className="input" value={profile.name} onChange={(e) => demo.updateProfile({ name: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="pf-phone">手机号</label>
          <input id="pf-phone" className="input" value={profile.phone} onChange={(e) => demo.updateProfile({ phone: e.target.value })} />
          <span className="hint">只用于简历与申请表填写；不会用于其他用途。</span>
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="pf-email">邮箱</label>
          <input id="pf-email" className="input" value={profile.email} onChange={(e) => demo.updateProfile({ email: e.target.value })} />
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <b style={{ fontSize: 15 }}>技能</b>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
          {profile.skills.map((skill) => (
            <span key={skill} className="pill pill-neutral" style={{ minHeight: 36 }}>
              {skill}
              <button aria-label={`删除技能 ${skill}`} style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", fontWeight: 700 }}
                onClick={() => demo.updateProfile({ skills: profile.skills.filter((s) => s !== skill) })}>×</button>
            </span>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <input className="input" style={{ flex: 1 }} placeholder="添加一项技能" value={newSkill} aria-label="添加一项技能"
            onChange={(e) => setNewSkill(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && newSkill.trim()) { demo.updateProfile({ skills: [...profile.skills, newSkill.trim()] }); setNewSkill(""); } }} />
          <button className="btn btn-secondary" disabled={!newSkill.trim()}
            onClick={() => { demo.updateProfile({ skills: [...profile.skills, newSkill.trim()] }); setNewSkill(""); }}>添加</button>
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }} id="notify">
        <b style={{ fontSize: 15 }}>通知</b>
        <Notice tone="info" title="提醒将覆盖这些情况">
          可靠截止日期临近、申请等你检查、需要你登录或补充资料。没有可靠依据时不制造紧迫感。
          <div className="notice-detail">推送通知需要安装到手机桌面（后续版本）。</div>
        </Notice>
      </div>
    </main>
  );
}

function DemoBadgeInline() {
  return <span className="demo-pill">演示</span>;
}
