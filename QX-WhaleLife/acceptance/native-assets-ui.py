"""Real pinned WhaleLife console; all records generated deliberately for this test."""
from contextlib import closing
import argparse, hashlib, importlib.util, io, json, os, sqlite3, subprocess, sys, tempfile, urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from playwright.sync_api import expect, sync_playwright
from PIL import Image, ImageDraw
sys.dont_write_bytecode = True
root=Path(__file__).resolve().parent.parent
spec=importlib.util.spec_from_file_location('native',root/'native-runtime'/'test-native.py')
host=importlib.util.module_from_spec(spec);spec.loader.exec_module(host)
p=argparse.ArgumentParser()
p.add_argument('--upstream',type=Path,required=True);p.add_argument('--chromium',type=Path,required=True)
p.add_argument('--screenshots',type=Path);p.add_argument('--width',type=int,default=1220)
args=p.parse_args()
if args.screenshots:
    args.screenshots.mkdir(parents=True,exist_ok=True)

def snap(page,fn):
    if args.screenshots: page.screenshot(path=str(args.screenshots/f'{args.width}-{fn}.png'),animations='disabled')

def visit_gallery_while_room_loads(page, panel, url):
    panel.locator('nav [data-tab=today]').click()
    held = []
    listings = []
    def hold_world(route):
        assert route.request.post_data_json['action'] == 'world'
        response = route.fetch()
        assert response.ok
        held.append((route, response))
    def count_lists(request):
        if request.url.endswith('/gallery') and request.post_data_json['action'] == 'list':
            listings.append(request)
    page.route(url+'/plugins/qx-life/assets-state', hold_world, times=1)
    page.on('request', count_lists)
    panel.locator('nav [data-tab=room]').click()
    room = panel.locator('[data-panel=room]')
    expect(room).to_have_js_property('inert', True)
    panel.locator('nav [data-tab=gallery]').click()
    search = panel.locator('#gallery-panel input[type=search]')
    search.fill('相册里未提交的检索词')
    (route, response), = held
    route.fulfill(response=response)
    expect(room).to_have_js_property('inert', False)
    expect(search).to_have_value('相册里未提交的检索词')
    assert len(listings) == 1, 'a late cottage read reopened the gallery'
    page.remove_listener('request', count_lists)

dt=datetime.now(timezone.utc)
def stamp(hours):
    return (dt+timedelta(hours=hours)).isoformat(timespec='milliseconds').replace('+00:00','Z')
tomato=stamp(-48)
def fixture(folder):
    room=folder/'room';room.mkdir(parents=True);(room/'photos').mkdir()
    cottage={'seed':61215,'generator':1,'at':'garden','since':stamp(-2),'crop':{'name':'番茄','sownAt':tomato,'countedAt':stamp(-24),'wateredUntil':stamp(0),'growth':24},'changes':{}}
    life={'version':1,'alarm':{'at':stamp(2),'setAt':stamp(-1),'source':'plan','note':'给番茄画一张速写'}}
    (room/'cottage.json').write_text(json.dumps(cottage,ensure_ascii=False),encoding='utf-8')
    (room/'life.json').write_text(json.dumps(life,ensure_ascii=False),encoding='utf-8')
    (room/'activity').mkdir()
    row=lambda i: {'time':stamp(-1-i/1000),'tool':'cottage','summary':f'旧屋记录 {i:03d}','outside':False,'status':'ok'}
    records=[json.dumps(row(i),ensure_ascii=False).encode() for i in range(101)]
    # World appends a newline after a torn row before writing new valid history.
    records.insert(46,b'{"summary":"'+'合'.encode()[:2])
    (room/'activity'/(dt.date().isoformat()+'.jsonl')).write_bytes(b'\n'.join(records)+b'\n')
    image=Image.new('RGB',(432,288),'#ded9bd')
    draw=ImageDraw.Draw(image)
    for iy in range(288):
        alpha=iy/288
        draw.line((0,iy,431,iy),fill=tuple(int(c*(1-alpha)+d*alpha) for c,d in zip((232,224,199),(172,170,145))))
    draw.ellipse((51,95,379,262),fill='#8d7c6d')
    draw.ellipse((29,65,399,239),fill='#f0e5d1',outline='#c1a890',width=7)
    for x,y,w in ((137,151,59),(233,164,70),(292,113,51),(176,101,51)):
        draw.ellipse((x-w/2,y-w/2,x+w/2,y+w/2),fill='#a64c40',outline='#753b37',width=3)
        draw.ellipse((x-w*.32,y-w*.26,x-w*.02,y-w*.05),fill='#d8876c')
        draw.polygon([(x-14,y-11),(x-5,y-15),(x,y-24),(x+5,y-16),(x+16,y-12),(x+5,y-7),(x,y+2),(x-5,y-7)],fill='#556449')
    out=io.BytesIO()
    image.save(out,format='PNG')
    png=out.getvalue()
    (room/'photos'/'露水番茄.png').write_bytes(png)
    (room/'photos'/'番茄副本.png').write_bytes(png)
    (room/'旧信笺.md').write_text('# 合成旧信笺\n\n雨过天晴，请记得去看看番茄。',encoding='utf-8')
    with closing(sqlite3.connect(room/'旧记忆.sqlite')) as db, db:
        db.executescript("CREATE TABLE notes(id INTEGER PRIMARY KEY, title TEXT, body TEXT); INSERT INTO notes VALUES(1,'合成旧记忆','只归档。');")
    (room/'credentials.json').write_text('{"api_key":"SYNTHETIC_MUST_NOT_REACH_VAULT"}',encoding='utf-8')
    return folder

proof={'ok':False,'width':args.width,'synthetic':True,'paidRequests':0,'steps':[]}
with tempfile.TemporaryDirectory(prefix='qx-life-assets-ui-') as td,sync_playwright() as pw:
    t=Path(td)
    folder=fixture(t/'Cloud-Synthetic-Old-World')
    trial=t/'managed'
    runtime=host.Run(SimpleNamespace(node='node',upstream=args.upstream),trial)
    sp=pw.chromium.launch(executable_path=str(args.chromium),args=['--no-sandbox'])
    page=sp.new_page(viewport={'width':args.width,'height':920},locale='zh-CN')
    page.set_default_timeout(10000)
    errors=[]
    blocked=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    ref=[runtime.ready()['url']]
    def barrier(route):
        if route.request.url.startswith(ref[0]+'/'):return route.continue_()
        blocked.append(route.request.url)
        return route.abort()
    page.route('**/*',barrier)
    def openit():
        host.login(page,ref[0])
        if args.width<=760:
            page.locator('#menu-toggle').click()
        page.get_by_role('link',name='千星·生活资产',exact=True).click()
        panel=page.frame_locator('iframe.extension-frame')
        expect(panel.get_by_role('heading',name='千星生活资产')).to_be_visible()
        return panel
    def select_dir(pan):
        pan.locator('nav [data-tab="move"]').click()
        with page.expect_file_chooser() as cf:
            pan.locator('#asset-choose').click()
        cf.value.set_files(str(folder))
        expect(pan.locator('#preview')).to_be_visible(timeout=15000)
    try:
        panel=openit()
        try:
            urllib.request.urlopen(ref[0]+'/plugins/qx-life/assets.html')
        except Exception as e:
            assert getattr(e,'code',None)==401
        else: raise AssertionError('private asset page accepted guest access')
        state=page.request.post(ref[0]+'/plugins/qx-life/world',data={'action':'read'}).json()['world']['state']
        expect(panel.locator('#today-state')).to_have_text({'available':'生活进行中','quiet':'现在是安静时间'}[state])
        with page.expect_response(lambda r:r.url.endswith('/assets-state') and
                                  r.request.post_data_json=={'action':'read','view':'batches','session':r.request.post_data_json.get('session')}) as staged:
            select_dir(panel)
        assert set(staged.value.json())=={'session','batches'}
        expect(panel.locator('#upload-note')).to_contain_text('1 个数据库文件或配套文件需要用本机 CLI 导入')
        snap(page,'01-import')
        expect(panel.locator('#preview-files')).not_to_contain_text('credentials')
        expect(panel.locator('#preview-files')).to_contain_text('含损坏行，其他记录可继承')
        panel.locator('#asset-confirm').click()
        expect(panel.locator('#status')).to_contain_text('继承已核验')
        expect(panel.locator('#migration-batches')).to_contain_text('已继承')
        panel.locator('nav [data-tab="room"]').click()
        expect(panel.locator('#crop-name')).to_have_text('番茄')
        expect(panel.locator('#crop-start')).to_contain_text('原种植')
        expect(panel.locator('#crop-growth')).to_contain_text('48 小时')
        expect(panel.locator('#world-plans')).to_contain_text('给番茄画一张速写')
        expect(panel.locator('#world-plans')).to_contain_text('待复核')
        before=panel.locator('#crop-start').inner_text()
        expect(panel.locator('#world-history-next')).to_be_hidden() # Collapsed details.
        panel.locator('#world-history').locator('..').locator('summary').click()
        expect(panel.locator('#world-history')).not_to_contain_text('旧屋记录 100')
        panel.locator('#world-history-next').click()
        expect(panel.locator('#world-history')).to_contain_text('旧屋记录 100')
        panel.locator('#world-history-prev').click()
        expect(panel.locator('#world-history')).to_contain_text('旧屋记录 000')
        panel.locator('#world-history').locator('..').locator('summary').click()
        snap(page,'02-tomato')
        visit_gallery_while_room_loads(page, panel, ref[0])
        expect(panel.locator('#gallery-panel')).to_contain_text('番茄')
        cover=panel.locator('.qg-preview img').first
        expect(cover).to_be_visible()
        assert cover.evaluate('(img)=>img.complete&&img.naturalWidth>0')
        snap(page,'03-gallery')
        proof['steps'].append('authenticated folder preview only refreshes batches; one confirm; credentials not shown; same tomato 48 wet hours and an unarmed historical plan and paged activity history; lazy gallery')
        select_dir(panel)
        panel.locator('#asset-confirm').click()
        expect(panel.locator('#status')).to_contain_text('继承已核验')
        panel.locator('nav [data-tab="room"]').click()
        expect(panel.locator('#crop-start')).to_have_text(before)
        panel.locator('nav [data-tab="notebook"]').click()
        panel.locator('#book-title').fill('雨天想法')
        panel.locator('#book-body').fill('等下次天晴，给番茄画一张速写。')
        panel.locator('#book-save').click()
        expect(panel.locator('#book-items')).to_contain_text('雨天想法')
        panel.locator('[data-book="wish"]').click()
        panel.locator('#book-title').fill('给小屋添一个台灯')
        panel.locator('#book-save').click()
        expect(panel.locator('#book-items')).to_contain_text('台灯')
        panel.locator('[data-book="letter"]').click()
        panel.locator('#book-title').fill('未寄出的信')
        panel.locator('#book-body').fill('只留在此处的合成私信。')
        panel.locator('#book-save').click()
        expect(panel.locator('#book-items')).to_contain_text('未寄出的信')
        snap(page,'04-letter')
        page.goto('about:blank')
        runtime.close()
        runtime=host.Run(SimpleNamespace(node='node',upstream=args.upstream),trial);ref[0]=runtime.ready()['url']
        panel=openit()
        panel.locator('nav [data-tab="room"]').click()
        expect(panel.locator('#crop-start')).to_have_text(before)
        panel.locator('[data-world="harvest"]').click()
        expect(panel.locator('#status')).to_contain_text('已保存')
        expect(panel.locator('#crop-name')).to_have_text('暂无植物')
        # Inventory is displayed directly in the current room panel.
        expect(panel.locator('#world-inventory')).to_be_visible()
        expect(panel.locator('#world-inventory')).to_contain_text('番茄')
        panel.locator('nav [data-tab="notebook"]').click()
        panel.locator('[data-book="letter"]').click()
        expect(panel.locator('#book-items')).to_contain_text('只留在此处的合成私信。')
        panel.locator('nav [data-tab="move"]').click()
        page.on('dialog',lambda dialog:dialog.accept())
        retract=panel.get_by_role('button',name='撤回这一批',exact=True)
        # After restarting, wait for the two existing receipts before iterating.
        expect(retract).to_have_count(2)
        for pending in range(2,0,-1):
            retract.first.click()
            expect(retract).to_have_count(pending-1)
            expect(panel.locator('#status')).to_contain_text('已撤回')
        panel.locator('nav [data-tab="room"]').click()
        if not panel.locator('#world-empty').is_visible():
            # Record product HTTP state separately from the still-rendered room.
            vault_state = page.request.post(ref[0]+'/plugins/qx-life/assets-state',data={'action':'read'}).json()
            world = vault_state.get('world') or {}
            proof['rollbackProbe'] = {
                'httpWorldMode':world.get('mode'),
                'httpCottagePresent':bool(world.get('cottage')),
                'httpVisibleWorlds':len(world.get('worlds',[])),
                'batchStates':[b.get('state') for b in vault_state.get('batches',[])],
                'uiRoomSource':panel.locator('#world-source').text_content(),
                'uiInventory':panel.locator('#world-inventory').text_content()
            }
        expect(panel.locator('#world-empty')).to_be_visible()
        expect(panel.locator('#world-scene')).to_be_hidden()
        expect(panel.locator('#plant-art')).to_have_text('')
        expect(panel.locator('#world-plans')).to_contain_text('没有从旧家继承的安排')
        panel.locator('nav [data-tab="notebook"]').click()
        panel.locator('[data-book="letter"]').click()
        expect(panel.locator('#book-items')).to_contain_text('只留在此处的合成私信。')
        assert (folder/'room'/'cottage.json').is_file()
        assert page.frame_locator('iframe.extension-frame').locator('body').evaluate('(x)=>x.scrollWidth<=x.clientWidth')
        proof['steps'].append('repeat import preserves original planting; three private workflows; restart preserves records; interactive harvest adds inventory; rollback detaches both batches without deleting selected files')
        panel.locator('nav [data-tab="move"]').click()
        rescanned=t/'resume';rescanned.mkdir()
        (rescanned/'b.md').write_text('new item',encoding='utf-8')
        endpoint=ref[0]+'/plugins/qx-life/assets-state'
        interrupted={}
        def pause_during_begin(request):
            begin=request.fetch()
            assert begin.ok and request.request.post_data_json['action']=='begin'
            interrupted.update(batch=begin.json()['batchId'],session=request.request.post_data_json['session'])
            panel.locator('#asset-stop').click()
            request.fulfill(response=begin)
        page.route(endpoint,pause_during_begin,times=1)
        panel.locator('#asset-files').set_input_files(str(rescanned))
        expect(panel.locator('#status')).to_contain_text('已暂停')
        batch,session=interrupted['batch'],interrupted['session']
        expect(panel.locator('#migration-batches')).to_contain_text('0 文件')
        expect(panel.locator('#preview')).to_be_hidden()
        # Reproduce a file that had reached the vault before another interruption.
        headers={'X-QX-Session':session,'X-QX-Batch':batch,'X-QX-Name':'a.md','Content-Type':'application/octet-stream'}
        original=page.request.post(ref[0]+'/plugins/qx-life/assets-file',headers=headers,data=b'original')
        assert original.ok and original.json()['ok']
        def resume():
            with page.expect_file_chooser() as cf:
                panel.get_by_role('button',name='继续这个批次').click()
            cf.value.set_files(str(rescanned))
        a=rescanned/'a.md'
        for version in (None,b'changed'):
            if version:a.write_bytes(version)
            with page.expect_response(lambda r:r.url.startswith(ref[0]+'/plugins/qx-life/assets-') and r.status==409):
                resume()
            expect(panel.locator('#status')).to_contain_text('请恢复原目录')
            expect(panel.locator('#preview')).to_be_hidden()
        a.write_bytes(b'original')
        resume()
        expect(panel.locator('#preview-files input:checked')).to_have_count(2)
        panel.locator('#asset-cancel').click()
        expect(panel.locator('#preview')).to_be_hidden()
        expect(panel.locator('#status')).to_contain_text('已取消暂存')
        proof['steps'].append('pause during begin; resume rejects missing/changed files; restored directory previews exactly both files')
        # The stopped target's CLI and the actual restarted app must share one vault.
        def fingerprint():
            return {str(f.relative_to(folder)):hashlib.sha256(f.read_bytes()).hexdigest()
                    for f in folder.rglob('*') if f.is_file()}
        def cli(action,*opts,expected=0):
            reply=subprocess.run(['node',str(root/'assets/import-cli.mjs'),action,'--target',str(trial),*opts],
                                 text=True,capture_output=True,encoding='utf-8',timeout=20)
            assert reply.returncode==expected,(reply.stderr,reply.stdout)
            return json.loads(reply.stdout) if expected==0 else reply.stderr
        assert 'stop-target-before-cli' in cli('preview','--source',str(folder),expected=1)
        page.goto('about:blank')
        runtime.close()
        (folder/'room').rename(folder/'设置')
        before_source=fingerprint()
        preview=cli('preview','--source',str(folder))
        assert [item['warning'] for item in preview['items'] if item['kind']=='sqlite']==['projected-tables']
        assert cli('audit')['count']==0
        proof_args=('--batch',preview['batchId'],'--digest',preview['digest'])
        receipt=cli('confirm',*proof_args,'--all')
        ids=','.join(item['id'] for item in preview['items'])
        assert cli('confirm',*proof_args,'--ids',ids)==receipt
        assert receipt['verified'] and cli('audit')['count']==len(preview['items'])
        runtime=host.Run(SimpleNamespace(node='node',upstream=args.upstream),trial);ref[0]=runtime.ready()['url']
        panel=openit()
        panel.locator('nav [data-tab="room"]').click()
        expect(panel.locator('#world-select')).to_contain_text('设置')
        expect(panel.locator('#crop-name')).to_have_text('番茄')
        expect(panel.locator('#world-plans')).to_contain_text('给番茄画一张速写')
        expect(panel.locator('[data-world="create"]')).to_be_hidden()
        panel.locator('nav [data-tab="gallery"]').click()
        expect(panel.locator('.qg-preview img').first).to_be_visible()
        page.goto('about:blank')
        runtime.close()
        assert cli('retract','--batch',preview['batchId'],'--yes')['state']=='retracted'
        assert cli('audit')['count']==0
        assert fingerprint()==before_source
        proof['steps'].append('running target blocks CLI; stopped target imports audited SQLite plus settings-named World; replay and restart show old cottage/gallery; rollback keeps source byte-identical')
        assert not errors,errors
        assert not blocked,blocked
        proof['ok']=True
    finally:
        sp.close();runtime.close(False)
        print(json.dumps(proof,ensure_ascii=False))
