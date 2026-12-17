"""Native gallery end-to-end. Synthetic artwork, one synthetic tone, no real models."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import hashlib, importlib.util, json, math, os, struct, sys, tempfile, types, wave, zlib

sys.dont_write_bytecode = True
project = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("native",project/'native-runtime'/'test-native.py')
k = importlib.util.module_from_spec(spec);spec.loader.exec_module(k)

def art(i):
    """Deterministic abstract landscapes for the synthetic integration suite."""
    palettes = [
        ('f9e9b8','fffbec','daa068','ba6252','69363d'),
        ('dce4dc','fef9e2','98b6a4','577969','2f5149'),
        ('343459','f2ddbf','655982','4f456c','191e39'),
        ('e3c8dc','fff6e6','b6879d','945472','5b374f'),
        ('e9e6d8','e7b270','a3bcb7','698d8c','25495b'),
        ('fbdeaa','fdf2d9','e5b16d','9c8252','4b5a3d')]
    palette=[bytes.fromhex(x) for x in palettes[i%len(palettes)]]
    w,h=360,270
    def chunk(tag,data):
        part=tag+data
        return struct.pack('>I',len(data))+part+struct.pack('>I',zlib.crc32(part))
    cx,cy=82+(i*77)%214,67+(i*37)%24
    def line(layer,x):
        return 118+37*layer+26*math.sin((x+layer*112+i*36)*.018)+8*math.sin((x+i*12)*.042)
    ridges=[[line(j,x) for j in range(3)] for x in range(w)]
    def pixel(x,y):
        a,b,c=ridges[x]
        if y>=c:return palette[4]
        if y>=b:return palette[3]
        if y>=a:return palette[2]
        if (x-cx)**2+(y-cy)**2<=28**2:return palette[1]
        return palette[0]
    raw=b''.join(b'\x00'+b''.join(pixel(x,y) for x in range(w)) for y in range(h))
    return (b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+
            chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b''))

def fixture(folder):
    names=['落日的回声','雨后松林','青蓝的夜','春山一角','隔岸的灯','麦田边上','归途','松径','星河','微风','远航','收获','小鹿','青苔','短梦']
    for i,title in enumerate(names):
        data=art(i)
        filename='画册/'+title+'.png'
        f=folder/filename;f.parent.mkdir(exist_ok=True);f.write_bytes(data)
        meta={'schema':'qx-art/1','sha256':hashlib.sha256(data).hexdigest(),'title':title,
            'created':f'2026-12-{29-i:02d}T18:40:00Z','collection':['featured','ordinary','draft'][i%3],
            'description':'一张来自旧家的合成练习，留下当天的颜色。','source':'合成画册',
            'tags':['黄昏' if not i else '远山','试色'],'category':'山景','model':'本机合成样本',
            'parameters':{'width':360,'height':270,'seed':i}}
        Path(str(f)+'.qx-art.json').write_text(json.dumps(meta,ensure_ascii=False),encoding='utf-8')
    (folder/'重复图.png').write_bytes(art(0))
    (folder/'diary').mkdir()
    (folder/'diary'/'2026-12-30.md').write_text('合成日记正文 CANARY_DIARY_BODY',encoding='utf-8')
    (folder/'activity').mkdir()
    (folder/'activity'/'2026-12-30.jsonl').write_text(json.dumps(
        {'time':'2026-12-30T13:00:00Z','tool':'fixture','summary':'傍晚一起散步','outside':False,'status':'ok'},
        ensure_ascii=False),encoding='utf-8')
    with wave.open(str(folder/'本机试音.wav'),'wb') as w:
        w.setparams((1,1,8000,0,'NONE','not compressed'))
        w.writeframes(bytes(round(128+7*math.sin(.15*i)) for i in range(8000*4)))

def run():
    shots=Path(os.environ.get('QX_GALLERY_SHOTS','gallery-shots')).resolve()
    shots.mkdir(parents=True,exist_ok=True)
    args=types.SimpleNamespace(node=os.environ.get('NODE','node'),upstream=Path(os.environ['WHALELIFE_ROOT']).resolve())
    completed=[];errors=[];media=[];blocked=[];gallery_actions=[]
    with tempfile.TemporaryDirectory() as td,sync_playwright() as pw:
        folder=Path(td)/'合成资料';folder.mkdir();fixture(folder)
        host=k.Run(args,Path(td)/'data')
        try:
            url=host.ready()['url']
            browser=pw.chromium.launch(executable_path=os.environ['CHROMIUM'],args=['--no-sandbox'])
            page=browser.new_page(viewport={'width':1430,'height':890},locale='zh-CN',timezone_id='America/New_York')
            page.set_default_timeout(9000)
            def guard(r):
                req=r.request
                if req.url.startswith(url+'/'):
                    if req.url.endswith('/gallery'):
                        payload=req.post_data_json
                        gallery_actions.append(payload['action'])
                        if payload['action']=='media':media.append(payload['id'])
                    return r.continue_()
                blocked.append(req.url)
                r.abort()
            page.route('**/*',guard)
            page.on('pageerror',lambda err:errors.append(str(err)))
            k.login(page,url)
            page.get_by_role('link',name='千星·生活资产').click()
            area=page.frame_locator('iframe.extension-frame')
            panel=area.locator('#gallery-panel')
            tab=area.locator('nav [data-tab=gallery]')
            tab.click()
            expect(panel).to_contain_text('还没有作品')
            first_open=gallery_actions.copy()
            if os.environ.get('QX_GALLERY_EXPECT_REUSE')!='measure':
                assert first_open==['list'],first_open
            panel.get_by_role('button',name='选择资料夹').click()
            expect(area.locator('#asset-choose')).to_be_visible()
            with page.expect_file_chooser() as event:
                area.locator('#asset-choose').click()
            event.value.set_files(folder)
            expect(area.locator('#preview-summary')).to_contain_text('34 个',timeout=18000)
            area.locator('#asset-confirm').click()
            expect(area.locator('#status')).to_contain_text('已核验')
            completed.append('real private folder picker, staged 34 files and single owner confirmation')
            assert not media
            tab.click()
            expect(panel.locator('.qg-count')).to_contain_text('16 件')
            expect(panel.locator('.qg-preview img').first).to_be_visible()
            expect(panel.locator('.qg-preview')).to_have_count(12)
            expect(panel.locator('.qg-title').first).to_have_text('落日的回声')
            expect(panel.locator('.qg-caption').first).to_contain_text('2026-12-30')
            page.wait_for_timeout(270)
            lazy=len(media)
            assert 0<lazy<12, lazy
            page.screenshot(path=shots/'01-gallery-light.png')
            completed.append(f'valid thumbnails, one media record per digest, lazy first frame {lazy}/12, Beijing date')
            digest=hashlib.sha256(art(0)).hexdigest()
            count_before=media.count(digest)
            panel.locator('.qg-preview').first.click()
            expect(panel.locator('.qg-large .qg-zoom img')).to_be_visible()
            expect(panel.locator('h2')).to_have_text('落日的回声')
            reuse={'bytes_per_original':len(art(0)),'list_reads':count_before,'detail_additional_reads':media.count(digest)-count_before}
            if os.environ.get('QX_GALLERY_EXPECT_REUSE')!='measure':
                assert reuse['list_reads']==1 and reuse['detail_additional_reads']==0,reuse
            expect(panel).to_contain_text('种子 0')
            expect(panel).to_contain_text('原始来源 · 2 处')
            panel.locator('.qg-zoom').click()
            expect(panel.locator('.qg-overlay')).to_be_visible()
            page.keyboard.press('Escape')
            expect(panel.locator('.qg-overlay')).to_be_hidden()
            page.keyboard.press('ArrowRight')
            expect(panel.locator('h2')).to_have_text('雨后松林')
            panel.get_by_role('button',name='上一件').click()
            expect(panel.locator('h2')).to_have_text('落日的回声')
            panel.locator('.qg-star').click()
            expect(panel.locator('.qg-star')).to_have_attribute('aria-pressed','true')
            panel.get_by_text('编辑资料与关联',exact=True).click()
            editor=panel.locator('.qg-form')
            editor.get_by_label('作品说明').fill('想把那天见到的色彩留在这里。')
            editor.get_by_text('关联作品、日记和共同经历').click()
            editor.get_by_label('关联类型').select_option('diary')
            editor.get_by_role('button',name='2026-12-30 日记').click()
            editor.get_by_label('关联类型').select_option('experience')
            editor.get_by_role('button',name='傍晚一起散步').click()
            editor.get_by_label('关联类型').select_option('art')
            editor.get_by_role('button',name='雨后松林').click()
            editor.get_by_role('button',name='保存资料').click()
            expect(panel.locator('.qg-body')).to_have_text('想把那天见到的色彩留在这里。')
            expect(panel.locator('.qg-meta')).to_contain_text('共同经历 · 傍晚一起散步')
            expect(panel.locator('.qg-meta')).to_contain_text('日记 · 2026-12-30 日记')
            expect(panel).not_to_contain_text('CANARY_DIARY_BODY')
            expect(panel.locator('.qg-large .qg-zoom img')).to_be_visible()
            page.screenshot(path=shots/'02-gallery-detail.png')
            completed.append('open full image, zoom/escape, keyboard and button navigation, favorite, edit, link work + diary + experience')
            panel.get_by_role('button',name='返回相册').click()
            panel.get_by_role('button',name='只看收藏').click()
            expect(panel.locator('.qg-count')).to_contain_text('共 1 件')
            panel.get_by_role('button',name='只看收藏').click()
            panel.get_by_label('时间排序').select_option('asc')
            expect(panel.locator('.qg-title').first).to_have_text('短梦')
            panel.get_by_label('搜索相册').fill('黄昏')
            panel.get_by_role('button',name='搜索',exact=True).click()
            expect(panel.locator('.qg-count')).to_contain_text('共 1 件')
            panel.get_by_label('搜索相册').fill('')
            panel.get_by_role('button',name='搜索',exact=True).click()
            panel.get_by_label('作品状态').select_option('draft')
            expect(panel.locator('.qg-count')).to_contain_text('共 5 件')
            panel.get_by_label('作品状态').select_option('')
            panel.get_by_role('button',name='下一页').click()
            expect(panel.locator('.qg-preview')).to_have_count(4)
            panel.locator('.qg-preview').first.click()
            panel.get_by_role('button',name='上一件').click()
            expect(panel.locator('.qg-detail')).to_be_visible()
            expect(panel).to_contain_text('12 / 16')
            panel.get_by_role('button',name='返回相册').click()
            completed.append('search, collection, favorite and sort filters, page navigation across boundary')
            panel.get_by_label('媒体类型').select_option('audio')
            expect(panel.locator('.qg-count')).to_contain_text('共 1 件')
            panel.locator('.qg-preview').first.click()
            requests_before_enqueue=len(media)
            panel.get_by_role('button',name='加入播放队列').click()
            expect(panel).to_contain_text('等待播放')
            assert len(media)==requests_before_enqueue
            panel.get_by_role('button',name='开始播放').click()
            expect(panel).to_contain_text('本机播放，不上传音频')
            panel.get_by_role('button',name='加入播放队列').click()
            expect(panel.locator('.qg-player ol li')).to_have_count(1)
            panel.get_by_role('button',name='下一首').click()
            expect(panel.locator('.qg-player ol li')).to_have_count(0)
            panel.get_by_role('button',name='停止并清空').click()
            expect(panel.locator('.qg-player')).to_be_hidden()
            completed.append('synthetic PCM audio: enqueue without fetching, explicit start, queue, next, release')
            page.emulate_media(color_scheme='dark')
            page.set_viewport_size({'width':960,'height':860})
            area.locator('nav [data-tab=today]').click()
            expect(panel.locator('img')).to_have_count(0)
            tab.click()
            expect(panel.locator('.qg-preview img').first).to_be_visible()
            expect(panel.locator('.qg-star').first).to_have_attribute('aria-pressed','true')
            assert panel.evaluate('(p)=>p.ownerDocument.documentElement.scrollWidth<=p.ownerDocument.documentElement.clientWidth+1')
            page.wait_for_timeout(150)
            page.screenshot(path=shots/'03-gallery-dark.png')
            completed.append('tab reset revokes media and restores durable metadata; dark theme without width overflow')
            area.locator('nav [data-tab=move]').click()
            page.once('dialog',lambda d:d.accept())
            area.get_by_role('button',name='撤回这一批').first.click()
            expect(area.locator('#status')).to_contain_text('已撤回')
            tab.click()
            expect(panel).to_contain_text('还没有作品')
            expect(panel.locator('img')).to_have_count(0)
            assert not errors and not blocked and not k.requests, (errors,blocked)
            completed.append('retract batch, no media visible, no external origins or model requests')
            browser.close()
        except Exception:
            if 'page' in locals() and not page.is_closed():
                page.screenshot(path=shots/'failure.png')
                if 'area' in locals():
                    try:print(area.locator('body').inner_text(timeout=600)[:1100])
                    except Exception:pass
            print(host.logs[-15:],errors,blocked)
            raise
        finally:
            host.close()
    print(json.dumps({'ok':True,'steps':completed,'synthetic':True,'media_requests':len(media),'original_reuse':reuse,'first_open':first_open},ensure_ascii=False))

if __name__=='__main__':run()
