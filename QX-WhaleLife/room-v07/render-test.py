#!/usr/bin/env python3
"""Exercise the real WebGL bundle through an authenticated same-origin iframe fixture."""
from argparse import ArgumentParser
from datetime import datetime, timezone, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread
import json
from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parent
STATIC=json.loads((ROOT/'manifest.json').read_text())
BASE='/plugins/qx-life/'
COOKIE='QX-Room-Fixture=isolated'

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def send_bytes(self,status,mime,body,cookie=None):
        self.send_response(status)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; frame-src 'self'; frame-ancestors 'self'; connect-src 'self'; img-src 'self'")
        if cookie: self.send_header('Set-Cookie',cookie)
        self.end_headers()
        self.wfile.write(body)
    def do_GET(self):
        if self.path=='/':
            self.send_bytes(200,'text/html',b'<style></style><iframe title="Room" src="'+(BASE+'room-v07/room.html').encode()+b'" width="940" height="610"></iframe>',COOKIE+'; HttpOnly; SameSite=Strict; Path=/')
        elif self.path.startswith(BASE+'room-v07/') and self.path.rsplit('/',1)[-1] in STATIC and self.headers.get('Cookie')==COOKIE:
            file=self.path.rsplit('/',1)[-1]
            self.send_bytes(200,STATIC[file],(ROOT/file).read_bytes())
        elif self.path in (BASE+'cottage-persona.png',BASE+'cottage-walk.png') and self.headers.get('Cookie')==COOKIE:
            self.send_bytes(200,'image/png',(ROOT.parent/'native-life'/self.path.rsplit('/',1)[-1]).read_bytes())
        else:
            self.send_bytes(404,'text/plain',b'not found')
    def do_POST(self):
        if self.path!=BASE+'room-snapshot' or self.headers.get('Cookie')!=COOKIE or self.rfile.read(2)!=b'{}':
            self.send_bytes(403,'application/json',b'{}')
            return
        self.server.snapshot_reads+=1
        self.send_bytes(200,'application/json',json.dumps(self.server.snapshot).encode())

def main():
    ap=ArgumentParser(description=__doc__)
    ap.add_argument('--chromium',default='/tmp/chromium')
    ap.add_argument('--screenshots',type=Path)
    args=ap.parse_args()
    server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
    base=f'http://127.0.0.1:{server.server_port}'
    noon=int(datetime(2026,12,15,12,tzinfo=timezone(timedelta(hours=8))).timestamp()*1000)
    cottage={'at':'desk','placeName':'书桌','seed':817,'generator':1,'revision':'fixture','position':[2.78,-.72,0],
             'weather':'sunny','changes':{},'pot':None,'laundry':None,'crop':{'name':'合成番茄','stage':'ripe','thirsty':False}}
    server.snapshot={'now':noon,'timeZone':'Asia/Shanghai','state':'available','due':True,'nextAt':noon+3600000,'cottage':cottage}
    server.snapshot_reads=0
    t=Thread(target=server.serve_forever,daemon=True);t.start()
    errors=[];external=[]
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=args.chromium,headless=True,args=['--no-sandbox','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader'])
            page=browser.new_page(viewport={'width':1030,'height':680})
            page.on('pageerror',lambda error:errors.append(str(error)))
            page.on('request',lambda req:external.append(req.url) if not req.url.startswith(base+'/') else None)
            page.goto(base)
            room=page.frame_locator('iframe')
            canvas=room.locator('canvas')
            expect(canvas).to_have_attribute('data-drawn','true',timeout=25000)
            expect(canvas).to_have_attribute('data-portrait','visible')
            expect(canvas).to_have_attribute('data-plant','ripe')
            expect(room.locator('#location')).to_have_text('位置：书桌')
            expect(room.locator('#state')).to_have_text('有本机约定到期')
            expect(room.locator('#alarm')).to_have_text('下一次检查 13:00')
            assert canvas.evaluate("(el)=>el.getContext('webgl2')!==null"),'real WebGL 2 context required'
            def diff_fraction(first, second):
                with Image.open(BytesIO(first)) as a, Image.open(BytesIO(second)) as b:
                    delta=ImageChops.difference(a.convert('RGB'),b.convert('RGB')).convert('L')
                    return sum(delta.histogram()[20:])/(a.width*a.height)
            day=canvas.screenshot()
            with Image.open(BytesIO(day)) as im:
                sampled=im.convert('RGB').resize((180,120))
                assert len(set(sampled.get_flattened_data() if hasattr(sampled,"get_flattened_data") else sampled.getdata()))>450,'actual room frame must not be a flat CSS backdrop'
            box=canvas.bounding_box()
            page.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2)
            page.mouse.wheel(0,-190)
            page.wait_for_timeout(175)
            assert diff_fraction(canvas.screenshot(),day)>.03,'wheel zoom must change real render output'
            room.locator('#reset').click()
            page.wait_for_timeout(140)
            assert diff_fraction(canvas.screenshot(),day)<.02,'reset must restore the view apart from animated pixels'
            if args.screenshots:
                args.screenshots.mkdir(parents=True,exist_ok=True)
                page.screenshot(path=args.screenshots/'world-room-day.png')
            server.snapshot={'now':noon+10*3600000,'timeZone':'Asia/Shanghai','state':'quiet','due':False,'nextAt':None,
                             'cottage':{**cottage,'at':'garden','placeName':'菜圃','position':[-3,3.6,-.3]}}
            expect(room.locator('#state')).to_have_text('安静时段',timeout=20000)
            expect(room.locator('#location')).to_have_text('位置：菜圃',timeout=35000)
            night=canvas.screenshot()
            assert night!=day,'the real renderer must change lighting with the world hour'
            if args.screenshots: page.screenshot(path=args.screenshots/'world-room-night.png')
            reads=server.snapshot_reads
            page.locator('iframe').evaluate("(frame)=>frame.remove()")
            page.wait_for_timeout(15500)
            assert server.snapshot_reads==reads,'detached room must stop refreshing'
            assert not external,external
            assert not errors,errors
            browser.close()
    finally:
        server.shutdown();server.server_close();t.join()
    print(json.dumps({'success':True,'webgl2':True,'browserFixture':True,'assertions':['real scene pixels','state and local alarm','zoom and reset','different day/night frame','detached iframe stops polling','zero external requests and page errors']},ensure_ascii=False))

if __name__=='__main__':main()
