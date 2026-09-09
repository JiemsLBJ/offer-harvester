"use client";

// 首次使用：开始找工作 / 先看看岗位。
// 步骤：想找什么 → 带上简历（可跳过或"我还没有简历"）→ 确认识别结果（逐项可改）。
// 演示说明：文件不会真正上传；识别结果为演示数据，逐项可修改后确认。

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useDemo } from "@/app/lib/demo/store";
import type { DemoProfile } from "@/app/lib/demo/data";
import { CtaBar, DemoBadge } from "@/app/components/ui";

const STAGES = ["实习", "应届", "社招"];
const FIELDS = ["数据分析", "产品", "开发", "设计", "运营", "不确定，先看看"];
const CITIES = ["上海", "北京", "杭州", "深圳", "广州", "成都", "不确定，先看看"];

export default function OnboardingPage() {
  const { mode } = useDemo();
  return mode === "real" ? <RealProfile /> : <DemoOnboardingPage />;
}

import { RealProfile } from "@/app/components/consumer-profile";
function DemoOnboardingPage() {
  const router = useRouter();
  const demo = useDemo();
  const [step, setStep] = useState(0);
  const [stage, setStage] = useState(demo.state.prefs.stage);
  const [field, setField] = useState(demo.state.prefs.field);
  const [city, setCity] = useState(demo.state.prefs.city);
  const [resumeName, setResumeName] = useState<string | null>(null);
  const [resumeChoice, setResumeChoice] = useState<"upload" | "none" | "skip" | null>(null);
  const [profile, setProfile] = useState<DemoProfile>(demo.state.profile);
  const [openGroup, setOpenGroup] = useState<"contact" | "education" | "projects" | "skills">("contact");

  const lowConfidence = useMemo(() => (["每周可到岗天数", "最早到岗时间"]), []);

  const finish = async () => {
    if (await demo.updateProfile(profile)) return;
    if (await demo.completeOnboarding({ stage, field, city })) return;
    router.push("/today");
  };

  return (
    <main className="page" style={{ maxWidth: 720 }}>
      <p style={{ margin: 0 }}>
        <DemoBadge note="首次引导为演示流程：不会上传文件，识别结果为演示数据" /> <span className="tiny">演示模式，数据只保存在本浏览器</span>
      </p>
      <h1 className="page-h1" style={{ marginTop: 10 }}>
        {step === 0 && "找到适合你的工作"}
        {step === 1 && "带上你的简历"}
        {step === 2 && "核对一下你的资料"}
      </h1>
      <p className="page-sub">
        {step === 0 && "帮你找岗位、准备简历和填写申请，每次提交由你确认。先告诉我们你想找什么。"}
        {step === 1 && "上传后我们只在本机读取它来整理你的资料；也可以先跳过，随时再补。"}
        {step === 2 && "这些内容会用于简历和申请表。每一项都可以修改；没有依据的项留空。"}
      </p>

      {step === 0 && (
        <div className="card" style={{ marginTop: 18 }}>
          <div className="field">
            <label>你想找什么类型的工作？</label>
            <div role="radiogroup" aria-label="工作类型">
              {STAGES.map((s) => (
                <label className="check-row" key={s}>
                  <input type="radio" name="stage" checked={stage === s} onChange={() => setStage(s)} />
                  <span>{s}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="field">
            <label id="lb-field">方向</label>
            <select className="select" aria-labelledby="lb-field" value={field} onChange={(e) => setField(e.target.value)}>
              {FIELDS.map((f) => <option key={f}>{f}</option>)}
            </select>
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label id="lb-city">城市</label>
            <select className="select" aria-labelledby="lb-city" value={city} onChange={(e) => setCity(e.target.value)}>
              {CITIES.map((c) => <option key={c}>{c}</option>)}
            </select>
            <span className="hint">不确定也没关系，之后可以随时改。</span>
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="card" style={{ marginTop: 18 }}>
          {resumeChoice === null ? (
            <>
              <div className="field">
                <label htmlFor="resume-file">上传简历（PDF 或 Word）</label>
                <input
                  id="resume-file" className="input" type="file" accept=".pdf,.doc,.docx"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      setResumeName(file.name);
                      setResumeChoice("upload");
                    }
                  }}
                />
                <span className="hint">只在本机读取用于整理资料，不会上传到任何服务器（演示中也不会真正解析）。</span>
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button className="btn btn-secondary" onClick={() => { setResumeChoice("none"); }}>我还没有简历</button>
                <button className="btn btn-ghost" onClick={() => { setResumeChoice("skip"); }}>先看看岗位，稍后再说</button>
              </div>
            </>
          ) : resumeChoice === "upload" ? (
            <div>
              <p className="muted" style={{ marginTop: 0 }}>已选择：<b>{resumeName}</b>（演示：不会真正读取文件内容）。</p>
              <p className="muted">下一步展示的“识别结果”是演示数据，请逐项核对修改——真实产品会读取你上传的文件。</p>
              <button className="btn btn-primary" onClick={() => setStep(2)}>继续</button>
            </div>
          ) : resumeChoice === "none" ? (
            <div>
              <p className="muted" style={{ marginTop: 0 }}>
                没问题。我们可以先用<strong>教育 → 项目 → 技能</strong>整理一份基础资料，非必填项以后再补。
              </p>
              <button className="btn btn-primary" onClick={() => setStep(2)}>开始整理</button>
            </div>
          ) : (
            <div>
              <p className="muted" style={{ marginTop: 0 }}>好的，先浏览岗位。准备投递时再回来补资料即可。</p>
              <button className="btn btn-primary" onClick={async () => { if (!(await demo.completeOnboarding({ stage, field, city }))) router.push("/jobs"); }}>
                去看看岗位
              </button>
            </div>
          )}
        </div>
      )}

      {step === 2 && (
        <div style={{ marginTop: 18 }}>
          <div className="card">
            {([
              ["contact", "联系方式"],
              ["education", "教育经历"],
              ["projects", "项目经历"],
              ["skills", "技能"],
            ] as const).map(([key, label]) => (
              <div key={key} style={{ borderBottom: "1px solid var(--separator)" }}>
                <button
                  className="row"
                  style={{ width: "100%" }}
                  aria-expanded={openGroup === key}
                  onClick={() => setOpenGroup(openGroup === key ? key : key)}
                >
                  <span className="row-main">
                    <span className="row-title">{label}</span>
                    <span className="row-sub">{describeGroup(profile, key)}</span>
                  </span>
                  <span aria-hidden>{openGroup === key ? "⌃" : "⌄"}</span>
                </button>
                {openGroup === key && (
                  <div style={{ padding: "0 16px 16px" }}>
                    {key === "contact" && (
                      <>
                        <div className="field"><label htmlFor="pf-name">姓名</label>
                          <input id="pf-name" className="input" value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} /></div>
                        <div className="field"><label htmlFor="pf-phone">手机号</label>
                          <input id="pf-phone" className="input" value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} /></div>
                        <div className="field"><label htmlFor="pf-email">邮箱</label>
                          <input id="pf-email" className="input" value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} /></div>
                      </>
                    )}
                    {key === "education" && profile.education.map((edu, i) => (
                      <div key={i} className="field">
                        <label>学校 / 专业 / 学历</label>
                        <input className="input" value={`${edu.school} · ${edu.major} · ${edu.degree} · ${edu.years}`}
                          onChange={(e) => {
                            const [school, major, degree, years] = e.target.value.split("·").map((s) => s.trim());
                            const education = [...profile.education];
                            education[i] = { school: school ?? edu.school, major: major ?? edu.major, degree: degree ?? edu.degree, years: years ?? edu.years };
                            setProfile({ ...profile, education });
                          }} />
                      </div>
                    ))}
                    {key === "projects" && profile.projects.map((p, i) => (
                      <div key={i} className="field">
                        <label>项目名称</label>
                        <input className="input" value={p.name}
                          onChange={(e) => {
                            const projects = [...profile.projects];
                            projects[i] = { ...p, name: e.target.value };
                            setProfile({ ...profile, projects });
                          }} />
                        <label>主要工作与结果</label>
                        <textarea className="textarea" value={p.points}
                          onChange={(e) => {
                            const projects = [...profile.projects];
                            projects[i] = { ...p, points: e.target.value };
                            setProfile({ ...profile, projects });
                          }} />
                        <span className="hint">没有依据的成绩、日期、经历先留空，不要猜。</span>
                      </div>
                    ))}
                    {key === "skills" && (
                      <div className="field">
                        <label htmlFor="pf-skills">技能（用逗号分隔）</label>
                        <textarea id="pf-skills" className="textarea" value={profile.skills.join("，")}
                          onChange={(e) => setProfile({ ...profile, skills: e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean) })} />
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="card">
            <b style={{ fontSize: 15 }}>建议尽快补充</b>
            <p className="muted" style={{ margin: "6px 0 0" }}>
              {lowConfidence.join("、")}——投递明确要求到岗安排的岗位时会就地问你，现在跳过也没关系。
            </p>
          </div>

          <CtaBar>
            <button className="btn btn-ghost" onClick={() => setStep(1)}>返回</button>
            <button className="btn btn-primary btn-lg" onClick={finish}>确认资料，开始找工作</button>
          </CtaBar>
        </div>
      )}

      {step < 2 && (
        <CtaBar>
          {step === 1 && <button className="btn btn-ghost" onClick={() => setStep(0)}>返回</button>}
          <button className="btn btn-primary btn-lg" disabled={step === 1 && resumeChoice === null} onClick={() => setStep(step + 1)}>
            {step === 0 ? "下一步" : "跳过，稍后再说"}
          </button>
        </CtaBar>
      )}
    </main>
  );
}

function describeGroup(profile: DemoProfile, key: "contact" | "education" | "projects" | "skills"): string {
  switch (key) {
    case "contact": return `${profile.name} · ${profile.phone} · ${profile.email}`;
    case "education": return profile.education.map((e) => e.school).join("、") || "未填写";
    case "projects": return profile.projects.map((p) => p.name).join("、") || "未填写";
    case "skills": return `${profile.skills.length} 项技能`;
  }
}
