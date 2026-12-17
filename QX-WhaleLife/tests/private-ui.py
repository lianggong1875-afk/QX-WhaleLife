"""Run: CHROMIUM=/path/to/chrome python3 tests/private-ui.py (Node 24 + Playwright).
Native assets and real private route with synthetic host, data and providers only.
"""
from pathlib import Path
import json
import os
import subprocess
import tempfile
from playwright.sync_api import sync_playwright, expect


def run(page, url, folder, proof):
    external, errors, actions = [], [], []
    page.set_default_timeout(6000)
    page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(url + '/') else route.abort())
    page.on('request', lambda r: external.append(r.url) if not r.url.startswith(url+'/') else
            actions.append(r.post_data_json['action']) if r.url.endswith('/private') else None)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(url+'/plugins/qx-life/life.html')
    q = page.locator
    q('#go-private').click()
    expect(q('#private-state')).to_contain_text('已收录 0 条')
    q('#private-folder').set_input_files(folder)
    expect(q('#private-summary')).to_contain_text('共 20 条：16 条现行，2 条待确认，2 条已替代')
    expect(q('#private-file-summary')).to_contain_text('已选 1 / 3')
    assert q('#private-rows li').count() == 20 and q('#private-rows img').count() == 0
    assert 'import' not in actions
    q('#private-file-summary').click()
    chosen = q('#private-source-files input:checked')
    chosen.uncheck()
    expect(q('#private-confirm')).to_be_hidden()
    q('#private-source-files label').filter(has_text='首批记忆').locator('input').check()
    q('#private-check').click()
    expect(q('#private-confirm')).to_be_enabled()
    q('#private-file-summary').click()
    assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
    if proof:
        page.screenshot(path=str(proof/'private-preview.png'), full_page=True)
    q('#private-confirm').click()
    expect(q('#private-result')).to_contain_text('核对通过')
    expect(q('#private-state')).to_contain_text('已收录 20 条')
    assert actions.count('import') == 1
    q('#private-pending-title').click()
    q('#private-candidates li').first.get_by_role('button', name='确认这条记忆').click()
    expect(q('#private-pending-title')).to_contain_text('1 条')
    q('#private-candidates li').first.get_by_role('button', name='不启用').click()
    expect(q('#private-pending')).to_be_hidden()
    q('#private-query').fill('绿茶')
    q('#private-search button').click()
    expect(q('#private-results')).to_contain_text('中文出处')
    with page.expect_response(lambda r:r.url.endswith('/continuity') and r.request.post_data_json.get('action')=='retire') as retire:
        q('#private-results li').first.get_by_role('button',name='不再作为现行记忆').click()
    assert retire.value.ok and isinstance(retire.value.request.post_data_json['expectedVersion'],int)
    expect(q('#private-found')).to_contain_text('过往记录')
    expect(q('#private-state')).to_contain_text('16 条有效')
    expect(q('#private-results li')).to_have_count(0)
    q('#private-cloud-link').click()
    expect(q('#cloud-base')).to_have_value('https://api.siliconflow.cn/v1')
    expect(q('#cloud-dimensions')).to_have_value('4096')
    q('#cloud-enabled').check()
    q('#cloud-base').fill(url+'/v1')
    q('#cloud-dimensions').fill('8')
    q('#cloud-auto').uncheck()
    q('#cloud-key').fill('synthetic-placeholder')
    q('#cloud-save').click()
    expect(q('#cloud-status')).to_contain_text('设置已保存')
    expect(q('#cloud-key')).to_have_value('')
    assert 'synthetic-placeholder' not in page.content()
    with page.expect_request(lambda req:req.url.endswith('/private') and req.post_data_json.get('action')=='sync') as start:
        q('#cloud-sync').click()
    assert 'retryUncertain' not in start.value.post_data_json
    expect(q('#cloud-alert')).to_contain_text('可能重复计费')
    expect(q('#cloud-sync')).to_have_text('确认重试（可能重复计费）')
    with page.expect_request(lambda req:req.url.endswith('/private') and req.post_data_json.get('action')=='sync') as retry:
        q('#cloud-sync').click()
    assert retry.value.post_data_json.get('retryUncertain') is True
    expect(q('#cloud-status')).to_contain_text('同步完成')
    expect(q('#cloud-progress')).to_contain_text('待索引 0 条')
    q('#cloud-base').fill('https://example.invalid/v1')
    q('#cloud-save').click()
    expect(q('#cloud-status')).to_contain_text('旧密钥不会转给新服务')
    assert actions.count('configure') == 1
    q('#cloud-refresh').click()
    expect(q('#cloud-base')).to_have_value(url+'/v1')
    q('#life-auto-memory').check()
    q('#life-auto-diary').check()
    q('#life-pause-recall').check()
    q('#life-diary-model').select_option('local')
    q('#life-auto-save').click()
    expect(q('#life-auto-status')).to_contain_text('日常设置已保存')
    q('#life-diary-now').click()
    expect(q('#life-auto-status')).to_contain_text('已写入')
    expect(q('#life-diary-now')).to_be_disabled()
    assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
    if proof:
        page.screenshot(path=str(proof/'private-cloud.png'),full_page=True)
    q('[data-view=journal]').click()
    expect(q('#diary-personal-text')).to_contain_text('合成日记')
    q('[data-view=preferences]').click()
    expect(q('#life-auto-diary')).to_be_checked()
    expect(q('#life-pause-recall')).to_be_checked()
    q('#cloud-revoke').click()
    expect(q('#cloud-status')).to_contain_text('授权已撤销')
    expect(q('#cloud-sync')).to_be_disabled()
    q('[data-view=memory]').click()
    # Real users cannot open the picker while the authenticated pane is hidden.
    # Playwright can set a hidden input, so wait for the same visible entry.
    expect(q('#private-choose')).to_be_visible()
    q('#private-folder').set_input_files(folder)
    expect(q('#private-result')).to_contain_text('没有重复写入')
    expect(q('#private-confirm')).to_be_hidden()
    q('#private-clear').click()
    q('#private-ledger summary').click()
    q('#private-batches button').click()
    expect(q('#private-state')).to_contain_text('已收录 0 条')
    q('#private-folder').set_input_files(folder)
    expect(q('#private-result')).to_contain_text('未重新启用')
    expect(q('#private-confirm')).to_be_hidden()
    q('#private-clear').click()
    q('#private-files').set_input_files({'name':'过大.jsonl','mimeType':'application/json','buffer':b'x'*2097153})
    expect(q('#private-result')).to_contain_text('2 MiB')
    expect(q('#private-confirm')).to_be_hidden()
    q('[data-view=specialties]').click()
    q('[data-studio-dialog=studio-public]').click()
    expect(q('#bili-agree')).to_be_visible()
    expect(q('#bili-limit')).to_have_value('20')
    q('#bili-enabled').check()
    q('#bili-limit').fill('1')
    q('#bili-save').click()
    expect(q('#bili-agree')).to_be_hidden()
    expect(q('#bili-usage')).to_contain_text('0 / 1')
    q('#studio-public [data-studio-close]').click()
    q('#bili-query').fill('BV1xx411c7mD')
    q('#bili-submit').click()
    expect(q('#bili-results')).to_contain_text('合成公开资料')
    expect(q('#bili-usage')).to_contain_text('1 / 1')
    q('#bili-submit').click()
    expect(q('#bili-status')).to_contain_text('额度已用完')
    q('[data-studio-dialog=studio-public]').click()
    q('#bili-enabled').uncheck()
    q('#bili-save').click()
    expect(q('#bili-agree')).to_be_visible()
    assert not errors and not external, (errors, external)
    assert actions.count('import') == 1
    return len(actions)


def main():
    proof = Path(os.environ['QX_UI_PROOF']) if 'QX_UI_PROOF' in os.environ else None
    if proof:
        proof.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp) / '合成室'
        folder.mkdir()
        kinds = ['identity']*4+['relationship']*2+['preference']*4+['state']*3+['commitment']+['history']*5+['event']
        rows = [json.dumps({'kind':kind, 'text':f'合成资料 {i} 偏爱绿茶 <img src=unused>',
                            'source':f'中文出处 第{i}条', 'status':'current' if i<16 else 'superseded' if i<18 else 'candidate'},
                           ensure_ascii=False) for i,kind in enumerate(kinds)]
        (folder/'首批记忆.jsonl').write_bytes(('\ufeff'+'\r\n'.join(rows)).encode('utf-8'))
        (folder/'自然交流样本.jsonl').write_text('无关内容',encoding='utf-8')
        (folder/'盲测评分.md').write_text('无关内容',encoding='utf-8')
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM') or None, args=['--no-sandbox'])
            for width,theme in [(460,'dark'),(1170,'light')]:
                host=subprocess.Popen(['node',str(Path(__file__).with_name('private-ui-host.mjs'))],
                                       stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
                try:
                    url=host.stdout.readline().strip()
                    assert url.startswith('http://127.0.0.1:'), 'No temporary host'
                    page=browser.new_page(viewport={'width':width,'height':710},color_scheme=theme)
                    count=run(page,url,folder,proof if width>600 else None)
                    print(json.dumps(dict(width=width,theme=theme,requests=count,source='real private plugin, synthetic host',passed=True)))
                    page.close()
                finally:
                    host.stdin.close()
                    assert host.wait(timeout=6)==0
            browser.close()


if __name__ == '__main__':
    main()
