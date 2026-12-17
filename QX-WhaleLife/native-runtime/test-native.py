#!/usr/bin/env python3
"""Cloud/Windows native browser acceptance; never consumes real models or production data."""
import argparse
from contextlib import ExitStack, closing
import http.server
import json
import os
import queue
import re
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

requests = []

class Model(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_): pass

    def send_json(self, value, status=200):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == '/v1/models':
            self.send_json({'object':'list','data':[{'id':'qx-offline-a'}, {'id':'qx-offline-b'}]})
        else:
            self.send_json({'error':'unimplemented fixture route'},404)

    def do_POST(self):
        if self.path != '/v1/chat/completions':
            self.send_json({'error':'unimplemented fixture route'},404)
            return
        data = json.loads(self.rfile.read(int(self.headers.get('Content-Length','0'))))
        requests.append(data)
        if not data.get('stream'):
            self.send_json({'choices':[{'message':{'role':'assistant','content':'虚构模型应答完成'},'finish_reason':'stop'}]})
            return
        self.send_response(200)
        self.send_header('content-type','text/event-stream')
        self.end_headers()
        marker='你只为本机私人工作空间拟草稿'
        payload=next((x.get('content','') for x in data.get('messages',[]) if x.get('role')=='system' and marker in x.get('content','')),'')
        parts=[json.dumps({'actions':[{'kind':'rest-local','title':'本机替身建议留出休息时间','delayMinutes':30}]},ensure_ascii=False)] if payload else ['虚构模型','应答完成']
        for part in parts:
            item = {'choices':[{'index':0,'delta':{'content':part},'finish_reason':None}]}
            self.wfile.write(('data: '+json.dumps(item,ensure_ascii=False)+'\n\n').encode()); self.wfile.flush()
            time.sleep(.35)
        self.wfile.write(b'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
        self.wfile.flush()

class Run:
    def __init__(self, args, data):
        env={k:v for k,v in os.environ.items() if not k.upper().startswith('QX_NOVELAI_')}
        self.proc = subprocess.Popen([args.node, str(Path(__file__).with_name('start.mjs')), '--upstream',str(args.upstream),'--data',str(data)],
            text=True, encoding='utf-8', stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            env={**env,'QX_NATIVE_AUDIT':'1'})
        self.logs, self.events = [], queue.Queue()
        def read():
            for line in self.proc.stdout:
                self.logs.append(line)
                if line.startswith('QX-NATIVE-READY '):
                    self.events.put(json.loads(line.split(' ',1)[1]))
            self.events.put(None)
        threading.Thread(target=read,daemon=True).start()

    def ready(self):
        try:
            value = self.events.get(timeout=20)
        except queue.Empty as error:
            raise AssertionError(f'Native startup did not signal ready: {self.logs[-20:]}') from error
        assert value is not None, self.logs
        assert value['pid'] == self.proc.pid
        return value

    def close(self, check=True):
        if self.proc.poll() is None:
            try: self.proc.stdin.write('stop\n'); self.proc.stdin.flush()
            except BrokenPipeError: pass
            try: self.proc.wait(12)
            except subprocess.TimeoutExpired:
                self.proc.kill(); self.proc.wait(5)
                if check: raise AssertionError('Native process timed out closing')
        if check: assert self.proc.returncode == 0, self.logs

def configure(page,url,model='a'):
    page.locator('a[data-page="models"]').click()
    page.locator('button[data-add]').last.click()
    page.locator('button[data-template="local"]').click()
    page.locator('#setting-providerName').fill('本机离线替身')
    page.locator('#setting-base_url').fill(url+'/v1')
    page.locator('#setting-name').fill('离线模型 '+model.upper())
    page.locator('#setting-model').fill('qx-offline-'+model)
    page.locator('#setting-context_window').fill('8192')
    page.locator('#setting-use').check()
    with page.expect_response(lambda r: r.url.endswith('/api/model-config') and r.request.method=='POST') as response:
        page.locator('#connection-save').click()
    assert response.value.ok, response.value.status
    expect(page.get_by_text('离线模型 '+model.upper(),exact=True).first).to_be_visible()

def assert_index(endpoint,args):
    with urllib.request.urlopen(endpoint['url']+'/__qx_native_ready',timeout=5) as f: assert json.load(f)==endpoint
    for route,name in [('/','index.html'),('/ui/memory.js','memory.js'),('/ui/styles.css','styles.css')]:
        with urllib.request.urlopen(endpoint['url']+route,timeout=5) as f:
            assert f.read() == (args.upstream/'core'/'ui'/name).read_bytes()
    authority=Path(__file__).with_name('qx-memory-authority.mjs').resolve().as_uri()
    command=f"const p=await import({json.dumps(authority)});const a=await p.prepareMemoryAuthority(process.argv[1]);a.close();process.stdout.write(a.consoleScript);"
    patched=subprocess.check_output([args.node,'--input-type=module','-e',command,str(args.upstream)])
    with urllib.request.urlopen(endpoint['url']+'/ui/app.js',timeout=5) as f:
        assert f.read() == patched
    try: urllib.request.urlopen(endpoint['url']+'/api/status',timeout=5)
    except urllib.error.HTTPError as error: assert error.code == 401
    else: raise AssertionError('Native console unexpectedly authenticated unauthenticated request')
    try: urllib.request.urlopen(urllib.request.Request(endpoint['url']+'/__qx_native_ready',headers={'Origin':'http://foreign.invalid'}),timeout=5)
    except urllib.error.HTTPError as error: assert error.code == 403
    else: raise AssertionError('Unexpected cross-origin runtime identity response')

def login(page, url):
    page.goto(url+'/#chat')
    page.locator('#login-form button[type="submit"]').click()
    expect(page.locator('#chat-input')).to_be_visible()

def screenshot(page,args,name):
    if args.screenshots: page.screenshot(path=str(args.screenshots/(name+'.png')),animations='disabled',full_page=True)

def turn(page,text):
    # Send exactly once to the real pinned browser-authenticated WebSocket, then
    # reload the actual native UI and verify persisted history. This exercises the
    # complete host and provider paths (not the browser keyboard event itself).
    received=page.evaluate("""async (text)=>{
      const current=await fetch('/api/session/current').then(r=>{
        if(!r.ok)throw Error('Current session unavailable');
        return r.json();
      });
      return new Promise((resolve,reject)=>{
        const ws=new WebSocket(location.origin.replace(/^http/,'ws')+'/ws/chat');
        const timer=setTimeout(()=>{ws.close();reject(Error('Native chat receipt timed out'));},16000);
        const done=(e)=>{clearTimeout(timer); ws.close(); e?reject(Error(e)):resolve(true);};
        ws.onopen=()=>ws.send(JSON.stringify({text,session:current.id,expectedSession:current.id,persona:'qx',
          clientMessageId:'web_'+crypto.randomUUID().replaceAll('-','')}));
        ws.onmessage=event=>{
          const row=JSON.parse(event.data);
          if(row.type==='done')done();
          if(row.type==='error')done('Native chat refused the synthetic turn');
        };
        ws.onerror=()=>done('Native chat socket failed');
      });
    }""",text)
    assert received
    page.reload()
    expect(page.locator('#messages')).to_contain_text(text,timeout=12000)
    expect(page.locator('#messages').get_by_text('虚构模型应答完成',exact=True).last).to_be_visible(timeout=12000)
    expect(page.locator('#send')).to_have_text('发送')

def clear_browser_data(ctx):
    ctx.clear_cookies()

def check_specialties(page,pane,url,data,args,settings):
    page.wait_for_function("() => typeof document.querySelector('iframe.extension-frame')?.contentDocument?.querySelector('[data-view=specialties]')?.onclick==='function'")
    pane.locator('[data-view=specialties]').click()
    pane.locator('[data-studio-dialog=studio-term]').click()
    pane.locator('#term-word').fill('纯本机夹具词')
    pane.locator('#term-meaning').fill('只用于这个离线验收的解释')
    pane.locator('#term-source').fill('测试人员自编')
    with page.expect_response(lambda r:r.url.endswith('/plugins/qx-life/specialties') and r.request.post_data_json.get('action')=='addTerm') as added:
        pane.locator('#term-form button').click()
    assert added.value.ok
    expect(pane.locator('#studio-term-status')).to_have_text('已保存到当前会话。')
    pane.locator('#studio-term [data-studio-close]').click()
    pane.locator('#word-query').fill('纯本机夹具词')
    pane.locator('#word-form button').click()
    expect(pane.locator('#word-results')).to_contain_text('离线验收的解释')
    pane.locator('[data-studio-dialog=studio-pack]').click()
    pack={'schema':'qx-local-terms/1','records':[
        {'term':'纯本机夹具词','definition':'绝不能覆盖旧释义','source':'本机验收'},
        {'term':'隔离验收新词','definition':'真实写入本机词库','source':'本机验收'}
    ]}
    pack_json=json.dumps(pack,ensure_ascii=False)
    pane.locator('#word-pack-text').click()
    page.keyboard.insert_text(pack_json)
    expect(pane.locator('#word-pack-text')).to_have_value(pack_json)
    assert pane.locator('#word-pack-form').evaluate("(el)=>typeof el.onsubmit==='function'")
    with page.expect_response(lambda r:r.url.endswith('/plugins/qx-life/specialties') and r.request.post_data_json.get('action')=='termPackPreview', timeout=10000) as preview:
        pane.get_by_role('button',name='预览词库包').press('Enter')
    assert preview.value.ok, preview.value.text()
    expect(pane.locator('#word-pack-preview')).to_contain_text('同名：保留原条目')
    expect(pane.locator('#word-pack-summary')).to_have_text('计划新增 1 条；同名条目不覆盖。')
    pane.locator('#word-pack-apply').click()
    expect(pane.locator('#word-pack-summary')).to_contain_text('已新增 1 条')
    screenshot(page,args,'09-本机词库导入')
    pane.locator('#studio-pack [data-studio-close]').click()
    pane.locator('#word-query').fill('隔离验收新词')
    pane.locator('#word-form button').click()
    expect(pane.locator('#word-results')).to_contain_text('真实写入本机词库')
    pane.locator('#word-query').fill('纯本机夹具词')
    pane.locator('#word-form button').click()
    expect(pane.locator('#word-results')).to_contain_text('离线验收的解释')
    settings['tests'].append('native UI dictionary pack previews, confirms, writes, and preserves manually authored term')
    pane.locator('#studio-tab-novel').click()
    pane.locator('#novel-prompt').fill('本机预览，不是真实出图')
    pane.get_by_role('button',name='预览一张图的请求').press('Enter')
    expect(pane.locator('#novel-status')).to_contain_text('nai-diffusion-5-full')
    pane.locator('#novel-status').scroll_into_view_if_needed()
    screenshot(page,args,'10-本机出图预览')
    expect(pane.locator('#novel-status')).to_contain_text('未启用实际出图，没有网络请求')
    draft=json.loads(pane.locator('#novel-draft-json').input_value())
    assert draft['draft']['model']=='nai-diffusion-5-full' and draft['draft']['prompt']=='本机预览，不是真实出图'
    assert len(draft['requestHash'])==64 and len(draft['requestId'])==36
    pane.get_by_role('button',name='预览一张图的请求').press('Enter')
    expect(pane.locator('#novel-status')).to_contain_text('未启用实际出图，没有网络请求')
    assert json.loads(pane.locator('#novel-draft-json').input_value())==draft
    pane.get_by_role('button',name='换个种子').click()
    expect(pane.locator('#novel-status')).to_contain_text('未启用实际出图，没有网络请求')
    assert json.loads(pane.locator('#novel-draft-json').input_value())['requestId']!=draft['requestId']
    pane.locator('#novel-prompt').fill('修改草案不继承旧请求')
    expect(pane.locator('#novel-draft-json')).to_be_hidden()
    assert pane.locator('#novel-generate').count()==0
    art_route=url+'/plugins/qx-life/novel-art'
    identity=page.request.post(art_route,data={'action':'locate'}).json()
    assert not identity['enabled']
    refused=page.request.post(art_route,data={'action':'run','session':identity['session'],'id':'fake','confirmed':True})
    assert refused.status==409
    assert not (data/'host'/'qx-novel-art-v08.sqlite').exists()
    old_library=data.parent/'synthesized-novel-library'
    (old_library/'codex').mkdir(parents=True)
    for name,value in {
      'library.json':{'styles':[{'id':'dusk','name':'合成晚霞水彩','tags':'dusk watercolor'}],'characters':[],'templates':[]},
      'codex/index.json':{'total':1,'uniqueTags':1,'groups':[{'slug':'场景','name':'场景','count':1}]},
      'codex/场景.json':{'group':'场景','items':[{'title':'晚霞测试词','tags':'dusk'}]},
      'codex/tags.json':{'total':1,'items':[{'tag':'dusk','count':1}]},
    }.items():
        (old_library/name).write_text(json.dumps(value,ensure_ascii=False),encoding='utf-8')
    expect(pane.locator('#novel-catalog-status')).to_contain_text('还没有导入')
    pane.locator('[data-studio-dialog=studio-catalog-import]').click()
    pane.locator('#novel-catalog-directory').fill(str(old_library))
    pane.locator('#novel-catalog-import button').click()
    expect(pane.locator('#novel-catalog-import-status')).to_contain_text('尚未写入')
    body=pane.locator('body')
    body.evaluate("""body => {
      const original=window.fetch;
      window.fetch=async (...args)=>{
        const result=await original(...args);
        if(JSON.parse(args[1]?.body||'{}').action==='catalogImport'){
          await new Promise(done=>{
            window.releaseImport=done;
            body.dataset.qxImportHeld=String(result.ok);
          });
        }
        return result;
      };
      window.restoreImportFetch=()=>{window.fetch=original;delete window.restoreImportFetch;};
    }""")
    try:
        pane.locator('#novel-catalog-apply').click()
        # The browser holds only the response to the actual write, not the write itself.
        expect(body).to_have_attribute('data-qx-import-held','true')
        expect(pane.locator('#novel-catalog-import-status')).to_contain_text('正在保存')
        assert (data/'qx-novel-library-v1'/'manifest.json').is_file()
        pane.locator('#studio-catalog-import [data-studio-close]').click()
        pane.locator('#novel-catalog-kind').select_option('styles')
        expect(pane.locator('#novel-catalog-list')).to_contain_text('合成晚霞水彩')
        body.evaluate("() => {window.releaseImport();delete window.releaseImport;}")
        pane.locator('[data-studio-dialog=studio-catalog-import]').click()
        expect(pane.locator('#novel-catalog-import-status')).to_contain_text('已导入')
        pane.locator('#studio-catalog-import [data-studio-close]').click()
        expect(pane.locator('#novel-catalog-list')).to_contain_text('合成晚霞水彩')
    finally:
        body.evaluate("() => {window.releaseImport?.();delete window.releaseImport;window.restoreImportFetch();}")
    settings['tests'].append('search during a committed catalog import does not conceal its success receipt')
    settings['tests'].append('native UI previews NovelAI V5, preserves or clears a scoped handoff as needed, and denies paid submits')

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--upstream',type=Path,required=True)
    ap.add_argument('--node',default='node')
    ap.add_argument('--chromium',default=shutil.which('chromium'))
    ap.add_argument('--screenshots',type=Path)
    ap.add_argument('--output',type=Path)
    ap.add_argument('--specialties-only',action='store_true',help='Isolated native UI evidence for dictionary and local-only art preview; not a full browser regression')
    args=ap.parse_args()
    args.upstream=args.upstream.resolve()
    if args.screenshots:args.screenshots.mkdir(parents=True,exist_ok=True)
    started=time.monotonic()
    settings={'success':False,'tests':[],'platform':os.name,'engine':'Chromium/Playwright, real pinned WhaleLife; local HTTP/SSE fixture only'}
    model=http.server.ThreadingHTTPServer(('127.0.0.1',0),Model)
    threading.Thread(target=model.serve_forever,daemon=True).start()
    mock_url='http://127.0.0.1:'+str(model.server_port)
    app=None
    try:
        with tempfile.TemporaryDirectory(prefix='qx-native-e2e-') as work,sync_playwright() as p, ExitStack() as cleanup:
            data=Path(work)/'native-data'
            cold=time.monotonic()
            app=Run(args,data)
            cleanup.callback(app.close,False)
            endpoint=app.ready()
            settings['coldStartSeconds']=round(time.monotonic()-cold,3)
            url=endpoint['url']
            assert_index(endpoint,args)
            settings['tests'].append('byte-identical upstream HTML/CSS/JS, identity origin rejection, native auth')
            locked=Run(args,data)
            try:
                assert locked.proc.wait(5)==4, locked.logs
            finally:locked.close(False)
            settings['tests'].append('second runtime refuses same native data')
            browser=p.chromium.launch(executable_path=args.chromium or None,headless=True,args=['--no-sandbox','--disable-background-networking','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader'])
            ctx=browser.new_context(viewport={'width':1440,'height':900})
            # UI can request an upstream update catalog. In acceptance only this fixture and
            # pinned native console may be reached. Browser deliberately has no external network.
            ports={urlparse(url).port,model.server_port}
            def offline(route):
                parsed=urlparse(route.request.url)
                if parsed.hostname=='127.0.0.1' and parsed.port in ports: route.continue_()
                else: route.abort()
            ctx.route('**/*',offline)
            page=ctx.new_page()
            page.set_default_timeout(8000)
            sockets=[]
            frames=[]
            page.qx_test_frames=frames
            def ws(sock):
                sockets.append(sock.url)
                if sock.url.endswith('/ws/chat'):sock.on('framereceived',lambda frame:frames.append(json.loads(frame)))
            page.on('websocket',ws)
            login(page,url)
            assert page.locator('#content h1').inner_text()=='和千星聊聊'
            if args.specialties_only:
                settings['scope']='specialties-only'
                page.get_by_role('link',name='千星生活').click()
                pane=page.frame_locator('iframe.extension-frame')
                expect(page.locator('iframe.extension-frame')).to_be_visible()
                check_specialties(page,pane,url,data,args,settings)
                ctx.close()
                browser.close()
                app.close()
                settings['tests'].append('owned native host exited and lock released')
                settings['success']=True
                return
            configure(page,mock_url)
            page.locator('a[data-page="chat"]').click()
            first=page.request.get(url+'/api/session/current').json()['id']
            turn(page,'QX fixture one: 会话一的专用标记')
            assert any(s.endswith('/ws/chat') for s in sockets)
            assert [f.get('text') for f in frames if f.get('type')=='chunk']==['虚构模型','应答完成'], frames
            assert any(f.get('type')=='done' for f in frames)
            assert [r['model'] for r in requests if r.get('stream')][-1]=='qx-offline-a'
            assert '千星' in str(requests[-1]['messages'])
            settings['tests'].append('native provider form, default binding, real chat WebSocket and streamed local reply')
            screenshot(page,args,'01-原生对话')
            canary='qx.reviewed.note.canary.154'
            def review(action,session=first,extra=None,expected=200):
                value={'action':action}
                if action!='locate': value['session']=session
                if extra: value.update(extra)
                response=page.request.post(url+'/plugins/qx-life/memory',data=value)
                assert response.status==expected, response.status
                return response.json()
            assert review('locate')['session']==first
            review('candidate',extra={'text':'稀有书签 '+canary,'origin':'local-browser-fixture','importance':5})
            turn(page,'稀有书签在候选阶段是否有效？')
            assert canary not in str(requests[-1]['messages'])
            record=review('read')['notes'][0]
            review('approve',extra={'id':record['id'],'rev':record['rev']})
            turn(page,'稀有书签在批准阶段是什么？')
            assert canary in str(requests[-1]['messages'])

            page.locator('a[data-page="bindings"]').click()
            screenshot(page,args,'02-原生使用设置')
            page.locator('#new-session').click()
            expect(page.locator('#active-session option')).to_have_count(2)
            second=page.request.get(url+'/api/session/current').json()['id']
            assert first!=second
            page.locator('a[data-page="chat"]').click()
            expect(page.locator('#messages')).not_to_contain_text('会话一的专用标记')
            turn(page,'QX fixture two: 会话二的专用标记')
            assert '会话一的专用标记' not in str(requests[-1]['messages'])
            assert canary not in str(requests[-1]['messages'])
            review('read',expected=409)
            assert review('read',session=second)['notes']==[]
            page.reload()
            expect(page.locator('#messages')).to_contain_text('会话二的专用标记')
            with page.expect_response(lambda r:'/api/session?id=' in r.url):
                page.locator('a[data-page="bindings"]').click()
            # Wait for upstream's hash-change sync to finish repainting its form.
            page.wait_for_load_state('networkidle')
            page.locator('#active-session').select_option(first)
            expect(page.locator('#apply-session')).to_be_enabled()
            with page.expect_response(lambda r:r.url.endswith('/api/session/current') and r.request.method=='POST') as switch:
                page.locator('#apply-session').press('Enter')
            assert switch.value.ok
            page.locator('a[data-page="chat"]').click()
            expect(page.locator('#messages')).to_contain_text('会话一的专用标记')
            expect(page.locator('#messages')).not_to_contain_text('会话二的专用标记')
            settings['tests'].append('native create/switch/history/reload and no cross-session fixture text')
            record=review('read')['notes'][0]
            review('forget',extra={'id':record['id'],'rev':record['rev']})
            turn(page,'稀有书签撤回以后还能查到吗？')
            assert canary not in str(requests[-1]['messages'])
            settings['tests'].append('real context provider: pending not injected, approved only in owning session, and revoked absent')
            configure(page,mock_url,'b')
            page.locator('a[data-page="chat"]').click()
            turn(page,'模型切换的合成验证')
            assert requests[-1]['model']=='qx-offline-b' and '千星' in str(requests[-1]['messages'])
            assert '会话一的专用标记' in str(requests[-1]['messages'])
            settings['tests'].append('model B selected in native UI; same persona and session history')
            assert page.request.post(url+'/api/console/startup',data={'openBrowserOnStart':True}).ok
            page.locator('a[data-page="personas"]').click()
            expect(page.locator('#persona-prompt-text')).to_be_visible()
            expect(page.locator('#persona-prompt-text')).to_have_value(re.compile('你是千星'))
            screenshot(page,args,'03-原生人格')
            page.locator('[data-new-persona]').click()
            page.locator('#persona-form input[name="name"]').fill('离线第二人格')
            page.locator('#persona-prompt-text').fill('仅用于测试：这是未启用的合成人格。')
            with page.expect_response(lambda r:r.url.endswith('/api/persona/config') and r.request.method=='POST') as ps:
                page.locator('#persona-form button[value="save"]').click()
            assert ps.value.ok
            expect(page.locator('#content')).to_contain_text('离线第二人格')
            page.locator('a[data-page="memory"]').click()
            unified=page.frame_locator('iframe[src*="private-memory"]')
            expect(unified.locator('#view-memory')).to_be_visible()
            expect(unified.locator('#private-search')).to_be_visible()
            expect(page.locator('#memory-facts')).to_have_count(0)
            screenshot(page,args,'04-原生记忆')
            page.locator('a[data-page="chat"]').click()
            tz=timezone(timedelta(hours=8))
            soon=datetime.now(tz).strftime('%Y-%m-%d %H:%M')
            later=(datetime.now(tz)+timedelta(hours=2)).strftime('%Y-%m-%d %H:%M')
            turn(page,'约定 '+later+' 合成对话约定')
            turn(page,'改约定 合成对话约定 到 '+(datetime.now(tz)+timedelta(hours=3)).strftime('%Y-%m-%d %H:%M'))
            page.get_by_role('link',name='千星生活').click()
            pane=page.frame_locator('iframe.extension-frame')
            expect(page.locator('iframe.extension-frame')).to_be_visible()
            expect(pane.locator('h1')).to_have_text('今天和千星')
            expect(pane.locator('#agenda')).to_contain_text('合成对话约定')
            assert page.request.post(url+'/plugins/qx-life/world',data={'action':'policy','paused':False,'quietStart':'00:00','quietEnd':'00:00','rev':0}).ok
            pane.locator('#new-plan').click()
            pane.locator('#plan-title').fill('合成本机回顾样例')
            pane.locator('#plan-time').fill(soon.replace(' ','T'))
            pane.locator('#plan-form button[type=submit]').click()
            expect(pane.locator('#agenda')).to_contain_text('合成本机回顾样例')
            with page.expect_response(lambda r:r.url.endswith('/plugins/qx-life/world') and r.request.post_data_json.get('action')=='complete') as complete:
                pane.locator('#agenda li').filter(has_text='合成本机回顾样例').get_by_role('button',name='确认完成').click()
            assert complete.value.ok and complete.value.json()['evidenceSaved'] is True
            expect(pane.locator('#recent')).to_contain_text('你确认完成')
            assert any(n.get('derived') and n.get('origin')=='本机约定完成凭据' and '合成本机回顾样例' not in n['text'] for n in review('read')['notes'])
            fail_title='合成写入失败样例'
            world_url=url+'/plugins/qx-life/world'
            plan=page.request.post(world_url,data={'action':'plan','title':fail_title,'dueAt':int(datetime.now(timezone.utc).timestamp()*1000)-5000})
            assert plan.ok
            planned=plan.json()
            row=next(r for r in planned['world']['activities'] if r['title']==fail_title)
            with closing(sqlite3.connect(data/'qx-memory.sqlite')) as db, db:
                db.execute("CREATE TRIGGER fail_completion_link BEFORE INSERT ON qx_source_links BEGIN SELECT RAISE(ABORT,'SYNTHETIC_PRIVATE_CANARY'); END")
                db.commit()
                try:
                    reply=page.request.post(world_url,data={'action':'complete','id':row['id'],'rev':row['rev'],'session':planned['session']})
                    assert reply.ok,reply.text()
                    observed=reply.json()
                    assert observed['evidenceSaved'] is False
                    assert 'SYNTHETIC_PRIVATE_CANARY' not in reply.text()
                    assert next(r for r in observed['world']['activities'] if r['id']==row['id'])['state']=='completed'
                finally:
                    db.execute("DROP TRIGGER fail_completion_link")
            screenshot(page,args,'05-千星生活-1440')
            pane.locator('[data-view=journal]').click()
            pane.locator('#review').click()
            expect(pane.locator('#diaries')).to_contain_text('从本地凭据回顾')
            page.set_viewport_size({'width':1920,'height':1080})
            screenshot(page,args,'06-生活日记-1920')
            pane.locator('[data-view=room]').click()
            expect(pane.locator('#room-now')).not_to_have_text('')
            page.set_viewport_size({'width':1280,'height':720})
            room=pane.frame_locator('#room-stage iframe')
            canvas=room.locator('#room')
            expect(canvas).to_have_attribute('data-drawn','true',timeout=25000)
            expect(room.locator('#state')).not_to_have_text('正在读取状态')
            assert canvas.evaluate("(el)=>el.getContext('webgl2')!==null")
            screenshot(page,args,'07-原版渲染小屋-1280')
            assert page.locator('iframe.extension-frame').evaluate("(el) => el.contentDocument.documentElement.scrollWidth <= el.clientWidth + 2")
            check_specialties(page,pane,url,data,args,settings)
            assert pane.locator('#room-stage iframe').count()==0
            pane.locator('[data-view=preferences]').click()
            pane.locator('[data-qx-nav=preferences] [data-qx-select=planner]').click()
            expect(pane.locator('#planner-form')).to_be_visible()
            expect(pane.locator('#planner-model option')).to_have_count(3)
            pane.locator('#planner-model').select_option(label='离线模型 B')
            pane.locator('#planner-enabled').check()
            pane.locator('#planner-form button').click()
            expect(pane.locator('#planner-status')).to_have_text('规划设置已保存。')
            pane.locator('#planner-run').click()
            expect(pane.locator('#planner-rows')).to_contain_text('本机替身建议留出休息时间')
            assert '合成本机回顾样例' not in json.dumps(requests[-1],ensure_ascii=False)
            assert '会话一的专用标记' not in json.dumps(requests[-1],ensure_ascii=False)
            before=page.request.post(url+'/plugins/qx-life/world',data={'action':'read'}).json()['world']['activities']
            assert not any(x['title']=='本机替身建议留出休息时间' for x in before)
            pane.get_by_role('button',name='接受建议').click()
            pane.get_by_role('button',name='将这项加入安排').click()
            expect(pane.locator('#planner-status')).to_have_text('已把此项写成待办，未标为完成。')
            after=page.request.post(url+'/plugins/qx-life/world',data={'action':'read'}).json()['world']['activities']
            assert any(x['title']=='本机替身建议留出休息时间' and x['state']=='scheduled' for x in after)
            screenshot(page,args,'08-本机模型计划建议')
            model_id=list(page.request.get(url+'/api/model-config').json()['models'])[-1]['id']
            assert page.request.post(url+'/api/session/current',data={'id':second}).ok
            forbidden=page.request.post(url+'/plugins/qx-life/planner',data={'action':'configure','session':second,'enabled':True,
                'automatic':False,'model':model_id,'rev':0,'confirmLocal':True})
            assert forbidden.status==409 and '已绑定' in forbidden.json()['error']
            assert page.request.post(url+'/api/session/current',data={'id':first}).ok
            with page.expect_response(lambda r:r.url.endswith('/plugins/qx-life/connections') and r.request.post_data_json.get('action')=='startRunner') as runner:
                pane.locator('[data-qx-nav=preferences] [data-qx-select=runner]').click()
                expect(pane.locator('#runner-start')).to_be_visible()
                pane.locator('#runner-start').click()
                pane.locator('#runner-credentials > summary').click()
            assert runner.value.ok
            credentials=runner.value.json()['result']
            runner_url,runner_token=credentials['url'],credentials['token']
            ports.add(urlparse(runner_url).port)
            expect(pane.locator('#runner-task')).to_be_visible()
            pane.locator('#runner-title').fill('合成工程任务')
            pane.locator('#runner-brief').fill('只检查示例文档结构')
            pane.locator('#runner-task button').click()
            expect(pane.locator('#runner-status')).to_contain_text('已入队')
            headers={'Authorization':'Bearer '+runner_token}
            claim=page.request.post(runner_url+'/qx/v1/claim',headers=headers,data={'worker':'fixture-worker','claimId':'fixture-claim'})
            assert claim.ok and claim.json()['value']['task']['title']=='合成工程任务'
            claimed=claim.json()['value']['task']['id']
            finish=page.request.post(runner_url+'/qx/v1/complete',headers=headers,data={
              'id':claimed,'worker':'fixture-worker','claimId':'fixture-claim','status':'succeeded','summary':'合成执行端回执'})
            assert finish.ok
            pane.locator('#runner-check button').click()
            expect(pane.locator('#runner-status')).to_contain_text('合成执行端回执')
            pane.locator('#runner-stop').click()
            expect(pane.locator('#runner-status')).to_have_text('接收端已停止。')
            settings['tests'].append('actual native host World Room WebGL frame and teardown, loopback planner requires approval, owner runner yields authenticated receipt')
            page.locator('a[data-page="chat"]').click()
            turn(page,'取消约定 合成对话约定')
            updated=page.request.post(url+'/plugins/qx-life/world',data={'action':'read'}).json()['world']['activities']
            assert any(x['title']=='合成对话约定' and x['state']=='cancelled' for x in updated)
            settings['tests'].append('native UI plus owner chat create/change/cancel, receipt diary, responsive cottage and isolated offline dictionary')
            unauth=ctx.request
            assert page.request.post(url+'/api/console/access',data={'lanEnabled':True}).status==403
            clear_browser_data(ctx)
            assert unauth.post(url+'/plugins/qx-life/data',data={'action':'read'}).status==401
            owner_config=(data/'host'/'config'/'config.json').read_bytes()
            owner_persona=(data/'host'/'memory'/'personas'/'qx.md').read_bytes()
            page.close()
            app.close(); app=None
            assert not (data/'native-runtime.lock').exists() and not (data/'native-runtime.json').exists()
            audit=json.loads((data/'request-audit.json').read_bytes())
            model_rows=[x for x in audit['rows'] if x['stage']=='host-chat-before-provider-serialization']
            assert any(x['modelChanged'] and x['modelRevision']==2 for x in model_rows)
            assert audit['rows'] and '会话一的专用标记' not in str(audit) and 'qx-offline-a' not in str(audit) and canary not in str(audit)
            app=Run(args,data);cleanup.callback(app.close,False);new=app.ready()
            assert new['instance']!=endpoint['instance']
            ports.add(urlparse(new['url']).port)
            assert (data/'host'/'config'/'config.json').read_bytes()==owner_config
            assert (data/'host'/'memory'/'personas'/'qx.md').read_bytes()==owner_persona
            page=ctx.new_page()
            login(page,new['url'])
            expect(page.locator('#messages')).to_contain_text('会话一的专用标记')
            expect(page.locator('.chat-header')).to_contain_text('离线模型 B')
            assert page.request.get(new['url']+'/api/session/current').json()['id']==first
            assert any(x['name']=='离线第二人格' for x in page.request.get(new['url']+'/api/model-config').json()['personas'])
            browser.close()
            app.close();app=None
            assert not (data/'native-runtime.lock').exists() and not (data/'native-runtime.json').exists()
            settings['tests'].append('restart restores selected session, history, persona and model; redacted audit; graceful lock release')
            settings['success']=True
    finally:
        try:
            if app: app.close(False)
        finally:
            model.shutdown();model.server_close()
            settings['wallSeconds']=round(time.monotonic()-started,3)
            if args.output:args.output.write_text(json.dumps(settings,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
            print(json.dumps(settings,ensure_ascii=False))
if __name__=='__main__': main()
