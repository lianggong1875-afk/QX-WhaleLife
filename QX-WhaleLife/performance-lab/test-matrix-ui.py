"""Optional isolated rehearsal: eight synthetic cards, not human ratings."""
import json
import os
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
HOST = Path(os.environ['WHALELIFE_ROOT']).resolve(strict=True)


def run(*args):
    proc = subprocess.run(['node', 'matrix.mjs', *args], cwd=HERE, encoding='utf8',
                          capture_output=True, check=True, timeout=100)
    return json.loads(proc.stdout)


def check(browser, folder, width):
    page = browser.new_page(viewport={'width': width, 'height': 830}, accept_downloads=True)
    page.set_default_timeout(6000)
    network, errors = [], []
    page.on('request', lambda r: network.append(r.url) if r.url.startswith(('http:', 'https:')) else None)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto((folder / 'blind.html').as_uri())
    assert page.locator('#save').is_disabled()
    assert '流程演练' in page.locator('body').inner_text()
    for idx in range(8):
        assert page.locator('#reply').is_visible()
        assert page.locator('#progress').inner_text() == f'{idx + 1} / 8'
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert page.locator('#save').is_disabled()
        for field in ['natural', 'continuity', 'grounding', 'intrusion']:
            page.locator(f'input[name="{field}"][value="{idx % 5 + 1}"]+span').click()
        if idx < 7:
            page.locator('#next').click()
    page.locator('#prev').click()
    assert page.locator('input[name="natural"]:checked').input_value() == '2'
    with page.expect_download() as output:
        page.locator('#save').click()
    grades = folder / f'grades-{width}.json'
    output.value.save_as(grades)
    result = run('--reveal', folder / 'keep-private-key.json', '--grades', grades)
    assert result['answer_basis'] == 'deterministic-fixture'
    assert [row['turn'] for row in result['rows']] == [1] * 4 + [5] * 4
    assert sorted(row['natural'] for row in result['rows']) == [1, 1, 2, 2, 3, 3, 4, 5]
    assert not network and not errors
    page.close()
    return {'width': width, 'cards': 8, 'export_and_reveal': True, 'external_requests': 0, 'errors': 0}


with tempfile.TemporaryDirectory(prefix='qx12-matrix-ui-') as stage:
    root = Path(stage).resolve() / 'run'
    proof = run('--upstream', HOST, '--out', root)
    assert proof['remote_calls'] == 0 and proof['blind_cards'] == 8
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ['CHROMIUM'], headless=True,
                                     args=['--disable-dev-shm-usage', '--disable-gpu'])
        try:
            results = [check(browser, root, width) for width in [390, 1040]]
        finally:
            browser.close()
    print(json.dumps({'basis': 'synthetic-ui-exercise-not-human-ratings', 'ok': True, 'probes': results}))
