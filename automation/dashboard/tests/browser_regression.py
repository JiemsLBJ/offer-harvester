"""D1 browser regression with isolated fictional data; every API request is mocked.

Run after a production build and start:
  python tests/browser_regression.py --base-url http://127.0.0.1:4173
Requires the repository's Python Playwright and system Chrome; Bun builds fixtures.
"""
import argparse
import json
import subprocess
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

FRONT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--base-url', default='http://127.0.0.1:4173')
parser.add_argument('--out', type=Path, default=FRONT.parents[1]/'.evidence/d1-completion-20260908')
args = parser.parse_args()
OUT = args.out.resolve()
OUT.mkdir(parents=True, exist_ok=True)
KEY = 'oh-demo-v2'
fixture_code = '''
import {createInitialState,applyAction} from './app/lib/demo/engine.ts';
const now=()=>new Date().toISOString();
function settle(state, action) {
 let r=applyAction(state,action,now), q=r.effects; state=r.state;
 for(let i=0;q.length&&i<100;i++) {
  q.sort((a,b)=>a.delayMs-b.delayMs); const e=q.shift(); r=applyAction(state,e.action,now);
  state=r.state; q.push(...r.effects.map(x=>({...x,delayMs:x.delayMs+e.delayMs})));
 }
 return state;
}
const initial={...createInitialState(),onboarded:true};
const ready=settle(initial,{type:'START_PREPARATION',jobId:'job-yunshan-da'});
let unknown=settle(initial,{type:'START_PREPARATION',jobId:'job-qingwu-ir'});
const a=unknown.applications['app-job-qingwu-ir'];
unknown=settle(unknown,{type:'SUBMIT',appId:a.id,confirmation:{materialId:a.material.id,formId:a.form.id,expiresAt:Date.now()+300000}});
const phases={};
let phase=applyAction(initial,{type:'START_PREPARATION',jobId:'job-yunshan-da'},now).state;
phases.conditions=phase;
phase=applyAction(phase,{type:'PHASE',appId:'app-job-yunshan-da',phase:'generate'},now).state;
phases.materials=phase;
phase=applyAction(phase,{type:'PHASE',appId:'app-job-yunshan-da',phase:'filling'},now).state;
phases.filling=phase;
console.log(JSON.stringify({initial,ready,unknown,phases}));
'''
fixtures = json.loads(subprocess.check_output(['bun', '-e', fixture_code], cwd=FRONT, encoding='utf-8'))
results = {}
errors = []
requests = []
public_job = {'job_id':'public-fixture','company':'接口测试公司','title':'公开岗位测试','location':'上海','salary_raw':'200 元/天','state':'open','first_seen_at':'2026-09-08','last_detail_at':'2026-09-08','jd_text':'公开职位事实','sources':[{'provider':'fixture','url':'https://example.com/job'}]}
real_app = {'id':'private-fixture','portal':'fixture','company':'本机接口测试公司','title':'记录管理测试岗位','url':'https://example.com/job','status':'filled','next_action':'检查资料','next_action_date':'','notes':'测试说明','tags':[],'resume':'fixture.pdf','updated_at':'2026-09-08','events':[]}
dashboard = {'applications':[real_app],'requirements':[],'sources':[],'source_runs':[],'scrape_activity':[], 'source_summary':{'primary':0,'enabled':0,'healthy':0,'warnings':0,'tracked_jobs':1,'batches':0},'summary':{'total':1,'active':1,'applied':0,'interview':0,'offer':0,'missing_fields':0,'status_counts':{'filled':1},'portal_counts':{'fixture':1},'activity':[]}}

def record(name, value):
    results[name] = value
    (OUT/'browser-results.json').write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({name:value}, ensure_ascii=True), flush=True)

with sync_playwright() as p:
    browser = p.chromium.launch(channel='chrome', headless=True)
    record('browser', browser.version)

    def context(seed=None, width=1440, dark=False):
        ctx=browser.new_context(viewport={'width':width,'height':844 if width<768 else 1000}, reduced_motion='reduce')
        ctx.add_init_script("if(!localStorage.getItem('oh-mode')) localStorage.setItem('oh-mode','demo')")
        if seed:
            ctx.add_init_script('if(!localStorage.getItem('+json.dumps(KEY)+')) localStorage.setItem('+json.dumps(KEY)+','+json.dumps(json.dumps(seed, ensure_ascii=False))+');')
        if dark: ctx.add_init_script("localStorage.setItem('oh-theme','dark')")
        def mock(route):
            req=route.request
            path=urlparse(req.url).path
            requests.append({'method':req.method,'path':path})
            status=200
            if path.startswith('/api/private/'):
                status=404; data={'error':'public mode fixture'}
            elif path=='/api/consumer/applications': data={'items':[{**real_app, 'stage':'filled','label':'已填写，等待审核','preparation':{},'material':None,'review':None,'attempt':None,'stale':False}]}
            elif path=='/api/consumer/profile': data={'profile':{'identity':{'name':'测试用户'},'education':[],'projects':[],'experience':[],'skills':{},'awards':[],'self_intro':{},'availability':{}},'version':'fixture','preferences':{},'exists':True,'missing':['教育经历']}
            elif path=='/api/dashboard': data=dashboard
            elif path=='/api/jobs': data={'items':[public_job],'total':1,'page':1,'per_page':30}
            elif path.startswith('/api/jobs/'): data=public_job
            elif path=='/api/tasks': data={'tasks':[]}
            elif path=='/api/browser/sessions': data={'sessions':[]}
            elif path=='/api/browser/tabs': data={'tabs':[]}
            elif path.startswith('/api/applications/'):
                real_app.update(req.post_data_json or {}); data={'application':real_app}
            elif path=='/api/sync': data={'data':dashboard}
            else: data={'items':[],'tasks':[],'sessions':[],'tabs':[]}
            route.fulfill(status=status,content_type='application/json',body=json.dumps(data,ensure_ascii=False),headers={'Access-Control-Allow-Origin':'*'})
        ctx.route('**/api/**',mock)
        return ctx

    def page_for(ctx, path='/jobs'):
        page=ctx.new_page()
        page.set_default_timeout(10000)
        page.on('pageerror',lambda err:errors.append(str(err)))
        go(page,path)
        return page

    def go(page,path):
        page.goto(args.base_url+path,wait_until='networkidle')
        try:
            page.wait_for_function("!!document.querySelector('.app-frame')", timeout=30000)
        except Exception:
            record('failed_navigation', {'path':path, 'url':page.url, 'body':page.locator('body').inner_text()[:3000], 'errors':errors})
            page.screenshot(path=str(OUT/'failed-navigation.png'), full_page=True)
            raise

    def state(page): return page.evaluate('(key)=>JSON.parse(localStorage.getItem(key))',KEY)
    def app(page, job='job-yunshan-da'): return state(page)['applications']['app-'+job]
    def status(page,job,value):
        page.wait_for_function('([key,id,s])=>JSON.parse(localStorage.getItem(key))?.applications?.[id]?.status===s',arg=[KEY,'app-'+job,value],timeout=15000)
    def prepare(page,job='job-yunshan-da',manual=False):
        go(page,'/jobs/'+job+'/prepare')
        page.locator('#scope-ack').check()
        page.get_by_role('button',name='开始生成简历' if manual else '开始准备并填写',exact=True).click()
    def confirm(page,job='job-yunshan-da',click=True):
        go(page,'/applications/app-'+job)
        page.get_by_role('button',name='检查并提交',exact=True).click()
        page.locator('#ack-submit').check()
        if click: page.get_by_role('button',name='确认提交',exact=True).click()
    def shot(page,name,full=True):
        page.wait_for_timeout(250)
        page.screenshot(path=str(OUT/name),full_page=full,animations='disabled')

    ctx=context()
    page=page_for(ctx,'/onboarding')
    page.get_by_role('button',name='下一步',exact=True).click()
    page.get_by_role('button',name='先看看岗位，稍后再说',exact=True).click()
    page.get_by_role('button',name='去看看岗位',exact=True).click()
    page.wait_for_url('**/jobs')
    go(page,'/today')
    page.reload(wait_until='networkidle')
    assert page.url.endswith('/today') and state(page)['onboarded']
    prepare(page)
    status(page,'job-yunshan-da','reviewing')
    confirm(page)
    status(page,'job-yunshan-da','submitted')
    assert '演示回执' in app(page)['submission']['receipt']
    record('onboarding_and_normal_receipt','passed')
    ctx.close()

    ctx=context(fixtures['ready'])
    page=page_for(ctx)
    confirm(page)
    status(page,'job-yunshan-da','submitting')
    page.reload(wait_until='networkidle')
    status(page,'job-yunshan-da','submission_unknown')
    assert page.get_by_role('button',name='检查并提交',exact=True).count()==0
    persisted=ctx.storage_state()
    ctx.close()
    ctx=browser.new_context(storage_state=persisted,viewport={'width':1440,'height':1000})
    ctx.route('**/api/**',lambda r:r.abort())
    page=page_for(ctx,'/applications/app-job-yunshan-da')
    assert app(page)['status']=='submission_unknown'
    assert sum(e['label']=='正在提交' for e in app(page)['events'])==1
    shot(page,'submission-locked-light-1440.png')
    record('refresh_and_reopen_submission_lock','passed')
    ctx.close()

    ctx=context(fixtures['ready'])
    a=page_for(ctx); b=page_for(ctx)
    confirm(a,click=False); confirm(b,click=False)
    a.evaluate("void navigator.locks.request('oh-demo-v2',()=>new Promise(resolve=>{window.qaReleaseLock=resolve}))")
    a.wait_for_function("typeof window.qaReleaseLock==='function'")
    a.get_by_role('button',name='确认提交',exact=True).click()
    b.get_by_role('button',name='确认提交',exact=True).click()
    a.evaluate('window.qaReleaseLock()')
    status(a,'job-yunshan-da','submitted')
    assert sum(e['label']=='正在提交' for e in app(a)['events'])==1
    assert a.get_by_role('button',name='确认提交',exact=True).count()==0
    record('two_tabs_queued_confirmation_one_attempt','passed')
    ctx.close()

    ctx=context(fixtures['ready'])
    a=page_for(ctx); b=page_for(ctx)
    confirm(a,click=False)
    old=app(a)['material']
    go(b,'/me/preferences')
    b.get_by_role('textbox',name='姓名',exact=True).fill('版本核对姓名')
    b.wait_for_timeout(250)
    assert app(a)['material']['snapshot']['name']==old['snapshot']['name']
    assert app(a).get('form') is None
    go(b,'/jobs/job-yunshan-da/prepare')
    b.get_by_role('button',name='重新生成并准备',exact=True).click()
    status(b,'job-yunshan-da','reviewing')
    assert app(b)['form']['materialId']==app(b)['material']['id']
    assert '版本核对姓名' in app(b)['material']['filename']
    assert a.get_by_role('button',name='确认提交',exact=True).is_disabled()
    go(b,'/applications/app-job-yunshan-da')
    checked_preview=b.locator('.resume-preview').inner_html()
    go(b,'/me/resumes')
    assert b.locator('.resume-preview').inner_html()==checked_preview
    assert '修改基础资料' in b.locator('main').inner_text()
    record('profile_regenerate_old_dialog','passed')
    ctx.close()

    for phase, seed in fixtures['phases'].items():
        ctx=context(seed)
        page=page_for(ctx,'/jobs/job-yunshan-da/prepare')
        status(page,'job-yunshan-da','interrupted')
        page.get_by_role('button',name='检查后继续',exact=True).click()
        status(page,'job-yunshan-da','reviewing')
        assert app(page)['form']['materialId']==app(page)['material']['id']
        ctx.close()
        record('recover_'+phase,'passed')

    for job, intermediate in [('job-lantu-ba','missing_facts'),('job-xingye-ai','login_required'),('job-beichen-risk','manual_only'),('job-yuanfan-ops','site_unavailable')]:
        ctx=context(fixtures['initial'])
        page=page_for(ctx)
        prepare(page,job,manual=job=='job-beichen-risk')
        status(page,job,intermediate)
        if intermediate=='missing_facts':
            page.locator('#days').select_option('3')
            page.get_by_role('button',name='补充并继续',exact=True).click()
            status(page,job,'reviewing')
            assert state(page)['profile']['weeklyDays']==3
            assert '条件不一致' in ''.join(app(page,job)['form']['issues'])
            go(page,'/me/preferences')
            page.reload(wait_until='networkidle')
            assert page.locator('#pf-weekly').input_value()=='3'
        elif intermediate=='login_required':
            page.get_by_role('button',name='我已完成登录，继续',exact=True).click()
            status(page,job,'reviewing')
        elif intermediate=='manual_only':
            assert app(page,job).get('form') is None and app(page,job).get('submission') is None
        else:
            page.get_by_role('button',name='稍后再试',exact=True).click()
            assert app(page,job)['status']=='site_unavailable'
        record('scenario_'+intermediate,'passed')
        ctx.close()

    ctx=context(fixtures['unknown'])
    page=page_for(ctx,'/applications/app-job-qingwu-ir')
    trigger=page.get_by_role('button',name='我已核实',exact=True)
    trigger.click()
    page.locator('#verify-note').click()
    for key in 'abc': page.keyboard.press(key); page.wait_for_timeout(60)
    assert page.locator('#verify-note').input_value()=='abc'
    for _ in range(8):
        page.keyboard.press('Tab')
        assert page.evaluate('!!document.activeElement.closest("[role=dialog]")')
    page.keyboard.press('Escape')
    assert trigger.evaluate('(e)=>document.activeElement===e')
    trigger.click()
    page.locator('#verify-note').fill('官网显示已投递')
    page.get_by_role('button',name='标记为已投递 · 由你确认',exact=True).click()
    status(page,'job-qingwu-ir','user_confirmed')
    record('sheet_focus_and_manual_verification','passed')
    ctx.close()

    ctx=context(fixtures['initial'])
    page=page_for(ctx,'/jobs?q=行业&city=上海&type=实习')
    assert page.get_by_role('textbox',name='搜职位、公司或关键词').input_value()=='行业'
    assert page.locator('.job-title-link').count()==2
    page.locator('.job-title-link').first.focus(); page.keyboard.press('Enter')
    page.get_by_role('button',name='返回',exact=True).click()
    page.wait_for_timeout(300)
    assert page.get_by_role('textbox',name='搜职位、公司或关键词').input_value()=='行业'
    go(page,'/jobs')
    page.get_by_role('button',name='收藏 云杉科技 数据分析实习生',exact=True).click()
    go(page,'/me')
    page.get_by_role('link',name='收藏岗位',exact=False).click()
    page.wait_for_timeout(300)
    assert page.locator('.job-title-link').count()==1
    page.get_by_role('button',name='取消收藏 云杉科技 数据分析实习生',exact=True).click()
    page.wait_for_timeout(200)
    assert page.locator('.job-title-link').count()==0
    record('search_history_favorites_keyboard','passed')
    ctx.close()

    ctx=context(fixtures['ready'])
    page=page_for(ctx,'/jobs?mode=real')
    assert '公开岗位测试' in page.locator('main').inner_text()
    assert '云杉科技' not in page.locator('main').inner_text()
    go(page,'/jobs/public-fixture?mode=real')
    assert '公开职位事实' in page.locator('main').inner_text()
    go(page,'/applications')
    assert '本机接口测试公司' in page.locator('main').inner_text()
    assert '云杉科技' not in page.locator('main').inner_text()
    go(page,'/me/preferences')
    assert '完善求职资料' in page.locator('main').inner_text()
    for path in ['/dashboard','/dashboard/pipeline','/dashboard/requirements','/dashboard/sources']:
        go(page,path)
        assert '无法连接' not in page.locator('main').inner_text()
    go(page,'/dashboard')
    page.locator('main .row').filter(has_text='记录管理测试岗位').click()
    page.locator('#rd-notes').fill('abc：已核对，仅修改测试记录')
    page.get_by_role('button',name='保存修改',exact=True).click()
    page.wait_for_timeout(300)
    assert real_app['notes']=='abc：已核对，仅修改测试记录'
    assert any(r['method']=='PATCH' and r['path']=='/api/applications/private-fixture' for r in requests)
    page.get_by_role('button',name='关闭',exact=True).click()
    record('legacy_editor_mock_patch','passed')
    go(page,'/jobs?mode=demo')
    assert page.locator('.job-title-link').count()==6
    record('modes_public_404_and_legacy_routes','passed')
    ctx.close()

    layout=[]
    for dark in [False,True]:
        for width in [320,390,768,1024,1440]:
            ctx=context(fixtures['ready'],width,dark)
            page=page_for(ctx)
            for name,path in [('jobs','/jobs'),('detail','/jobs/job-yunshan-da'),('application','/applications/app-job-yunshan-da')]:
                go(page,path)
                if name=='application': page.get_by_text('查看完整简历（',exact=False).click()
                size=page.evaluate('({width:innerWidth,scroll:document.documentElement.scrollWidth})')
                assert size['scroll']<=size['width'], (dark,width,name,size)
                layout.append({'dark':dark,'page':name,**size})
                if width in [390,1440]: shot(page,f'{name}-{"dark" if dark else "light"}-{width}.png')
                if name=='jobs':
                    expected='rgb(40, 42, 46)' if dark else 'rgb(236, 238, 242)'
                    assert page.locator('.btn-secondary').first.evaluate('(e)=>getComputedStyle(e).backgroundColor')==expected
                if name=='application' and width==390:
                    page.get_by_role('button',name='检查并提交',exact=True).click()
                    assert page.get_by_role('dialog').evaluate('(e)=>e.getBoundingClientRect().right<=innerWidth')
                    shot(page,f'confirm-{"dark" if dark else "light"}-390.png',False)
            ctx.close()
    record('responsive_light_and_dark',layout)
    record('api_request_count_all_mocked',len(requests))
    record('page_errors',errors)
    assert not errors
    browser.close()
