"""Run on Chromium (CHROMIUM=/path optional). Uses native UI files and synthetic registry state, no credentials/network."""
import copy, json, os, subprocess, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

HERE = Path(__file__).resolve()
CODE = HERE.parents[1] / 'native-life'
PAGES = {'life.html','life.css','life.js',*(p.name for p in CODE.glob('*-ui.js'))}
OUT = Path(os.environ.get('QX_UI_PROOF', '/tmp/qx-ui-proof'))
PREFIX = '/plugins/qx-life/'
CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-src 'self'; frame-ancestors 'self'"
BASE = {'id':'sample.notes','name':'合成便签插件','description':'用于无外部服务的能力验收。','version':'1.0.0','state':'enabled','rev':1,'capabilities':[{'id':'notes.compose','title':'整理一则便签','description':'仅在当前测试对话整理合成内容。'}]}
WORLD = {'session':'synthetic','world':{'now':1711200000000,'nextAt':None,'timeZone':'Asia/Shanghai','state':'available','activities':[],'events':[],'diaries':[],'policy':{'paused':False,'quietStart':'23:00','quietEnd':'07:00'}}}
ROOT = Path(os.environ.get('QX_REGISTRY', HERE.parents[1]/'registry-v10'))
backend = None
def actual(op):
    backend.stdin.write(json.dumps(op)+'\n')
    backend.stdin.flush()
    return json.loads(backend.stdout.readline())
requests = []
module = copy.deepcopy(BASE)
grants = []
fail = False

class Server(BaseHTTPRequestHandler):
    def log_message(self,*a): pass
    def reply(self, code, content, content_type):
        self.send_response(code)
        self.send_header('Content-Type',content_type)
        self.send_header('Content-Security-Policy',CSP)
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Content-Length',str(len(content)))
        self.end_headers()
        self.wfile.write(content)
    def do_GET(self):
        name=urlparse(self.path).path.removeprefix(PREFIX)
        if name in PAGES:
            mime={'html':'text/html','css':'text/css','js':'text/javascript'}
            self.reply(200,(CODE/name).read_bytes(),mime[name.rsplit('.',1)[-1]]+'; charset=utf-8')
        else:
            self.reply(404,b'', 'text/plain')
    def do_POST(self):
        global fail
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        path=urlparse(self.path).path.removeprefix(PREFIX)
        action=body.get('action')
        if path=='world':
            result=WORLD
        elif path=='registry' and backend:
            requests.append(body)
            if action=='pause' and fail:
                result=actual({**body,'rev':-1})
                fail=False
            else:
                result=actual(body)
            if result.get('error'):
                self.reply(result.pop('status',400),json.dumps(result).encode(),'application/json; charset=utf-8')
                return
        elif path=='registry':
            requests.append(body)
            if action=='locate':
                result={'session':'synthetic'}
            else:
                assert body['session']=='synthetic'
                if action=='read':
                    result={'modules':[module], 'grants':grants, 'receipts':[]}
                else:
                    assert body['confirm'] is True
                    assert action=='install' or (body['module']==module['id'] and body['rev']==module['rev'])
                    if fail:
                        fail=False
                        self.reply(409,json.dumps({'error':'状态已经变化，请重新确认。'},ensure_ascii=False).encode(),'application/json; charset=utf-8')
                        return
                    if action=='grant':
                        grants.append({'module':module['id'],'capability':body['capability']})
                    elif action=='revoke':
                        grants.clear()
                    elif action in {'pause','enable','disable','uninstall'}:
                        module['state']={'pause':'paused','enable':'enabled','disable':'disabled','uninstall':'uninstalled'}[action]
                    elif action in {'install','upgrade'}:
                        module.update(body['manifest'])
                        module['state']='disabled'
                    else:
                        raise AssertionError(action)
                    module['rev']+=1
                    result={'ok':True}
        else:
            result={}
        self.reply(200,json.dumps(result,ensure_ascii=False).encode(),'application/json; charset=utf-8')

def main():
    global fail, backend
    if ROOT.is_dir():
        backend=subprocess.Popen(['node',str(HERE.with_name('registry-browser-fixture.mjs')),str(ROOT)],
                                 stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf-8')
    OUT.mkdir(parents=True, exist_ok=True)
    server=ThreadingHTTPServer(('127.0.0.1',0),Server)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    URL=f'http://127.0.0.1:{server.server_port}'
    with sync_playwright() as playwright:
        browser=playwright.chromium.launch(executable_path=os.environ.get('CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox'])
        for w,h,scale,scheme in [(1280,720,1,'light'),(1440,900,1,'dark'),(1920,1080,2,'light'),(480,540,1,'dark')]:
            module.clear()
            module.update(copy.deepcopy(BASE))
            grants.clear()
            manifest=actual({'action':'reset'})['manifest'] if backend else BASE
            cap='计算文字长度' if backend else '整理一则便签'
            page=browser.new_page(viewport={'width':w,'height':h},device_scale_factor=scale,color_scheme=scheme)
            errors, outbound=[],[]
            page.on('pageerror',lambda e: errors.append(str(e)))
            page.on('request',lambda req: outbound.append(req.url) if not req.url.startswith(URL+'/') else None)
            page.route('**/*',lambda route: route.continue_() if route.request.url.startswith(URL+'/') else route.abort())
            page.goto(URL+PREFIX+'life.html')
            expect(page.locator('#mode')).to_have_text('本机生活')
            nav=page.get_by_role('button',name='能力',exact=True)
            nav.focus()
            page.keyboard.press('Enter')
            expect(nav).to_have_attribute('aria-pressed','true')
            expect(page.get_by_role('heading',name='合成便签插件')).to_be_visible()
            page.get_by_text('权限与能力',exact=False).click()
            expect(page.get_by_text('未授权',exact=True).first).to_be_visible()
            page.get_by_role('button',name='授权 '+cap,exact=True).click()
            expect(page.get_by_role('dialog')).to_be_visible()
            expect(page.get_by_role('button',name='返回',exact=True)).to_be_focused()
            page.keyboard.press('Escape')
            expect(page.get_by_role('dialog')).to_be_hidden()
            assert not grants
            page.get_by_role('button',name='授权 '+cap,exact=True).click()
            page.get_by_role('dialog').get_by_role('button',name='授权',exact=True).click()
            expect(page.get_by_text('已授权',exact=True)).to_be_visible()
            expect(page.get_by_role('button',name='撤回授权 '+cap)).to_be_focused()
            if backend:
                page.get_by_label('输入文字').fill('冬日')
                page.get_by_role('button',name='本机执行').click()
                expect(page.get_by_text('字符 2 个，非空行 1 行。')).to_be_visible()
            assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
            page.screenshot(path=str(OUT/f'{w}x{h}-{scheme}-synthetic.png'),full_page=True)
            fail=True
            page.get_by_role('button',name='暂停 合成便签插件').click()
            page.get_by_role('dialog').get_by_role('button',name='暂停').click()
            expect(page.locator('#registry-feedback')).to_have_text(('插件状态已经变化，请重新确认。' if backend else '状态已经变化，请重新确认。'))
            expect(page.get_by_text('已启用',exact=True)).to_be_visible()
            page.get_by_role('button',name='暂停 合成便签插件').click()
            page.get_by_role('dialog').get_by_role('button',name='暂停').click()
            expect(page.get_by_text('已暂停',exact=True)).to_be_visible()
            page.get_by_role('button',name='停用 合成便签插件').click()
            page.get_by_role('dialog').get_by_role('button',name='停用').click()
            expect(page.get_by_text('已停用',exact=True)).to_be_visible()
            page.get_by_role('button',name='卸载 合成便签插件').click()
            page.get_by_role('dialog').get_by_role('button',name='卸载').click()
            expect(page.get_by_text('还没有可管理的插件。')).to_be_visible()
            page.get_by_text('安装本地声明式插件').click()
            page.locator('#registry-file').set_input_files({'name':'synthetic.json','mimeType':'application/json','buffer':json.dumps(manifest).encode()})
            page.get_by_role('button',name='检查清单').click()
            expect(page.get_by_role('dialog')).to_be_visible()
            page.get_by_role('dialog').get_by_role('button',name='安装').click()
            expect(page.get_by_role('heading',name='合成便签插件')).to_be_visible()
            page.get_by_role('button',name='今天',exact=True).click()
            expect(page.get_by_role('heading',name='能力管理')).to_be_hidden()
            assert page.locator('#registry-modules li').count()==0
            assert not errors, errors
            assert not outbound, outbound
            page.close()
        browser.close()
    server.shutdown()
    if backend:
        backend.stdin.close()
        assert backend.wait(timeout=3)==0
    print(json.dumps({'ok':True,'source':'native-life files','backend':'actual registry on synthetic SQLite memory via fixture (not real host)' if backend else 'synthetic route fixture (not real host)','viewports':[1280,1440,1920,480],'screenshots':str(OUT),'requests':len(requests)}))

if __name__=='__main__':
    main()
