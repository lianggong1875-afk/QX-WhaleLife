#!/usr/bin/env python3
"""Compare actual iframe actions with the pinned host and disposable data roots."""
import argparse
import json
import os
import re
import runpy
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

from playwright.sync_api import expect, sync_playwright

sys.dont_write_bytecode = True


def run(pw, project, upstream, chromium, candidate, screenshots):
    host_code = runpy.run_path(str(project / 'native-runtime' / 'test-native.py'))
    args = SimpleNamespace(node=os.environ.get('NODE', 'node'), upstream=upstream)
    with tempfile.TemporaryDirectory(prefix='qx-life-traffic-') as temporary:
        host = host_code['Run'](args, Path(temporary) / 'data')
        try:
            root = host.ready()['url']
            base = root + '/plugins/qx-life/'
            browser = pw.chromium.launch(executable_path=str(chromium),
                                         args=['--no-sandbox', '--disable-background-networking'])
            page = browser.new_page(viewport={'width': 1370, 'height': 960}, locale='zh-CN')
            page.set_default_timeout(10000)
            external, errors, responses, steps = [], [], [], {}
            def barrier(route):
                if route.request.url.startswith(root + '/'):
                    return route.continue_()
                external.append(route.request.url)
                return route.abort()
            page.route('**/*', barrier)
            page.on('pageerror', lambda e: errors.append(str(e)))

            def listen(res):
                if res.request.method == 'POST' and res.url.startswith(base):
                    responses.append(res)
            page.on('response', listen)

            def capture(name, expected):
                batch = responses[:]
                responses.clear()
                observed = []
                for res in batch:
                    body = res.body()
                    observed.append({'route': res.url[len(base):],
                                     'action': res.request.post_data_json['action'],
                                     'bytes': len(body), 'keys': sorted(json.loads(body)),
                                     'status': res.status})
                if candidate:
                    assert [(r['route'], r['action']) for r in observed] == expected, (name, observed)
                    assert all(r['status'] == 200 for r in observed), (name, observed)
                steps[name] = observed
                return observed

            host_code['login'](page, root)
            page.get_by_role('link', name='千星生活', exact=True).click()
            panel = page.frame_locator('iframe.extension-frame')
            expect(panel.locator('#mode')).to_have_text(re.compile('^(本机生活|勿扰中)$'))
            responses.clear()
            def tab(name):
                panel.locator(f'nav [data-view="{name}"]').click()
            tab('memory')
            expect(panel.locator('#private-state')).to_contain_text('已收录 0 条')
            expect(panel.locator('#memory-rows')).to_contain_text('没有需要审核')
            memory = capture('memory-open', [('memory', 'read'), ('private', 'read')])
            if candidate:
                assert 'semantic' not in memory[1]['keys'] and 'life' not in memory[1]['keys']
            tab('preferences')
            expect(panel.locator('#cloud-content')).to_be_visible()
            settings = capture('settings-open', [('private', 'read')])
            if candidate:
                assert 'memory' not in settings[0]['keys'] and 'hits' not in settings[0]['keys']
            tab('journal')
            expect(panel.locator('#diary-personal-text')).to_contain_text('还没有开启自动日记')
            journal = capture('journal-open', [('private', 'read')])
            if candidate:
                assert journal[0]['keys'] == ['life']

            tab('memory')
            expect(panel.locator('#private-content')).to_be_visible()
            expect(panel.locator('#memory-rows')).to_contain_text('没有需要审核')
            panel.locator('#continuity-panel > summary').click()
            expect(panel.locator('#continuity-counts')).to_contain_text('长期记忆')
            responses.clear()
            panel.get_by_text('从本机私人档案读入候选样本').click()
            file = Path(temporary) / 'examples.jsonl'
            original = '合成样本：先喝无糖茶，再做这项工作。'
            file.write_text(json.dumps({'role':'user', 'text':original}, ensure_ascii=False) + '\n', encoding='utf-8')
            panel.locator('#continuity-file').set_input_files(str(file))
            panel.get_by_role('button', name='读入候选样本').click()
            expect(panel.locator('#continuity-rows')).to_contain_text(original)
            expect(panel.locator('#continuity-status')).to_contain_text('已索引候选原话')
            capture('candidate-import', [('continuity', 'importExamples')])

            panel.locator('#continuity-rows input').first.check()
            panel.get_by_role('button', name='保存所选对话样本').click()
            expect(panel.locator('#continuity-saved')).to_contain_text('日常 · 喜欢')
            expect(panel.locator('#continuity-status')).to_contain_text('样本已保存')
            save = capture('sample-save', [('continuity', 'select')])
            if candidate:
                assert 'rows' not in save[0]['keys']
                if screenshots:
                    screenshots.mkdir(parents=True, exist_ok=True)
                    page.screenshot(path=screenshots / 'native-continuity.png', animations='disabled')
            panel.get_by_role('button', name='移除样本', exact=True).click()
            expect(panel.locator('#continuity-status')).to_contain_text('样本已撤销')
            expect(panel.get_by_role('button', name='移除样本', exact=True)).to_have_count(0)
            capture('sample-remove', [('continuity', 'removeSample')])
            panel.get_by_role('button', name='撤回此资料来源').first.click()
            expect(panel.locator('#continuity-status')).to_contain_text('来源已撤回')
            expect(panel.locator('#continuity-rows')).not_to_contain_text(original)
            capture('candidate-retract', [('continuity', 'retractExamples')])

            if candidate:
                # Hold a genuine response across a selection change by another
                # window. No rendered record or action may follow the old view.
                session = page.request.get(root + '/api/session/current').json()['id']
                old = '第一个房间的合成笔记'
                added = page.request.post(base + 'memory', data={'action':'candidate','session':session,
                    'text':old,'origin':'synthetic','importance':3})
                assert added.ok, added.text()
                stale = []
                def held(route):
                    response = route.fetch()
                    assert response.ok and old in response.text()
                    other = page.request.post(root + '/api/session/current', data={'create':True})
                    assert other.ok and other.json()['id'] != session
                    stale.append(other.json()['id'])
                    route.fulfill(response=response)
                panel.locator('#memory-rows').evaluate("""(el) => {
                    window.memoryDisplayed = [];
                    new MutationObserver(() => window.memoryDisplayed.push(el.textContent))
                        .observe(el, {childList:true,subtree:true,characterData:true});
                }""")
                page.route(base + 'memory', held, times=1)
                panel.locator('#private-refresh').click()
                expect(panel.locator('#private-state')).to_contain_text('会话已切换')
                expect(panel.locator('#memory-rows')).to_be_empty()
                assert stale and not any(old in text for text in
                    panel.locator('#memory-rows').evaluate('() => window.memoryDisplayed'))
                assert page.request.post(root + '/api/session/current', data={'id':session}).ok
                panel.locator('#private-refresh').click()
                expect(panel.locator('#memory-rows')).to_contain_text(old)
                expect(panel.locator('#private-content')).to_be_visible()

                other = page.request.post(root + '/api/session/current', data={'id':stale[0]})
                assert other.ok
                with page.expect_response(lambda res: res.url == base+'continuity'
                                          and res.request.post_data_json['action']=='read') as rejected:
                    panel.locator('#continuity-panel > summary').click()
                assert rejected.value.status == 409
                assert rejected.value.request.post_data_json['session'] == session
                expect(panel.locator('#continuity-status')).to_contain_text('会话已切换')
                steps['stale-session'] = {'delayed_read_never_rendered':True, 'continuity_no_rebind':True}
            assert not errors and not external, (errors, external)
            assert not host_code['requests'], 'Viewing/importing/saving/retiring must not invoke a model'
            browser.close()
            return steps
        finally:
            host.close()


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--upstream', type=Path, required=True)
    p.add_argument('--chromium', type=Path, required=True)
    p.add_argument('--baseline', type=Path, help='Optional unchanged 0.13.1 checkout; same actions, observational only')
    p.add_argument('--screenshots', type=Path)
    args = p.parse_args()
    current = Path(__file__).resolve().parents[1]
    with sync_playwright() as pw:
        result = {'synthetic': True}
        if args.baseline:
            result['before'] = run(pw, args.baseline.resolve(), args.upstream.resolve(), args.chromium.resolve(), False, None)
        result['after'] = run(pw, current, args.upstream.resolve(), args.chromium.resolve(), True, args.screenshots)
    print(json.dumps(result, ensure_ascii=False, indent=2))
