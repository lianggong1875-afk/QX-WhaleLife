from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import importlib.util,os,json,tempfile,threading,http.server,types,sys
sys.dont_write_bytecode=True
project=Path(__file__).resolve().parent.parent
native=project/'native-runtime'/'test-native.py'
spec=importlib.util.spec_from_file_location("native",native)
k=importlib.util.module_from_spec(spec);spec.loader.exec_module(k)
provider=http.server.ThreadingHTTPServer(('127.0.0.1',0), k.Model)
threading.Thread(target=provider.serve_forever,daemon=True).start()
mock='http://127.0.0.1:'+str(provider.server_port)
args=types.SimpleNamespace(node=os.environ.get('NODE','node'),upstream=Path(os.environ['WHALELIFE_ROOT']))
results=[]
with tempfile.TemporaryDirectory() as td,sync_playwright() as pw:
    folder=Path(td)/'合成资料'
    folder.mkdir()
    (folder/'一批记忆.jsonl').write_text(json.dumps({'kind':'identity','text':'我的合成别名是苗圃星','status':'current','source':'试验出处'},ensure_ascii=False),encoding='utf-8')
    (folder/'盲测题集.txt').write_text('仅合成问题',encoding='utf-8')
    host=k.Run(args,Path(td)/'data')
    try:
        url=host.ready()['url']
        browser=pw.chromium.launch(executable_path=os.environ['CHROMIUM'], args=['--no-sandbox'])
        page=browser.new_page(viewport={'width':1440,'height':950},locale='zh-CN')
        page.set_default_timeout(8000)
        page.route('**/*',lambda route: route.continue_() if route.request.url.startswith(url+'/') or route.request.url.startswith(mock+'/') else route.abort())
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        k.login(page,url)
        k.configure(page,mock,'a')
        results.append('WhaleLife login and native model form')
        def life():
            page.get_by_role('link',name='千星生活').click()
            area=page.frame_locator('iframe.extension-frame')
            expect(area.locator('#mode')).not_to_have_text('正在连接')
            return area
        area=life()
        area.locator('#go-private').click()
        expect(area.locator('#private-choose')).to_be_enabled()
        with page.expect_file_chooser() as choice:
            area.locator('#private-choose').click()
        choice.value.set_files(folder)
        expect(area.locator('#private-summary')).to_contain_text('1 条现行')
        area.locator('#private-confirm').click()
        expect(area.locator('#private-result')).to_contain_text('核对通过')
        results.append('actual embedded plugin: folder chooser, exclude blind test, one-confirm durable import')
        if os.environ.get('QX_NATIVE_PRIVATE_SCREENSHOT'):
            page.screenshot(path=os.environ['QX_NATIVE_PRIVATE_SCREENSHOT'])
        page.locator('a[data-page=chat]').click()
        expect(page.locator('#send')).to_be_enabled()
        msg='你的名字和别名是什么？'
        page.locator('#chat-input').click()
        page.keyboard.insert_text(msg)
        expect(page.locator('#chat-input')).to_have_value(msg)
        page.locator('#send').click()
        expect(page.locator('#messages')).to_contain_text('虚构模型应答完成',timeout=12000)
        calls=[r for r in k.requests if r.get('stream')]
        assert calls and len(calls)==1,len(calls)
        assert '苗圃星' in json.dumps(calls[0]['messages'],ensure_ascii=False)
        results.append('actual native #chat-input and #send UI, one local wire call with identity, visible SSE response')
        area=life()
        area.locator('#go-private').click()
        expect(area.locator('#private-state')).to_contain_text('已收录 1 条')
        area.locator('#private-sources summary').click()
        expect(area.locator('#private-hits')).to_contain_text('试验出处')
        results.append('actual latest source visible in owner pane')
        area.locator('#private-cloud-link').click()
        expect(area.locator('#cloud-base')).to_have_value('https://api.siliconflow.cn/v1')
        area.locator('#life-auto-memory').check()
        area.locator('#life-auto-save').click()
        expect(area.locator('#life-auto-status')).to_contain_text('已保存')
        area.locator('[data-view=specialties]').click()
        area.locator('[data-studio-dialog=studio-public]').click()
        expect(area.locator('#bili-limit')).to_have_value('20')
        area.locator('#bili-enabled').check()
        area.locator('#bili-limit').fill('4')
        area.locator('#bili-save').click()
        expect(area.locator('#bili-usage')).to_contain_text('0 / 4')
        expect(area.locator('#bili-agree')).to_be_hidden()
        area.locator('#bili-enabled').uncheck()
        area.locator('#bili-save').click()
        expect(area.locator('#bili-agree')).to_be_visible()
        results.append('real native private settings and owner Bili grant/revoke without queries')
        assert not errors, errors
        browser.close()
    finally:
        host.close(False)
        provider.shutdown()
        print(json.dumps({'ok':len(results)==5,'steps':results,'synthetic':True},ensure_ascii=False))
