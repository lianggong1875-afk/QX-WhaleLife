"""Exercise repeated original user paths on the pinned native host, using only fresh data."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
from statistics import median
import sys
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
from playwright.sync_api import sync_playwright, expect

sys.dont_write_bytecode = True
root = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('native', root/'native-runtime'/'test-native.py')
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)

def owned_tree(pid):
    if not sys.platform.startswith('linux'):
        return None
    result, children = {}, {}
    for entry in Path('/proc').iterdir():
        if not entry.name.isdigit():
            continue
        try:
            fields = (entry/'stat').read_text().rsplit(')',1)[1].split()
            if fields[0] != 'Z':
                children.setdefault(int(fields[1]),[]).append(int(entry.name))
        except (FileNotFoundError, PermissionError, IndexError, ValueError):
            continue
    stack = [pid]
    while stack:
        task = stack.pop()
        base = Path('/proc')/str(task)
        try:
            stats = dict(line.split(':',1) for line in (base/'status').read_text().splitlines() if ':' in line)
            stack.extend(children.get(task,[]))
            result[task] = {'rssKiB':int(stats['VmRSS'].split()[0]),'threads':int(stats['Threads']), 'fds':len(list((base/'fd').iterdir()))}
        except (FileNotFoundError, ProcessLookupError, PermissionError, KeyError):
            continue
    return result

def disk(path):
    return sum(p.stat().st_size for p in path.rglob('*') if p.is_file() and not p.is_symlink())

def summarize(pid, data):
    processes = owned_tree(pid)
    if processes is not None: assert pid in processes, 'running process counters unavailable'
    return {'ownedProcesses':len(processes),'rssKiB':sum(p['rssKiB'] for p in processes.values()),
            'fds':sum(p['fds'] for p in processes.values()),'threads':sum(p['threads'] for p in processes.values()),
            'dataBytes':disk(data)} if processes is not None else {'dataBytes':disk(data)}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--upstream',type=Path,required=True)
    p.add_argument('--chromium',type=Path,required=True)
    p.add_argument('--loops',type=int,default=12)
    p.add_argument('--restarts',type=int,default=3)
    p.add_argument('--idle',type=int,default=65)
    args=p.parse_args()
    if not (1<=args.loops<=500 and 1<=args.restarts<=20 and 0<=args.idle<=86400):
        p.error('invalid soak parameters')
    observations=[]
    critical=['native-runtime.lock','native-runtime.json']
    with TemporaryDirectory(prefix='qx-native-soak-') as folder,sync_playwright() as pw:
        data=Path(folder)/'合成 压力'
        browser=pw.chromium.launch(executable_path=str(args.chromium),args=['--no-sandbox','--disable-background-networking'])
        timings=[]
        try:
            for lap in range(args.restarts):
                host=native.Run(SimpleNamespace(node=os.environ.get('NODE','node'),upstream=args.upstream),data)
                page=None
                try:
                    endpoint=host.ready(); url=endpoint['url']; wid=host.proc.pid
                    bad=[]; external=[]
                    page=browser.new_page(viewport={'width':1240,'height':900})
                    def only(r):
                        if r.request.url.startswith(url+'/'):return r.continue_()
                        external.append(r.request.resource_type);return r.abort()
                    page.route('**/*',only)
                    page.on('pageerror',lambda exc:bad.append(type(exc).__name__))
                    native.login(page,url)
                    start=summarize(wid,data)
                    # The document paints before the deferred module binds its buttons.
                    script_requests=[]
                    def hold_module(route): script_requests.append(route)
                    if lap==0: page.route('**/assets.js',hold_module)
                    for i in range(args.loops):
                        began=time.monotonic()
                        page.get_by_role('link',name='千星·生活资产',exact=True).click()
                        assets=page.frame_locator('iframe.extension-frame')
                        gallery=assets.locator('nav [data-tab="gallery"]')
                        if lap==0 and i==0:
                            for _ in range(30):
                                if script_requests: break
                                page.wait_for_timeout(50)
                            assert len(script_requests)==1, 'deferred assets module request not observed'
                            try:
                                expect(gallery).to_be_disabled()
                            finally:
                                script_requests[0].continue_()
                                page.unroute('**/assets.js',hold_module)
                        gallery.click()
                        expect(assets.locator('#gallery-panel')).to_contain_text('还没有作品')
                        page.get_by_role('link',name='千星生活',exact=True).click()
                        ideas=page.frame_locator('iframe.extension-frame')
                        ideas.get_by_role('button',name='想做的事',exact=True).click()
                        expect(ideas.locator('#ideas-status')).to_have_text('已打开当前私聊清单。')
                        page.locator('a[data-page="chat"]').click()
                        expect(page.locator('#chat-input')).to_be_visible()
                        expect(page.locator('iframe.extension-frame')).to_have_count(0)
                        timings.append(round(1000*(time.monotonic()-began)))
                    after_switch=summarize(wid,data)
                    if lap==args.restarts-1 and args.idle:
                        page.wait_for_timeout(args.idle*1000)
                    observed=summarize(wid,data)
                    assert not bad and not external,(bad,external)
                    observations.append({'round':lap+1,'started':start,'afterSwitches':after_switch,'afterIdle':observed,
                                         'idleSeconds':args.idle if lap==args.restarts-1 else 0})
                    children=list((owned_tree(wid) or {}).keys())
                finally:
                    try:
                        if page:page.context.close()
                    finally:host.close()
                for key in critical:
                    assert not (data/key).exists(),key
                if children:
                    for _ in range(60):
                        if not any((Path('/proc')/str(x)).exists() for x in children):break
                        time.sleep(0.05)
                    assert not any((Path('/proc')/str(x)).exists() for x in children),'owned child remains after stop'
        finally:browser.close()
    times=sorted(timings)
    print(json.dumps({'ok':True,'synthetic':True,'fixtureConfiguredProvider':False,'blockedBrowserRequests':0,'checkedNavigationDisabledBeforeModule':True,'switchLoops':len(times),'restarts':args.restarts,
                      'medianMs':round(median(times)),'p95Ms':times[int((len(times)-1)*.95)],'runs':observations},ensure_ascii=False))

if __name__=='__main__': main()
