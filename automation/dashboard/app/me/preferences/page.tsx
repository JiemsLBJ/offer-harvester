"use client";

// 个人资料与求职偏好：事实保存为有类型字段（到岗天数/到岗日期），
// 保存成功才消除缺失项；事实变化会提升基础资料版本（R02/R05）。

import Link from "next/link";
import { useState } from "react";
import { useDemo } from "@/app/lib/demo/store";
import { Notice } from "@/app/components/ui";

const MISSING_HINTS: Record<string, string> = {
  "每周可到岗天数": "多数实习岗位会明确要求到岗天数；填写后只有符合要求时才用于匹配。",
  "最早到岗时间": "部分岗位要求尽快到岗；不确定可暂时留空。",
};

export default function PreferencesPage() {
  const { mode } = useDemo();
  return mode === "real" ? <RealProfile /> : <DemoPreferencesPage />;
}

import { RealProfile } from "@/app/components/consumer-profile";
function DemoPreferencesPage() {
  const demo = useDemo();
  const profile = demo.state.profile;
  const missing = profile.missing;
  const [newSkill, setNewSkill] = useState("");
  const [factError, setFactError] = useState("");

  const saveWeekly = async (value: string) => {
    if (!value) return;
    const err = await demo.updateProfile({ weeklyDays: Number(value) });
    setFactError(err ?? "");
  };

  const saveEarliest = async (value: string) => {
    if (!value) return;
    setFactError((await demo.updateProfile({ earliestStart: value })) ?? "");
  };

  return (
    <main className="page" style={{ maxWidth: 720 }}>
      <Link className="text-btn" style={{ marginLeft: -8 }} href="/me">‹ 返回我的</Link>
      <h1 className="page-h1" style={{ marginTop: 8, fontSize: 24 }}>个人资料与求职偏好</h1>
      <p className="page-sub">这些内容用于匹配岗位和生成简历；只有你确认过的信息才会被使用。<span style={{ marginLeft: 6 }}><span className="demo-pill">演示</span></span></p>

      {missing.length > 0 && (
        <div className="card" style={{ marginTop: 14 }}>
          <b style={{ fontSize: 15 }}>还需补充 {missing.length} 项</b>
          {missing.includes("每周可到岗天数") && (
            <div className="field" style={{ marginTop: 10 }}>
              <label htmlFor="mf-weekly">每周可到岗天数</label>
              <select id="mf-weekly" className="select" value={profile.weeklyDays ?? ""} onChange={(e) => saveWeekly(e.target.value)}>
                <option value="">请选择…</option>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={String(n)}>{n} 天</option>)}
              </select>
              <span className="hint">{MISSING_HINTS["每周可到岗天数"]}</span>
            </div>
          )}
          {missing.includes("最早到岗时间") && (
            <div className="field">
              <label htmlFor="mf-start">最早到岗时间</label>
              <input id="mf-start" className="input" type="date" value={profile.earliestStart ?? ""} onChange={(e) => saveEarliest(e.target.value)} />
              <span className="hint">{MISSING_HINTS["最早到岗时间"]}</span>
            </div>
          )}
          {factError && <div className="field-error" role="alert">{factError}</div>}
        </div>
      )}

      {(profile.weeklyDays != null || profile.earliestStart) && (
        <div className="card" style={{ marginTop: 14 }}>
          <b style={{ fontSize: 15 }}>到岗安排</b>
          {profile.weeklyDays != null && (
            <div className="field" style={{ marginTop: 10 }}>
              <label htmlFor="pf-weekly">每周可到岗天数</label>
              <select id="pf-weekly" className="select" value={String(profile.weeklyDays)}
                onChange={(e) => { if (e.target.value) demo.updateProfile({ weeklyDays: Number(e.target.value) }); }}>
                {[1, 2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={String(n)}>{n} 天</option>)}
              </select>
            </div>
          )}
          {profile.earliestStart && (
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="pf-start">最早到岗时间</label>
              <input id="pf-start" className="input" type="date" value={profile.earliestStart}
                onChange={(e) => { if (e.target.value) demo.updateProfile({ earliestStart: e.target.value }); }} />
              <span className="hint">修改会更新基础资料版本；使用旧版简历的申请会提示重新生成。</span>
            </div>
          )}
        </div>
      )}

      <div className="card" style={{ marginTop: 14 }}>
        <b style={{ fontSize: 15 }}>求职偏好</b>
        <div className="field" style={{ marginTop: 10 }}>
          <label htmlFor="pref-stage">工作类型</label>
          <select id="pref-stage" className="select" value={demo.state.prefs.stage}
            onChange={(e) => demo.setPrefs({ stage: e.target.value })}>
            <option>实习</option><option>应届</option><option>社招</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="pref-field">方向</label>
          <input id="pref-field" className="input" value={demo.state.prefs.field}
            onChange={(e) => demo.setPrefs({ field: e.target.value })} />
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="pref-city">城市</label>
          <input id="pref-city" className="input" value={demo.state.prefs.city}
            onChange={(e) => demo.setPrefs({ city: e.target.value })} />
          <span className="hint">「今天」和「找工作」的推荐会使用这些偏好。</span>
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <b style={{ fontSize: 15 }}>联系方式</b>
        <div className="field" style={{ marginTop: 10 }}>
          <label htmlFor="pf-name">姓名</label>
          <input id="pf-name" className="input" value={profile.name} onChange={(e) => demo.updateProfile({ name: e.target.value })} />
          <span className="hint">修改后，之后生成的简历文件名会使用新姓名；已生成的旧版本保留原样。</span>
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
        <p className="tiny" style={{ marginTop: 8 }}>资料变化会提升基础资料版本；待提交的申请会提示重新生成。</p>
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
