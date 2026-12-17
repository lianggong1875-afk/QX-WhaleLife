"""Pinned WhaleLife UI: private docs, inherited references and an owner-reported life cycle.
No real profile, QQ, account, models, external requests or user material.
"""
import argparse
import importlib.util
import json
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from playwright.sync_api import expect, sync_playwright

sys.dont_write_bytecode = True
root = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('native', root/'native-runtime'/'test-native.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
p = argparse.ArgumentParser()
p.add_argument('--upstream', type=Path, required=True)
p.add_argument('--chromium', type=Path, required=True)
p.add_argument('--screenshots', type=Path)
p.add_argument('--width', type=int, default=1200)
args = p.parse_args()
if args.screenshots:
    args.screenshots.mkdir(parents=True, exist_ok=True)

proof = dict(ok=False, width=args.width, synthetic=True, steps=[])
with tempfile.TemporaryDirectory(prefix='qx-notebook-ui-') as td, sync_playwright() as pw:
    data = Path(td)
    fixture = data/'旧家'
    fixture.mkdir()
    (fixture/'窗边的来信.md').write_text('迁入的合成书信。', encoding='utf-8')
    app = host.Run(SimpleNamespace(node='node', upstream=args.upstream.resolve()), data/'new')
    browser = None
    try:
        browser = pw.chromium.launch(executable_path=str(args.chromium), args=['--no-sandbox','--disable-background-networking'])
        base = app.ready()['url']
        page = browser.new_page(viewport={'width':args.width,'height':960}, locale='zh-CN')
        page.set_default_timeout(8000)
        errors = []
        blocked = []
        page.on('pageerror', lambda exc: errors.append(str(exc)))
        page.on('dialog', lambda dialog: dialog.accept('灯罩改用暖白色') if dialog.type=='prompt' else dialog.accept())
        def intercept(route):
            if route.request.url.startswith(base+'/'):
                return route.continue_()
            blocked.append(route.request.url)
            return route.abort()
        page.route('**/*',intercept)
        host.login(page, base)
        if args.width <= 760:
            page.locator('#menu-toggle').click()
        page.get_by_role('link',name='千星·生活资产',exact=True).click()
        panel = page.frame_locator('iframe.extension-frame')
        q = panel.locator
        def tab(name):
            q(f'nav [data-tab="{name}"]').click()
        def shot(name):
            anchor = '#rhythm-latest' if name=='rhythm' else '#book-items'
            q(anchor).evaluate("e=>e.scrollIntoView({block:'center',behavior:'instant'})")
            assert q('body').evaluate('e=>e.scrollWidth<=e.clientWidth')
            if args.screenshots:
                page.screenshot(path=str(args.screenshots/f"{args.width}-{name}.png"),animations='disabled')
        def inside(label):
            q('#book-items').get_by_role('button',name=label,exact=True).click()
        def shelf(category):
            q(f'[data-book="{category}"]').click()
        def save(title,body):
            q('#book-title').fill(title)
            q('#book-body').fill(body)
            q('#book-save').click()
            expect(q('#book-items')).to_contain_text(title)
        expect(q('#today-state')).not_to_have_text('等待本机状态')
        q('#rhythm-title').fill('画一张番茄生长图')
        q('#rhythm-when').fill((datetime.now(timezone(timedelta(hours=8)))+timedelta(hours=2)).strftime('%Y-%m-%dT%H:%M'))
        q('#rhythm-plan button').click()
        expect(q('#rhythm-caption')).to_contain_text('已安排')
        q('[data-rhythm=start]').click()
        expect(q('#rhythm-caption')).to_contain_text('进行中')
        q('#rhythm-note').fill('只画好了第一片叶子')
        q('[data-rhythm=pause]').click()
        expect(q('#rhythm-caption')).to_contain_text('第一片叶子')
        q('[data-rhythm=continue]').click()
        expect(q('#rhythm-caption')).to_contain_text('进行中')
        q('#rhythm-note').fill('已经完成两片叶子的草图')
        q('[data-rhythm=finish]').click()
        expect(q('#rhythm-latest')).to_contain_text('已确认完成')
        q('[data-rhythm=rest]').click()
        expect(q('#rhythm-badge')).to_contain_text('休息到')
        q('[data-rhythm=resume]').click()
        expect(q('#rhythm-badge')).to_contain_text('已关闭')
        q('[data-rhythm-view=interests]').click()
        expect(q('#rhythm-view-interests')).to_be_visible()
        expect(q('#rhythm-view-receipts')).to_be_hidden()
        q('#rhythm-interest').fill('写生与观察')
        q('#rhythm-interest-form button').click()
        expect(q('#rhythm-interests')).to_contain_text('写生与观察')
        q('[data-rhythm-view=settings]').click()
        expect(q('#rhythm-view-settings')).to_be_visible()
        cue = '上次聊到浅绿色的叶脉'
        receipts = q('#rhythm-receipts').text_content()
        q('#rhythm-cue').fill(' ' + cue + ' ')
        q('#rhythm-cue-form button').click()
        expect(q('#rhythm-cue')).to_have_value(cue)
        q('#rhythm-cue').clear()
        q('#refresh').click()
        expect(q('#rhythm-cue')).to_have_value(cue)
        expect(q('#rhythm-latest')).to_contain_text('写生与观察')
        assert q('#rhythm-receipts').text_content() == receipts
        q('#rhythm-enabled').check()
        q('#rhythm-at').fill('08:30')
        q('#rhythm-settings button').click()
        expect(q('#rhythm-badge')).to_contain_text('08:30')
        shot('rhythm')
        q('[data-rhythm-view=receipts]').click()
        expect(q('#rhythm-view-receipts')).to_be_visible()
        expect(q('#rhythm-view-settings')).to_be_hidden()
        proof['steps'].append('plan → start → pause → continue → evidenced completion → rest → resume, interest and explicit chat bookmark')
        tab('move')
        with page.expect_file_chooser() as opened:
            q('#asset-choose').click()
        opened.value.set_files(str(fixture))
        expect(q('#preview')).to_be_visible()
        q('#asset-confirm').click()
        expect(q('#status')).to_contain_text('继承已核验')
        tab('notebook')
        save('有空去看看晚霞','这个想法不必变成任务。')
        inside('先搁置')
        expect(q('#book-items')).to_contain_text('暂缓')
        inside('重新想起')
        inside('已完成')
        expect(q('#book-items')).to_contain_text('已完成')
        shelf('wish')
        q('#book-source').fill('小屋里光线太暗')
        save('书桌边的灯','晚间写字能看得更清楚。')
        inside('记一条讨论')
        expect(q('#book-items')).to_contain_text('灯罩改用暖白色')
        inside('采纳（不创建任务）')
        expect(q('#book-items')).to_contain_text('已采纳')
        shot('wish')
        proof['steps'].append('shelve and recall thought, source and discussion, record adoption')
        shelf('letter')
        save('夏天的约定','合成草稿，不发送。')
        inside('归档')
        expect(q('#book-items')).to_contain_text('已归档')
        inside('继续编辑')
        q('#book-body').fill('续写正文。')
        q('#book-save').click()
        expect(q('#book-items')).to_contain_text('续写正文')
        inside('本机分享预览')
        expect(q('#book-preview')).to_contain_text('续写正文')
        q('#book-select').click()
        assert '续写正文' in q('#book-preview').evaluate('e=>window.getSelection().toString()')
        q('#book-dialog-close').click()
        expect(q('#book-preview')).to_be_empty()
        inside('转为私人日记')
        expect(q('#book-items')).not_to_contain_text('续写正文')
        shelf('diary')
        expect(q('#book-items')).to_contain_text('续写正文')
        inside('删除私人记录')
        expect(q('#book-items')).not_to_contain_text('续写正文')
        proof['steps'].append('archive and edit, confirmed preview and selection, convert to private diary, delete')
        shelf('letter')
        q('[data-book-pane=archive]').click()
        expect(q('#inherit-id option')).to_have_count(2)
        q('#inherit-id').select_option(index=1)
        q('#inherit-submit').click()
        expect(q('#book-items')).to_contain_text('迁入的合成书信')
        expect(q('#book-items')).to_contain_text('只读引用')
        expect(q('#book-items').get_by_role('button',name='继续编辑')).to_have_count(0)
        shot('inherited')
        tab('today')
        expect(q('#book-items')).to_be_empty()
        expect(q('#inherit-id option')).to_have_count(0)
        expect(q('#rhythm-caption')).not_to_contain_text('迁入的合成书信')
        tab('move')
        panel.get_by_role('button',name='撤回这一批',exact=True).click()
        expect(q('#status')).to_contain_text('已撤回')
        tab('notebook')
        shelf('letter')
        expect(q('#book-items')).to_contain_text('这里还没有记录')
        proof['steps'].append('linked text read-only, hidden on tab switch and absent on batch retraction')
        assert not errors, errors
        assert not blocked, blocked
        proof.update(ok=True,pageErrors=len(errors),blockedRequests=len(blocked))
    finally:
        if browser:
            browser.close()
        app.close(False)
        print(json.dumps(proof,ensure_ascii=False))
