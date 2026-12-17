"""Offline Chromium smoke: installed WhaleLife plugin using synthetic local records."""
from pathlib import Path
from types import SimpleNamespace
import json, os, runpy, tempfile
from playwright.sync_api import sync_playwright, expect

here = Path(__file__).resolve().parent.parent
native = runpy.run_path(str(here / 'native-runtime' / 'test-native.py'))
args = SimpleNamespace(node=os.environ.get('NODE','node'),
                       upstream=Path(os.environ['WHALELIFE_ROOT']).resolve(), screenshots=None)
with tempfile.TemporaryDirectory(prefix='qx-specialties-') as directory, sync_playwright() as pw:
    data = Path(directory) / 'synthetic'
    host = native['Run'](args, data)
    try:
        root = host.ready()['url']
        browser = pw.chromium.launch(executable_path=os.environ['CHROMIUM'],args=['--no-sandbox','--disable-background-networking'])
        page = browser.new_page(viewport={'width':1280,'height':900}, locale='zh-CN')
        page.set_default_timeout(8000)
        page.route('**/*',lambda route: route.continue_() if route.request.url.startswith(root+'/') else route.abort())
        errors=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        native['login'](page,root)
        page.get_by_role('link',name='千星生活').click()
        panel=page.frame_locator('iframe.extension-frame')
        results={'tests':[]}
        native['check_specialties'](page,panel,root,data,args,results)
        panel.locator('summary').filter(has_text='此会话的功能开关').click()
        for feature in ['meme','bili','novel']:
            panel.locator('#feature-'+feature).uncheck()
        panel.locator('#feature-save').click()
        expect(panel.locator('#feature-status')).to_have_text('本会话设置已保存。')
        for feature in ['meme','bili','novel']:
            expect(panel.locator('#feature-box-'+feature)).to_be_hidden()
        route=root+'/plugins/qx-life/'
        session=page.request.post(route+'specialties',data={'action':'locate'}).json()['session']
        for path,action in [('connections','biliGrant'),('novel-art','locate'),('specialties','lookup')]:
            reply=page.request.post(route+path,data={'action':action,'session':session,'input':{'query':'隔离验收新词'}})
            assert reply.status in (400,403)
        panel.locator('#feature-meme').check()
        panel.locator('#feature-save').click()
        expect(panel.locator('#feature-box-meme')).to_be_visible()
        panel.locator('#word-query').fill('隔离验收新词')
        panel.locator('#word-form button').click()
        expect(panel.locator('#word-results')).to_contain_text('真实写入本机词库')
        panel.locator('#word-pack-text').fill('{"本机兼容词":"本机格式已兼容"}')
        panel.get_by_role('button',name='预览词库包').click()
        expect(panel.locator('#word-pack-preview')).to_contain_text('本机兼容词')
        panel.locator('#word-pack-apply').click()
        expect(panel.locator('#word-pack-summary')).to_contain_text('已新增 1 条')
        # This draft belongs to the displayed conversation even after a second window switches host session.
        panel.locator('#word-pack-text').fill('{"仅用于旧会话":"此词不应出现在新会话"}')
        second=page.request.post(root+'/api/session/current',data={'create':True}).json()['id']
        assert second!=session
        with page.expect_response(lambda r:r.url==route+'specialties' and r.request.post_data_json['action']=='termPackPreview') as stale:
            panel.get_by_role('button',name='预览词库包').click()
        assert stale.value.status==409 and stale.value.request.post_data_json['session']==session
        expect(panel.locator('#word-pack-summary')).to_contain_text('会话已切换')
        expect(panel.locator('#word-pack-apply')).to_be_disabled()
        assert page.request.post(root+'/api/session/current',data={'id':session}).ok
        results['tests'].append('a term pack drafted before an external session change cannot be silently moved to that session')

        # Hold a real old read across a UI write, then deliver it late.
        panel.locator('[data-view=today]').click()
        world=route+'world'
        panel.locator('#new-plan').click()
        panel.locator('#plan-title').fill('交错保存约定')
        def delayed_read(request):
            old=request.fetch()
            panel.locator('#plan-form button[type=submit]').click()
            expect(panel.locator('#agenda')).to_contain_text('交错保存约定')
            request.fulfill(response=old)
        page.route(world,delayed_read,times=1)
        with page.expect_response(lambda r:r.url==world and r.request.post_data_json['action']=='read'):
            panel.locator('#refresh').click()
        expect(panel.locator('#agenda')).to_contain_text('交错保存约定')
        panel.locator('[data-view=preferences]').click()
        panel.locator('#quiet-start').fill('16:21')
        other={'action':'policy','paused':True,'quietStart':'20:00','quietEnd':'06:30','rev':0}
        assert page.request.post(world,data=other).ok
        panel.locator('#refresh').click()
        expect(panel.locator('#mode')).to_have_text('已暂停')
        expect(panel.locator('#quiet-start')).to_have_value('16:21')
        with page.expect_response(world) as rejected:
            panel.locator('#policy-form button').click()
        assert rejected.value.status==409
        assert page.request.post(world,data={'action':'read'}).json()['world']['policy']['paused']
        expect(panel.locator('#feedback')).to_contain_text('状态已变化')
        panel.locator('#refresh').click()
        expect(panel.locator('#quiet-start')).to_have_value('20:00')
        expect(panel.locator('#policy-pause')).to_be_checked()
        results['tests'].append('delayed real refresh does not swallow saves or overwrite the result; stale pause edits fail and recover')

        panel.locator('#runner-detail > summary').click()
        panel.locator('#runner-start').click()
        panel.locator('#runner-credentials > summary').click()
        expect(panel.locator('#runner-key')).to_be_visible()
        panel.locator('#runner-advanced > summary').click()
        panel.locator('#runner-title').fill('队列实验')
        panel.locator('#runner-brief').fill('无 DSH 领取的合成问题')
        panel.locator('#runner-id').fill('old-id')
        panel.locator('#runner-confirm-control').check()
        submissions=[]
        page.on('request',lambda r:submissions.append(r) if r.url==route+'connections' and r.post_data_json['action']=='submit' else None)
        panel.locator('#runner-task').evaluate('(form)=>{form.requestSubmit();form.requestSubmit()}')
        expect(panel.locator('#runner-status')).to_contain_text('已入队')
        expect(panel.locator('#runner-confirm-control')).not_to_be_checked()
        assert len(submissions)==1
        first_id=panel.locator('#runner-id').input_value()
        panel.locator('#runner-title').fill('回执丢失测试')
        panel.locator('#runner-brief').fill('在真实本地保存成功后丢弃应答')
        queued=[]
        def lost_reply(request):
            queued.append(request.fetch().json()['result']['id'])
            request.abort()
        page.route(route+'connections',lost_reply,times=1)
        panel.locator('#runner-task button').click()
        expect(panel.locator('#runner-status')).to_contain_text('未收到有效应答')
        assert queued==[panel.locator('#runner-id').input_value()] and queued[0]!=first_id
        panel.locator('#runner-task button').click()
        expect(panel.locator('#runner-status')).to_contain_text('已入队')
        assert [r.post_data_json['id'] for r in submissions]==[first_id,queued[0],queued[0]]
        panel.locator('#runner-stop').click()
        expect(panel.locator('#runner-status')).to_contain_text('已停止')
        results['tests'].append('double-submit queues once; confirmation cleared; retry after a dropped reply reuses the same receipt')

        memory=route+'memory'
        note={'action':'candidate','session':session,'importance':3,'origin':'synthetic','text':'只在第一个房间出现'}
        assert page.request.post(memory,data=note).ok
        panel.locator('[data-view=memory]').click()
        expect(panel.locator('#memory-rows')).to_contain_text(note['text'])
        panel.locator('[data-view=journal]').click()
        expect(panel.locator('#memory-rows')).to_be_empty()
        assert page.request.post(root+'/api/session/current',data={'create':True}).json()['id']!=session
        panel.locator('[data-view=memory]').click()
        expect(panel.locator('#memory-rows')).to_contain_text('没有需要审核')
        expect(panel.locator('#memory-rows')).not_to_contain_text(note['text'])
        results['tests'].append('a different host session cannot display previously reviewed memory after returning')
        assert not errors,errors
        results['tests'].append('real UI: pause, direct route rejection, selective resume, preserved local data, dictionary import')
        print(json.dumps(results,ensure_ascii=False))
        browser.close()
    finally:
        host.close()
