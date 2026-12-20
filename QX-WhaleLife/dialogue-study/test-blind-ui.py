"""Optional offline Playwright check. Uses invented replies, NEVER a real model."""
import json, os, subprocess, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
HERE = Path(__file__).resolve().parent
generate = """
import {makeBlind} from './blind.mjs';
const {key,html}=makeBlind(['A2','A3','A5'].map((arm,i)=>({
 arm,question:'这是固定合成场景。',answer:'合成回复 '+i+' </script><img src=bad>。'
})));
console.log(JSON.stringify({key,html}));
"""
with tempfile.TemporaryDirectory(prefix='qx-blind-') as td:
    folder = Path(td).resolve()
    run = subprocess.run(['node','--input-type=module','-e',generate],cwd=HERE,
                         check=True,text=True,encoding='utf-8',capture_output=True)
    parts = json.loads(run.stdout)
    ticket, key = folder/'blind.html', folder/'key.json'
    ticket.write_text(parts['html'],encoding='utf-8')
    key.write_text(json.dumps(parts['key']),encoding='utf-8')
    proof=[]
    with sync_playwright() as pw:
        for width in [390,1040]:
            browser=pw.chromium.launch(executable_path=os.environ['CHROMIUM'],headless=True,
                args=['--disable-dev-shm-usage','--no-sandbox','--disable-gpu'])
            try:
                page=browser.new_page(viewport={'width':width,'height':890},accept_downloads=True)
                network,errors=[],[]
                page.on('request',lambda r: network.append(r.url) if r.url.startswith(('http:','https:')) else None)
                page.on('pageerror',lambda e: errors.append(str(e)))
                page.goto(ticket.as_uri())
                assert page.locator('#save').is_disabled()
                assert page.locator('img').count()==0 and '<img' in page.locator('#reply').text_content()
                assert page.locator('#reply').is_visible(), 'Headless browser requires a working font configuration.'
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                for idx in range(3):
                    for category in ['natural','continuity','grounding','intrusion']:
                        page.locator('input[name="'+category+'"][value="'+str(4-idx)+'"]+span').click()
                    if idx<2: page.locator('#next').click()
                page.locator('#prev').click()
                assert page.locator('input[name="natural"]:checked').input_value()=='3'
                with page.expect_download() as dl: page.locator('#save').click()
                path=folder/('scores-'+str(width)+'.json')
                dl.value.save_as(path)
                p=subprocess.run(['node','lab.mjs','--reveal',str(key),'--grades',str(path)],
                                 cwd=HERE,check=True,text=True,encoding='utf-8',capture_output=True)
                scores=json.loads(p.stdout)
                assert [r['arm'] for r in scores['rows']]==['A2','A3','A5']
                assert sorted(r['natural'] for r in scores['rows'])==[2,3,4]
                assert not network and not errors
                proof.append({'width':width,'cards':3,'exportAndReveal':True,'externalRequests':0,'errors':0})
            finally:
                browser.close()
print(json.dumps({'basis':'browser-interaction-fixture-not-human-ratings','ok':True,'probes':proof}))
