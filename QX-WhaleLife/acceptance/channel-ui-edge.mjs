// Run on Windows with Node 24, QX_EDGE set to msedge.exe, and a pinned WhaleLife checkout.
// Only disposable fixtures and loopback services; no QQ account, DSH process, or vendor is contacted.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, parse} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withNativeEdge} from './starmap-edge.mjs';
import {openTide} from '../native-life/qq-tide.mjs';
import {verifyQQDeliveryPanel} from './qq-delivery-edge.mjs';

const [upstream, output, tempRoot = tmpdir()] = process.argv.slice(2);
const edge = process.env.QX_EDGE;
const receiptsOnly = process.argv.slice(5).includes('--qq-receipts');
const pendingReply = Promise.withResolvers();
assert.ok(isAbsolute(upstream ?? '') && isAbsolute(edge ?? '') && (!output || isAbsolute(output)) && isAbsolute(tempRoot),
  'QX_EDGE=<absolute Edge path>; node acceptance/channel-ui-edge.mjs <absolute WhaleLife> [absolute screenshot dir] [absolute temporary dir]');
const {WebSocket, WebSocketServer} = createRequire(join(upstream, 'package.json'))('ws');
const temp = await realpath(tempRoot);
assert.ok(!existsSync(join(parse(temp).root, 'SnowCat.Portable')), 'Use a temporary drive without an installed SnowCat.Portable profile.');
const stage = await mkdtemp(join(temp, 'qx-channel-ui-'));
const data = join(stage, 'data'), hostDir = join(data, 'host'), configDir = join(hostDir, 'config'), appData = join(stage, 'appdata');
const snowConfig = join(appData, 'SnowCat', 'config', 'onebot11_91.json');
const project = fileURLToPath(new URL('..', import.meta.url));
const qq = new WebSocketServer({host: '127.0.0.1', port: 0});
const qqToken = 'SYNTHETIC-LOCAL-QQ-TOKEN-987';
const outgoing = [], qqWire = [], desktopWire = [], sentTexts = [];
const longReply = ['今天开花了。'.repeat(7), '我还想跟你说。'.repeat(6), '明天接着画。'.repeat(7)].join('\n');
const runtime = body => {
  const frame = body.messages.find(m => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('【本次对话运行事实】'));
  return frame ? JSON.parse(frame.content.split('\n').at(-1)) : null;
};
let peer, chatCalls = 0, qqConnections = 0, qqAccount = 91, qqModelCheck = false, assetRequests = 0;
qq.on('connection', (socket, req) => {
  assert.equal(req.headers.authorization, 'Bearer '+qqToken);
  peer = socket; qqConnections++;
  socket.on('message', raw => {
    const request = JSON.parse(String(raw));
    let result = ({get_login_info: {user_id: qqAccount, nickname: '合成千星'}, get_status: {online: true, good: true}})[request.action];
    if (!result) {
      outgoing.push(request.action);
      if (qqModelCheck && request.action === 'send_private_msg') {
        sentTexts.push(request.params.message.at(-1).data.text);
        result = {message_id: 1800+outgoing.length};
      }
    }
    if (receiptsOnly && request.action === 'send_private_msg' && request.params.message.at(-1).data.text === '拒发样本')
      return socket.send(JSON.stringify({echo: request.echo, status: 'failed', retcode: 1200, wording: 'PRIVATE_QQ_DIAGNOSTIC'}));
    socket.send(JSON.stringify({echo: request.echo, status: result ? 'ok' : 'failed', retcode: result ? 0 : 1, data: result}));
  });
});
const model = createServer(async(req, res) => {
  if (req.url === '/never-load-attachment') {
    assetRequests++;
    return res.writeHead(404).end();
  }
  try {
    assert.equal(req.url, '/v1/chat/completions');
    let text = ''; for await(const chunk of req)text += chunk;
    const body = JSON.parse(text);
    if (!qqModelCheck)assert.doesNotMatch(text, /此刻的潮汐/u, 'QQ state never goes to desktop or its tool continuation');
    if (qqModelCheck) {
      assert.equal(body.messages.at(-1)?.role, 'user');
      assert.match(body.messages.at(-1).content, /^换模验收/u);
      const prompt = body.messages.at(-1).content;
      const desktop = prompt.startsWith('换模验收：桌面'), group = prompt.startsWith('换模验收：群拟稿');
      if (group)assert.ok(!body.tools?.length);
      else if (!desktop && !receiptsOnly)assert.deepEqual(body.tools?.map(t => t.function.name), ['qx_owner_appointment', 'qx_thought']);
      (desktop ? desktopWire : qqWire).push(body);
      assert.equal(body.stream, true);
      const background = runtime(body);
      const echo = body.messages.some(m => String(m.content).includes('旧同模型留存口令'));
      let content = '收到这条合成私聊。';
      if (receiptsOnly) {
        if (prompt.includes('拒发样本')) content = '拒发样本';
        else if (prompt.includes('空正文')) content = '';
        else if (prompt.includes('只有标记')) content = '<|im_end|>';
        else if (prompt.includes('慢回合')) { await pendingReply.promise; content = '暂停后的正文'; }
        else content = longReply;
      } else if (prompt === '换模验收：另一个登录账号')content = longReply;
      else if (background)content = '收到的请求标识：'+background.current.requested;
      else if (echo)content = '合成模型回显了旧同模型留存口令。';
      return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
        'data: '+JSON.stringify({model: (desktop ? 'desktop-' : group ? 'group-' : 'dm-')+body.model,
          choices: [{index: 0, delta: {content}, finish_reason: 'stop'}]})+'\n\ndata: [DONE]\n\n');
    }
    chatCalls++;
    let delta = {content: '合成草案已准备，等你确认。'}, finish_reason = 'stop';
    if (body.messages.at(-1)?.role === 'user') {
      assert.ok(body.messages.at(-1).content.includes('合成验收：请拟一项 DSH 委托'));
      assert.ok(body.tools.some(row => row.function.name === 'qx_dsh_handoff'));
      delta = {tool_calls: [{index: 0, id: 'call_ui_sample', type: 'function', function: {
        name: 'qx_dsh_handoff', arguments: JSON.stringify({
          action: 'prepare', title: '核对样例构建清单', summary: '在合成工作区核对三份示例文档，不实际执行工程任务。',
        }),
      }}]}; finish_reason = 'tool_calls';
    }
    res.writeHead(200, {'Content-Type': 'text/event-stream'});
    res.end('data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason}]})+'\n\ndata: [DONE]\n\n');
  } catch {
    res.writeHead(422, {'Content-Type': 'application/json'}).end(JSON.stringify({error: {type: 'invalid_request_error'}}));
  }
});
model.listen(0, '127.0.0.1'); await once(model, 'listening'); if (!qq.address())await once(qq, 'listening');
const writeSnowToken = token => writeFile(snowConfig, JSON.stringify({network: {websocketServers: [
  {enable: true, host: '127.0.0.1', port: qq.address().port, messagePostFormat: 'array', token},
  {enable: true, host: '127.0.0.1', port: 2, messagePostFormat: 'array', token: ''}
]}}));
const system = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(k)));
const within = (promise, ms) => Promise.race([promise, delay(ms, undefined, {ref: false}).then(() => {throw Error('fixture timeout');})]);
let proc, exit;
async function launch() {
  proc = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {windowsHide: true, env: {...system, HOME: stage, USERPROFILE: stage, APPDATA: appData, LOCALAPPDATA: appData, TEMP: stage, TMP: stage, TMPDIR: stage}, stdio: ['pipe', 'pipe', 'inherit']});
  exit = once(proc, 'exit'); void exit.catch(() => {});
  return within(new Promise((resolve, reject) => {
    let text = '';
    proc.stdout.setEncoding('utf8').on('data', value => {
      text += value;
      for (const line of text.split('\n')) {
        if (line.startsWith('QX-NATIVE-READY '))resolve(JSON.parse(line.slice('QX-NATIVE-READY '.length)));
      }
    });
    exit.then(() => reject(Error('native host did not start')), reject);
  }), 15000);
}
async function closeHost() {
  if (proc?.exitCode !== null)return;
  proc.stdin.end('stop\n');
  try {assert.equal((await within(exit, 12000))[0], 0);}
  finally {if (proc.exitCode === null) {proc.kill(); await within(exit, 2000).catch(() => {});}}
}
try {
  await mkdir(dirname(snowConfig), {recursive: true});
  await writeSnowToken(qqToken);
  await launch();
  await closeHost();
  await mkdir(configDir, {recursive: true});
  await mkdir(join(hostDir, 'memory', 'personas'), {recursive: true});
  const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const config = {...stock, web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    memory: {...stock.memory, root: 'memory', history_scope: 'session'}, diagnostics: {enabled: false},
    providers: ['synthetic', 'elsewhere'].map(id => ({id, name: '本机合成样例'+id, protocol: 'openai-compatible',
      base_url: 'http://127.0.0.1:'+model.address().port+'/v1', api_key: 'loopback-only-key'})),
    models: ['synthetic', 'synthetic-b', 'elsewhere'].map(id => ({id, type: 'chat', name: id, model: id,
      provider: id === 'elsewhere' ? id : 'synthetic', context_window: 8192, enabled: true})),
    model_bindings: {chat: 'synthetic'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'synthetic', permission: 'ask'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(configDir, 'config.json'), JSON.stringify(config));
  await writeFile(join(hostDir, 'memory', 'personas', 'qx.md'), '你是千星。此隔离环境只接触测试数据。');
  // Simulate three days of local chart data in the disposable profile before connecting.
  const start = Date.now()-72*3600000;
  let at = start;
  const seed = openTide(data, '91', '81', () => at);
  for (const [index, value] of [16, 22, 35, 31, 43, 65, 52, 24, 29, 47, 53, 34, 12].entries()) {
    at = start+index*6*3600000;
    seed.set('value', value);
  }
  const {url} = await launch();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';', 1)[0];
  if (output)await mkdir(output, {recursive: true});
  await withNativeEdge({edge, profile: join(stage, 'edge'), url, cookie, WebSocket}, async({cdp, evaluate, expect}) => {
    const frame = "document.querySelector('iframe.extension-frame')?.contentDocument";
    const inner = x => "(d=>{const q=s=>d?.querySelector(s);return "+x+"})("+frame+")";
    const read = x => evaluate(inner(x)), see = x => expect(frame+" && "+inner(x));
    const click = target => read('q('+JSON.stringify(target)+').click(),true');
    async function resize(width, height = 940) {
      await cdp('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
      await expect('innerWidth==='+width+" && ("+width+">760 || getComputedStyle(document.querySelector('.workspace')).marginLeft==='0px')");
      await see('d.documentElement.clientWidth>180 && d.documentElement.scrollWidth<=d.documentElement.clientWidth');
    }
    async function nav(title) {
      const pick = "Array.from(document.querySelectorAll('#extension-nav a')).find(a=>a.textContent.trim()==="+JSON.stringify(title)+")";
      await expect('Boolean('+pick+')');
      await evaluate(pick+'.click();true');
    }
    async function shot(name) {
      if (!output)return;
      await evaluate("if(!document.querySelector('#qx-evidence-label')){const label=document.createElement('span');label.id='qx-evidence-label';label.textContent='隔离验收 · 合成数据';Object.assign(label.style,{position:'fixed',bottom:'8px',right:'12px',background:'#15354e',color:'#fff',zIndex:99999,padding:'3px 9px',borderRadius:'8px',fontSize:'12px'});document.body.append(label);}true;");
      await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false}).then(image =>
        writeFile(join(output, name+'.png'), Buffer.from(image.data, 'base64')));
    }
    await cdp('Emulation.setDeviceMetricsOverride', {width: 1220, height: 940, deviceScaleFactor: 1, mobile: false});
    await cdp('Page.navigate', {url: url+'/#chat'});
    await nav('千星·QQ');
    await see("q('#live')&&!q('#live').hidden&&q('#settings').hidden&&q('#state').textContent==='未连接'");
    await click('#show-settings');
    await see("!q('#settings').hidden&&q('#connect').elements");
    if (receiptsOnly) {
      qqModelCheck = true;
      await verifyQQDeliveryPanel({read, see, evaluate, cdp, click, resize, shot, sentTexts, qqWire,
        token: qqToken, bridge: 'ws://127.0.0.1:'+qq.address().port,
        emit: event => peer.send(JSON.stringify(event)), release: () => pendingReply.resolve()});
      return;
    }
    await see("d.querySelectorAll('#choices li').length===2");
    const callQQ = async body => {
      const result = await fetch(url+'/plugins/qx-life/qq', {method: 'POST', headers: {Cookie: cookie, Origin: url, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
      const text = await result.text();
      assert.ok(!text.includes(qqToken) && !text.includes('onebot11_91.json'));
      return {status: result.status, value: JSON.parse(text)};
    };
    const {value:{session:localSession}} = await callQQ({action: 'locate'});
    const {value:{choices}} = await callQQ({action: 'discover', session: localSession, connection: null});
    assert.equal(choices.filter(x => x.tokenConfigured).length, 1);
    const unavailable = choices.find(x => !x.tokenConfigured);
    assert.equal((await callQQ({action: 'connect-local', session: localSession, connection: null, choice: unavailable.id, owner: '81'})).status, 400);
    await click('#choices li:nth-child(2) button');
    await see("q('#local-help').open&&q('#local-help').textContent.includes('保留已在用的旧入口')");
    assert.equal(qqConnections, 0);
    await shot('qq-setup-1220');
    await click('#choices li:first-child button');
    await see("!q('#local-selection').hidden&&q('#manual-token').hidden&&!q('#reply-controls').hidden");
    // Explicitly choose listen-only without retention, independent of setup defaults.
    await read("['reply','keepHistory'].forEach(name=>{const box=q('[name='+name+']');if(box.checked)box.click()}),true");
    await see("q('#reply-setup').hidden&&!q('[name=keepHistory]').checked");
    assert.equal(await read("q('[name=accessToken]').value"), '');
    await click('#connect button.primary');
    await see("!q('#scope-needed').hidden");
    assert.equal(qqConnections, 0);
    await read("q('[name=owner]').value='81',q('[name=listen]').value='111',true");
    await click('#connect button.primary');
    await see("!q('#live').hidden&&q('#state').textContent==='已连接'");
    assert.equal(qqConnections, 1);
    assert.deepEqual(await read("Array.from(d.querySelectorAll('nav button'),x=>x.value)"), ['private:81', 'group:111']);
    const emitSegments = (id, room, message) => peer.send(JSON.stringify({post_type: 'message', self_id: qqAccount, message_id: id, user_id: 81,
      message_type: room ? 'group' : 'private', sub_type: room ? 'normal' : 'friend', sender: {nickname: '合成茶友'},
      ...(room ? {group_id: room} : {}), message}));
    const emitLocal = (id, room, text) => emitSegments(id, room, [{type: 'at', data: {qq: '91'}}, {type: 'text', data: {text}}]);
    const assetUrl = 'http://127.0.0.1:'+model.address().port+'/never-load-attachment';
    const mediaImage = {type: 'image', data: {url: assetUrl, summary: '摸摸尾巴'}};
    const mediaFile = {type: 'file', data: {url: assetUrl, file: '未授权的合成原文件名.xlsx'}};
    emitLocal(411, 222, '未授权合成群'); emitLocal(412, null, '一键只听合成私聊');
    await see("q('#feed').textContent.includes('一键只听合成私聊')");
    emitSegments(409, null, [mediaImage]);
    await see("q('#feed .media-note')?.textContent==='图片 · 未下载，请在 QQ 查看'");
    const {value:{archives:unretained}} = await callQQ({action: 'archives', session: localSession,
      connection: (await callQQ({action: 'locate'})).value.connection});
    assert.deepEqual(unretained, []);
    assert.equal(chatCalls, 0); assert.deepEqual(outgoing, []);
    assert.ok(!(await readFile(join(data, 'qx-qq-receipts.sqlite'))).includes(Buffer.from('一键只听合成私聊')));
    // A real incoming friend message, not just a panel adjustment, moves the displayed level.
    emitLocal(413, null, '摸摸尾巴');
    await see("q('#feed').textContent.includes('摸摸尾巴')");
    await click('#show-settings');
    const tideReady = "q('#tide') && !q('#tide').hidden && !q('#tide').inert && ";
    await see(tideReady+"q('#tide-score').textContent==='20'");
    assert.equal(await read("q('[data-tide=actions]').checked||q('[data-tide=details]').checked"), false);
    assert.ok(await read("q('#tide-line').getTotalLength()>600"));
    await click('[data-tide=details]');
    await see(tideReady+"q('#tide-events li')?.textContent.includes('+8')");
    await shot('qq-tide-1220');
    await click('[data-tide=actions]');
    await see(tideReady+"q('[data-tide=actions]').checked&&q('[data-tide=details]').checked");
    await click('[data-tide=details]');
    await see(tideReady+"q('#tide-events').hidden&&!q('#tide-events').textContent");
    await read("q('#tide-value').value='63',true");
    await click('[data-tide=value]');
    await see(tideReady+"q('#tide-score').textContent==='63'");
    await read("d.defaultView.location.reload(),true");
    await see("q('#state')?.dataset.state==='ready' && !q('#live').hidden");
    await click('#show-settings');
    await see(tideReady+"q('#tide-score').textContent==='63'&&q('[data-tide=actions]').checked&&!q('[data-tide=details]').checked");
    await resize(320);
    await read("q('#tide').scrollIntoView({block:'start'}),true");
    await shot('qq-tide-320');
    await click('[data-tide=reset]');
    await see(tideReady+"q('#tide-score').textContent==='12'");
    await click('[data-tide=viewed]');
    await see(tideReady+"q('#tide-score').textContent==='18'");
    await click('[data-tide=enabled]');
    await see(tideReady+"q('#tide-status').textContent.includes('已暂停')");
    emitLocal(414, null, '抱住你');
    await click('#show-messages');
    await see("q('#feed').textContent.includes('抱住你')");
    await click('#show-settings');
    await see(tideReady+"q('#tide-score').textContent==='18'&&!q('[data-tide=enabled]').checked");
    await click('[data-tide=enabled]');
    await see(tideReady+"q('[data-tide=enabled]').checked");
    await click('[data-tide=actions]');
    await see(tideReady+"!q('[data-tide=actions]').checked");
    await resize(1220);
    await click('#show-messages');
    assert.equal(chatCalls, 0); assert.deepEqual(outgoing, []);
    await writeSnowToken('');
    peer.terminate();
    await see("q('#state').dataset.state==='local-config-changed'");
    assert.equal(qqConnections, 1);
    await writeSnowToken(qqToken);
    await click('#show-settings');
    await click('#manual-mode');
    await see("!q('#manual-token').hidden&&q('[name=accessToken]').required");
    const values = {url: 'ws://127.0.0.1:'+qq.address().port, accessToken: qqToken, account: '91', owner: '81', listen: '111 222', mention: ''};
    await read("Object.entries("+JSON.stringify(values)+").forEach(([key,value])=>q('#connect').elements[key].value=value),true");
    await read("q('[name=reply]').click(),q('[name=model]').selectedIndex=1,q('#connect').requestSubmit(),true");
    await see("!q('#reply-setup').hidden&&q('[name=transfer]').value===''&&q('#state').dataset.state==='local-config-changed'");
    assert.deepEqual(await read("Array.from(q('[name=transfer]').options,x=>x.value)"), ['', 'model', 'conversation']);
    assert.match(await read("q('[name=transfer]').parentElement.textContent"), /不带入仅同模型的记录/u);
    assert.equal(qqConnections, 1);
    assert.equal(await read("q('[name=keepHistory]').checked"), false);
    await read("q('[name=reply]').click(),q('[name=keepHistory]').click(),q('#connect').requestSubmit(),true");
    await see("!q('#live').hidden && q('#state').textContent==='已连接'");
    const event = (id, room, text, replyTo) => peer.send(JSON.stringify({post_type: 'message', self_id: 91, message_id: id, user_id: 81,
      message_type: room ? 'group' : 'private', sub_type: room ? 'normal' : 'friend', ...(room ? {group_id: room} : {}),
      message: [...(replyTo ? [{type: 'reply', data: {id: replyTo, text: '不要显示协议附带的正文'}}] : []), {type: 'text', data: {text}}]}));
    event(970, null, '这是合成私聊，只在本窗口查看。');
    event(971, 111, '合成茶会：今天的茶是桂花乌龙。');
    event(972, 222, '合成图书室：只在这里讨论书单。');
    event(973, null, '不应出现在群聊的同号私聊原文');
    event(973, 111, '群内的独立引用原文');
    event(974, 111, '说的是这一条', 973);
    event(975, 111, '这个源只在别的群里', 972);
    const open = id => click("nav button[value='"+id+"']");
    const picture = "q('#room-avatar img')?.getAttribute('src')";
    const readyPicture = "q('#room-avatar img')?.complete&&q('#room-avatar img')?.naturalWidth===96";
    const fixturePicture = async(name, color, body) => {
      const source = await evaluate("(()=>{const c=document.createElement('canvas');c.width=128;c.height=112;const x=c.getContext('2d');"
        +"x.fillStyle="+JSON.stringify(color)+";x.fillRect(0,0,128,112);x.fillStyle='#413463';"+body
        +"return c.toDataURL('image/png').slice(22);})()");
      const file = join(stage, name+'.png');
      await writeFile(file, Buffer.from(source, 'base64')); return file;
    };
    const chooseAvatar = async file => {
      await click('#avatar-settings'); await see("q('#edit-picture').open");
      const {result:{objectId}} = await cdp('Runtime.evaluate', {expression: inner("q('#picture-file')")});
      assert.ok(objectId);
      try {await cdp('DOM.setFileInputFiles', {objectId, files: [file]});}
      finally {await cdp('Runtime.releaseObject', {objectId});}
      await see("!q('#apply-picture').disabled"); await click('#apply-picture');
      await see("!q('#edit-picture').open&&"+readyPicture); return read(picture);
    };
    await open('private:81'); await see("q('#feed').textContent.includes('合成私聊')");
    const privateImage = await chooseAvatar(await fixturePicture('fixture-private-avatar', '#f0d8d1',
      'x.beginPath();x.arc(64,56,30,0,Math.PI*2);x.fill();'));
    await open('group:111'); await see("q('#feed').textContent.includes('桂花乌龙')&&!q('#feed').textContent.includes('合成图书室')");
    const quote = '#feed button.quote';
    await see("q('#feed button.quote')?.textContent==='引用：群内的独立引用原文'");
    assert.doesNotMatch(await read("q('#feed').textContent"), /同号私聊|讨论书单|协议附带/u);
    await see("q('#feed span.quote')?.textContent.includes('不在本会话记录中')");
    await click(quote);
    await see("d.activeElement?.textContent==='群内的独立引用原文'");
    await shot('qq-room-quote-1220');
    assert.ok(await read("!!q('#room-avatar svg')"));
    const groupImage = await chooseAvatar(await fixturePicture('fixture-group-avatar', '#d6e9f9',
      'x.beginPath();x.moveTo(64,17);x.lineTo(108,87);x.lineTo(20,87);x.closePath();x.fill();'));
    assert.notEqual(groupImage, privateImage);
    assert.equal(await read("d.querySelectorAll('nav button .avatar img').length"), 2);
    assert.equal(chatCalls, 0); assert.deepEqual(outgoing, []);
    await shot('qq-rooms-1220');
    // Both views use one persisted image for this exact binding, even when edited from the retained view.
    await click('#source-saved'); await see("d.querySelectorAll('nav button').length===3");
    await click('nav button[value$=":group:111"]'); await see(readyPicture);
    await see("q('#feed button.quote')?.textContent==='引用：群内的独立引用原文'");
    await click(quote);
    await see("d.activeElement?.textContent==='群内的独立引用原文'");
    assert.equal(await read(picture), groupImage);
    await click('#avatar-settings'); await click('#remove-picture');
    await see("!q('#edit-picture').open&&!!q('#room-avatar svg')");
    await click('#source-live'); await open('group:111');
    assert.ok(await read("!!q('#room-avatar svg')&&!q('#room-avatar img')"));
    await click('#source-saved'); await see("d.querySelectorAll('nav button').length===3");
    await click('nav button[value$=":group:111"]');
    const samePicture = await chooseAvatar(await fixturePicture('fixture-group-again', '#d6e9f9',
      'x.beginPath();x.moveTo(64,17);x.lineTo(108,87);x.lineTo(20,87);x.closePath();x.fill();'));
    assert.equal(samePicture, groupImage);
    await click('#source-live'); await open('group:111'); await see(readyPicture);
    peer.send(JSON.stringify({post_type: 'notice', notice_type: 'group_recall', self_id: 91, group_id: 111, user_id: 81, message_id: 973}));
    await see("q('#feed span.quote')?.textContent==='引用的消息已撤回' && !q('#feed button.quote')");
    assert.doesNotMatch(await read("q('#feed').textContent"), /群内的独立引用原文|同号私聊/u);
    assert.equal(await read(picture), groupImage);
    emitSegments(976, 111, [mediaImage]);
    emitSegments(977, 111, [{type: 'reply', data: {id: 976}}, mediaFile, {type: 'text', data: {text: '图里就是这份样例。'}}]);
    await see("d.querySelectorAll('#feed .media-note').length===2 && q('#feed button.quote')?.textContent.startsWith('引用：图片')");
    await click(quote);
    await see("d.activeElement?.textContent==='图片 · 未下载，请在 QQ 查看'");
    assert.doesNotMatch(await read("q('#feed').textContent"), /未授权的合成原文件名|never-load-attachment/u);
    await shot('qq-media-1220');
    peer.send(JSON.stringify({post_type: 'notice', notice_type: 'group_recall', self_id: 91, group_id: 111, user_id: 81, message_id: 976}));
    await see("d.querySelectorAll('#feed .media-note').length===1 && !q('#feed button.quote')");
    await resize(640);
    await click('#back');
    await see("getComputedStyle(q('.inbox')).display!=='none' && getComputedStyle(q('.chat')).display==='none'");
    await shot('qq-inbox-640');
    await open('group:222');
    await see("q('#feed').textContent.includes('讨论书单')&&!q('#feed').textContent.includes('桂花乌龙')");
    assert.ok(await read("!!q('#room-avatar svg')&&!q('#room-avatar img')"));
    await resize(320);
    await see("d.activeElement===q('#room') && getComputedStyle(q('.inbox')).display==='none'");
    await shot('qq-thread-320');
    await click('#popup');
    await see("q('#windows iframe')?.contentDocument?.querySelector('#feed')?.textContent.includes('讨论书单')");
    await click('#windows article > button');
    assert.equal(await read("q('#windows').children.length"), 0);
    await click('#popup');

    // Delay polling so a real stale stop hits the host before the prior page learns of the new session.
    await read("(()=>{const w=d.defaultView,fetcher=w.fetch.bind(w),p={rows:[],release:[]};w.qxQQProbe=p;"
      +"p.restore=()=>{w.fetch=fetcher;for(const fn of p.release)fn();};"
      +"w.fetch=async (...args)=>{const action=args[0]==='qq'?JSON.parse(args[1].body).action:null;"
      +"if(action==='read')await new Promise(resolve=>p.release.push(resolve));"
      +"const response=await fetcher(...args);if(action)p.rows.push([action,response.status]);return response;};return true;})()");
    await click('#show-settings');
    const {targetId} = await cdp('Target.createTarget', {url: url+'/#chat', newWindow: true});
    const {sessionId} = await cdp('Target.attachToTarget', {targetId, flatten: true});
    const other = async expression => {
      const response = await cdp('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}, sessionId);
      assert.equal(response.exceptionDetails, undefined); return response.result?.value;
    };
    const select = async input => other("fetch('/api/session/current',{method:'POST',headers:{'Content-Type':'application/json'},body:"
      +JSON.stringify(JSON.stringify(input))+"}).then(async r=>{if(!r.ok)throw Error('fixture session switch failed');return (await r.json()).id;})");
    let original;
    try {
      for (let i = 0; i<100 && !await other('location.origin==='+JSON.stringify(url)); i++)await delay(65);
      original = await select({});
      assert.notEqual(await select({create: true}), original);
      await cdp('Page.bringToFront');
      await click('#stop');
      await see("!q('#notice').hidden&&q('#retry').textContent==='更新会话'");
      assert.deepEqual(await read("d.defaultView.qxQQProbe.rows"), [['stop', 409]]);
      await click('#retry');
      await see("q('#notice').hidden&&q('#state').textContent==='已连接'&&!q('#windows').children.length");
      assert.deepEqual(await read("d.defaultView.qxQQProbe.rows"), [['stop', 409], ['locate', 200]]);
      await click('#clear'); await see("q('#confirm-clear').open"); await click('#cancel-clear');
      assert.equal(await read("q('#state').textContent"), '已连接');
      await click('#stop');
      await see("!q('#connect').hidden&&q('#state').textContent==='未连接'&&q('#connect').elements.accessToken.value===''");
      assert.deepEqual(await read("d.defaultView.qxQQProbe.rows"), [['stop', 409], ['locate', 200], ['stop', 200]]);
    } finally {
      if (original)await select({id: original});
      await read("d.defaultView.qxQQProbe.restore(),true");
      await cdp('Target.closeTarget', {targetId});
    }
    // Restore the iframe's owner binding by reopening it after the original session is selected.
    await nav('千星生活'); await see("q('#go-runner')"); await nav('千星·QQ');
    await see("q('#state')?.textContent==='未连接'");
    await click('#source-saved');
    await see("d.querySelectorAll('nav button').length===3");
    await click('nav button[value$=":group:111"]');
    await see("q('#feed').textContent.includes('桂花乌龙')&&"+readyPicture);
    assert.equal(await read("q('#feed .media-note').textContent.trim()"), '文件 · 未下载，请在 QQ 查看');
    assert.equal(await read(picture), groupImage);
    await click('#avatar-settings'); await click('#remove-picture');
    await see("!q('#edit-picture').open&&!!q('#room-avatar svg')");
    await click('nav button[value$=":private:81"]');
    await see(readyPicture);
    assert.equal(await read(picture), privateImage);
    assert.deepEqual(outgoing, []); assert.equal(chatCalls, 0);

    await resize(1220);
    await nav('千星生活');
    await see("q('#go-runner')");
    await click('[data-view=thoughts]');
    await see("!q('#thought-content').inert && q('#thought-empty') && !q('#thought-empty').hidden");
    for (const text of ['等窗台的番茄开花，想一起看看。', '把昨天看到的云，留到下回聊吧。']) {
      await read("q('#thought-line').value="+JSON.stringify(text)+",true");
      await click('#thought-compose button');
      await see("!q('#thought-content').inert && q('#thought-list').textContent.includes("+JSON.stringify(text)+")");
    }
    await click('.thought-choices button');
    await see("!q('#thought-content').inert && q('#thought-list').textContent.includes('后再想')");
    await shot('thoughts-1220');
    await click('#thought-preferences');
    await see("!q('#thought-config').hidden && !q('#thought-config input[name=enabled]').checked");
    await click('#thought-config input[name=enabled]');
    await read("q('#thought-config input[name=dailyCap]').value='0',true");
    await click('#thought-config button');
    await see("!q('#thought-content').inert && !q('#thought-pause').hidden");
    await click('#thought-pause');
    await see("!q('#thought-content').inert && q('#thought-why').textContent.includes('暂停')");
    await shot('contact-1220');
    await resize(320); await shot('contact-320');
    await click('#thought-inbox');
    await see("d.documentElement.scrollWidth<=d.documentElement.clientWidth && q('#thought-list').children.length===2");
    await shot('thoughts-320');
    await click('.thought-choices button:nth-child(2)');
    await see("!q('#thought-content').inert && q('#thought-list .thought-meta:last-of-type')");
    await click('#thought-reload');
    await see("!q('#thought-content').inert && Array.from(d.querySelectorAll('.thought-meta')).some(x=>x.textContent.includes('已聊'))");
    await resize(1220);
    await click('[data-view=today]');
    // Hold two real responses across two visits. The earlier one must not unlock the later visit.
    await read("(()=>{const w=d.defaultView,fetcher=w.fetch.bind(w),release=[];w.qxSettingsFixture={release,restore:()=>{w.fetch=fetcher;}};"
      +"w.fetch=async (...args)=>{const response=await fetcher(...args);if(args[0]==='./connections'&&JSON.parse(args[1].body).action==='dispatchView')"
      +"await new Promise(resolve=>release.push(resolve));return response;};return true;})()");
    await click('#go-runner');
    await see("d.defaultView.qxSettingsFixture.release.length===1 && q('#runner-detail').inert");
    await click('[data-view=today]');
    await click('#go-runner');
    await see("d.defaultView.qxSettingsFixture.release.length===2 && q('#runner-detail').inert");
    await read("d.defaultView.qxSettingsFixture.release[0](),true");
    await cdp('Runtime.evaluate', {expression: 'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))', awaitPromise: true});
    assert.equal(await read("q('#runner-detail').inert"), true);
    await read("d.defaultView.qxSettingsFixture.release[1](),d.defaultView.qxSettingsFixture.restore(),true");
    await see("!q('#runner-detail').inert && !q('#preferences-runner').hidden && q('#runner-state').textContent==='未开启' && q('#runner-dispatch').disabled");
    assert.equal(await read("q('#runner-task').getClientRects().length>0 && !q('#runner-confirm-control').checked"), true);
    await see("!q('#preferences-runner').hidden && q('#runner-detail').getBoundingClientRect().top<d.defaultView.innerHeight*.62");
    await shot('dsh-first-1220');
    await click('#runner-start');
    await see("q('#runner-state').textContent.includes('等候接入') && !q('#runner-credentials').hidden");
    assert.equal(await read("q('#runner-credentials').open"), false);
    const secret = await read("q('#runner-key').textContent");
    const endpoint = secret.match(/^QX_DSH_HANDOFF_URL=(http:\/\/127\.0\.0\.1:\d+)$/m)?.[1];
    const token = secret.match(/^QX_DSH_HANDOFF_TOKEN=([a-zA-Z0-9_-]{32,128})$/m)?.[1];
    assert.ok(endpoint && token, 'the test runner issued temporary loopback credentials');
    await cdp('Page.navigate', {url: url+'/#chat'});
    await expect("document.querySelector('#chat-form') && document.querySelector('#chat-input')");
    await evaluate("(()=>{const input=document.querySelector('#chat-input');input.value='合成验收：请拟一项 DSH 委托';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#chat-form').requestSubmit();return true;})()");
    for (let i = 0; i<120 && chatCalls<2; i++)await delay(100);
    assert.equal(chatCalls, 2, 'the synthetic native desktop draft must use the original tool round-trip');
    const headers = {'Content-Type': 'application/json', Authorization: 'Bearer '+token};
    const worker = 'ui-fixture-worker', claimId = 'ui-fixture-claim';
    const fetchRunner = (action, body) => fetch(endpoint+'/qx/v1/'+action, {method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30000)}).then(r => r.json());
    const received = fetchRunner('receive', {worker, claimId, directory: (process.platform === 'win32' ? 'D:/合成验收/样例工程' : '/synthetic/样例工程'), preset: 'docs-demo', sandbox: 'read-only', approval: 'ask'});
    void received.catch(() => {});
    await nav('千星生活');
    await see("q('#go-runner')");
    await click('#go-runner');
    await see("q('#runner-state').textContent==='接收方已就绪' && !q('#runner-dispatch').disabled");
    assert.match(await read("q('#runner-target').textContent"), /样例工程[\s\S]*docs-demo[\s\S]*只读/u);
    assert.match(await read("q('#runner-proposal').textContent"), /核对样例构建清单/u);
    assert.equal(await read("q('#runner-credentials').open"), false);
    await see("!q('#preferences-runner').hidden && q('#runner-detail').getBoundingClientRect().top<d.defaultView.innerHeight*.62");
    await shot('dsh-review-1220');
    await resize(320);
    await read("q('#runner-detail').scrollIntoView({block:'start'}),true");
    await shot('dsh-review-320');
    // If a follow-up read is attempted after a confirmed dispatch, simulate a lost read response.
    await read("(()=>{const w=d.defaultView,fetcher=w.fetch.bind(w),probe={confirmed:false,additionalReads:0,restore:()=>{w.fetch=fetcher;}};"
      +"w.qxDispatchFixture=probe;w.fetch=async (...args)=>{const action=args[0]==='./connections'?JSON.parse(args[1].body).action:null;"
      +"if(action==='dispatchView'&&probe.confirmed){probe.additionalReads++;throw new TypeError('synthetic read failure');}"
      +"const response=await fetcher(...args);if(action==='dispatch'&&response.ok)probe.confirmed=true;return response;};return true;})()");
    await click('#runner-dispatch');
    const assignment = (await received).value;
    assert.equal(assignment.task.title, '核对样例构建清单');
    await see("!q('#runner-detail').inert && q('#runner-status').textContent.includes('已领取')");
    assert.equal(await read("d.defaultView.qxDispatchFixture.additionalReads"), 0);
    await read("d.defaultView.qxDispatchFixture.restore(),true");
    const receipt = await fetchRunner('complete', {id: assignment.task.id, worker, claimId, status: 'succeeded', summary: '合成处理完成；没有启动 DSH。'});
    assert.equal(receipt.value.status, 'succeeded');
    await see("q('#runner-check').getClientRects().length>0");
    await read("q('#runner-check').requestSubmit(),true");
    await see("q('#runner-status').textContent.includes('合成处理完成')");
    await shot('dsh-receipt-320');
    await click('#runner-stop');
    await see("q('#runner-state').textContent==='未开启' && q('#runner-credentials').hidden && !q('#runner-key').textContent");

    // The real host, transport and confirmed receipts are used; both models and QQ are loopback fixtures.
    qqModelCheck = true;
    await resize(1220);
    await nav('千星·QQ');
    await see("q('#state')?.textContent==='未连接'");
    async function connectReply(model, {owner = '81', keepHistory = true, approve = true, transfer = true} = {}) {
      const {value:{session, connection, models}} = await callQQ({action: 'locate'});
      const selected = models.find(row => row.id === model);
      assert.ok(selected);
      const response = await callQQ({action: 'connect', session, connection, model, modelVersion: approve ? selected.version : '0'.repeat(64),
        url: values.url, accessToken: qqToken, account: String(qqAccount), owner, groups: [{id: '111', mode: 'listen'}, {id: '112', mode: 'mention'}],
        mode: 'reply', fixed: true, transfer, keepHistory, calls: 6});
      assert.equal(response.status, approve ? 200 : 400);
      if (!approve)return;
      const scope = {session, connection: response.value.connection};
      for (let i = 0; i<150; i++) {
        const {value} = await callQQ({action: 'read', ...scope});
        if (value.state === 'ready')return scope;
        await delay(80);
      }
      assert.fail('authorized synthetic QQ connection did not become ready');
    }
    const stopReply = async scope => assert.equal((await callQQ({action: 'stop', ...scope})).status, 200);
    async function desktopTurn(scope) {
      const ws = new WebSocket(url.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
      try {
        await once(ws, 'open');
        const finished = new Promise((ok, bad) => {
          ws.on('message', raw => {
            const data = JSON.parse(String(raw));
            if (data.type === 'done')ok();
            else if (data.type === 'error')bad(Error('desktop model query failed'));
          });
          ws.once('close', () => bad(Error('early desktop close')));
        });
        ws.send(JSON.stringify({session: scope.session, expectedSession: scope.session, persona: 'qx',
          text: '换模验收：桌面现在用的哪个模型？', clientMessageId: 'web_'+crypto.randomUUID().replaceAll('-', '')}));
        await Promise.race([finished, delay(10000, null, {ref: false}).then(() => assert.fail('desktop timeout'))]);
      } finally {ws.terminate();}
    }
    async function sendTurn(scope, id, text, {owner = 81, group} = {}) {
      peer.send(JSON.stringify({post_type: 'message', message_type: group ? 'group' : 'private', sub_type: group ? 'normal' : 'friend',
        self_id: qqAccount, user_id: owner, message_id: id, ...(group ? {group_id: group} : {}),
        message: [...(group === 112 ? [{type: 'at', data: {qq: String(qqAccount)}}] : []), {type: 'text', data: {text}}]}));
      const room = group ? 'group:'+group : 'private:'+owner;
      for (let i = 0; i<150; i++) {
        const {value} = await callQQ({action: 'read', ...scope, room});
        const row = value.room?.rows?.find(entry => entry.id === String(id));
        if (row?.status === (group === 112 ? 'draft' : group ? 'observed' : 'sent'))return row;
        assert.ok(!row || row.status !== 'generation_failed', 'synthetic QQ reply generation failed');
        await delay(80);
      }
      assert.fail('synthetic QQ turn did not reach its confirmed state');
    }
    const legacy = '换模验收：旧同模型留存口令', retained = '换模验收：明确允许换模的留存口令';
    const remembers = text => qqWire.at(-1).messages.some(row => row.role === 'user' && row.content === text);
    const full = {transfer: 'conversation'};
    let binding = await connectReply('synthetic');
    for (const [room, group, segments, media] of [
      ['private:81', null, [mediaFile], 'file'], ['group:112', 112, [{type: 'at', data: {qq: '91'}}, mediaImage], 'image'],
    ]) {
      emitSegments(992, group, segments);
      let result;
      for (let i = 0; i<70; i++) {
        const {value} = await callQQ({action: 'read', ...binding, room});
        result = value.room?.rows?.find(row => row.id === '992' && row.status === 'observed');
        if (result)break;
        await delay(30);
      }
      assert.equal(result?.media, media);
      assert.equal(result.text, '');
    }
    assert.equal(qqWire.length, 0, 'media-only friend or addressed group events never use the model');
    assert.equal((await callQQ({action: 'read', ...binding})).value.remaining, 6);
    const catalog = (await callQQ({action: 'locate'})).value.models;
    const switchTo = id => callQQ({action: 'switch-model', ...binding, model: id, modelVersion: catalog.find(m => m.id === id).version});
    assert.equal((await switchTo('synthetic-b')).status, 400, 'no implicit upgrade of a legacy grant');
    await sendTurn(binding, 980, legacy);
    assert.equal(qqWire.at(-1).model, 'synthetic');
    await stopReply(binding);

    await connectReply('synthetic-b', {approve: false});
    assert.equal(qqWire.length, 1, 'changing the model requires new transfer authorization');
    binding = await connectReply('synthetic-b');
    await sendTurn(binding, 981, '换模验收：旧布尔许可接入另一个模型');
    assert.ok(!remembers(legacy), 'old transfer:true must not silently grant cross-model history');
    await stopReply(binding);

    binding = await connectReply('synthetic-b', full);
    await sendTurn(binding, 982, '换模验收：仅接收模型授权');
    assert.ok(!remembers(legacy), 'receiver opt-in does not enlarge the old source authorization');
    await stopReply(binding);

    binding = await connectReply('synthetic');
    await sendTurn(binding, 988, '换模验收：旧模型仍能续接自己的历史');
    assert.ok(remembers(legacy), 'legacy approved history still works in same-only mode');
    await stopReply(binding);

    binding = await connectReply('synthetic', full);
    await sendTurn(binding, 983, retained);
    assert.ok(!JSON.stringify(qqWire.at(-1)).includes('旧同模型留存口令'),
      'a cross-mode turn cannot echo same-model-only material into later shared replies');
    await stopReply(binding);
    binding = await connectReply('synthetic-b');
    await sendTurn(binding, 984, '换模验收：仅源模型授权');
    assert.ok(!remembers(retained), 'source opt-in does not enlarge the new receiver scope');
    await stopReply(binding);

    binding = await connectReply('synthetic-b', full);
    await Promise.all([sendTurn(binding, 985, '换模验收：同一私聊现在记得什么？'), desktopTurn(binding)]);
    assert.equal(runtime(qqWire.at(-1)).latest.reported, 'dm-synthetic');
    assert.equal(runtime(qqWire.at(-1)).current.requested, 'synthetic-b');
    assert.equal(runtime(desktopWire.at(-1)).current.requested, 'synthetic');
    assert.doesNotMatch(JSON.stringify(desktopWire), /dm-synthetic|留存口令/);
    assert.equal(qqWire.at(-1).model, 'synthetic-b');
    assert.ok(remembers(retained), 'confirmed history follows an explicitly opted-in switch in the same binding');
    assert.ok(!JSON.stringify(qqWire.at(-1)).includes('旧同模型留存口令'), 'old exact text and any synthetic echo remain model-specific');
    await sendTurn(binding, 985, '换模验收：同号普通群消息', {group: 111});
    assert.equal(qqWire.length, 7, 'ordinary group messages must not call either model');
    assert.equal((await switchTo('elsewhere')).status, 400, 'a different receiver requires reselection');
    const connectionCount = qqConnections;
    await read("d.defaultView.location.reload(),true");
    await see("q('#state')?.textContent==='已连接'");
    await click('#show-settings');
    await see("q('#private-model-select')?.value==='synthetic-b' && q('#private-model-latest').textContent.includes('dm-synthetic-b')");
    await read("q('#private-model-select').value='synthetic',q('#private-model-select').dispatchEvent(new d.defaultView.Event('change')),true");
    await see("!q('#private-model-apply').disabled");
    await click('#private-model-apply');
    await see("q('#private-model-badge')?.textContent==='待成功回复'");
    const [continued] = await Promise.all([sendTurn(binding, 987, '换模验收：再说说那幅画。'), desktopTurn(binding)]);
    assert.equal(continued.answer, '收到的请求标识：synthetic');
    assert.equal(qqWire.at(-1).model, 'synthetic');
    assert.ok(remembers(retained));
    assert.equal(runtime(qqWire.at(-1)).latest.reported, 'dm-synthetic-b');
    assert.equal(runtime(desktopWire.at(-1)).latest.reported, 'desktop-synthetic');
    await see("q('#private-model-badge')?.textContent==='已用于回复' && q('#private-model-latest').textContent.includes('此前 dm-synthetic-b')");
    assert.equal(qqConnections, connectionCount, 'a permitted switch must not reconnect QQ');
    await shot('qq-model-1220'); await resize(320); await shot('qq-model-320'); await resize(1220);
    await sendTurn(binding, 989, '换模验收：群拟稿知道什么模型？', {group: 112});
    assert.equal(qqWire.at(-1).model, 'synthetic-b', 'owner switch did not change the public draft route');
    assert.equal(runtime(qqWire.at(-1)), null);
    assert.doesNotMatch(JSON.stringify(qqWire.at(-1)), /dm-synthetic|desktop-synthetic|留存口令/);
    assert.equal((await callQQ({action: 'read', ...binding, room: 'group:112'})).value.dialogue, undefined);
    await sendTurn(binding, 990, '换模验收：接着说。');
    assert.equal(runtime(qqWire.at(-1)), null);
    await sendTurn(binding, 991, '换模验收：现在与之前的模型呢？');
    assert.equal(runtime(qqWire.at(-1)).previous.reported, 'dm-synthetic-b');
    assert.ok(!JSON.stringify(qqWire).includes('desktop-synthetic'));
    await stopReply(binding);

    binding = await connectReply('synthetic-b', {...full, keepHistory: false});
    await sendTurn(binding, 986, '换模验收：不启用留存的私聊是什么模型？');
    assert.equal(runtime(qqWire.at(-1)).latest, null);
    assert.ok(!remembers(retained), 'disabling retention does not restore old private history');
    await stopReply(binding);

    binding = await connectReply('synthetic-b', {...full, owner: '82'});
    await sendTurn(binding, 980, '换模验收：另一个关联对端', {owner: 82});
    assert.ok(!remembers(retained), 'same message ID on a different peer cannot inherit the old room');
    await stopReply(binding);
    qqAccount = 92;
    binding = await connectReply('synthetic-b', full);
    const finalReply = await sendTurn(binding, 980, '换模验收：另一个登录账号');
    assert.ok(!remembers(retained), 'same endpoint and peer on a new login cannot inherit history');
    assert.equal(finalReply.answer, longReply);
    const ids = finalReply.answerId.split(',');
    assert.equal(ids.length, 3);
    emitSegments(993, null, [{type: 'reply', data: {id: ids[1]}}, mediaImage]);
    await nav('千星生活'); await see("q('#go-runner')");
    await nav('千星·QQ'); await see("q('#state')?.textContent==='已连接'");
    await open('private:81');
    const wireBubbles = sentTexts.slice(-ids.length);
    assert.deepEqual(await read("Array.from(q('#feed').querySelectorAll('.answer'),node=>node.textContent)"), wireBubbles);
    const quotedText = JSON.stringify(wireBubbles[1]);
    await see("q('#feed button.quote')?.textContent==='引用：'+"+quotedText);
    await click(quote);
    await see("d.activeElement?.textContent==="+quotedText);
    await click('#feed .receipt summary');
    await see("q('#feed .steps').textContent.includes('3 条')&&q('#feed .steps').textContent.includes('提交给 QQ 桥')");
    await click('#room-details'); await see("q('#room-info').open&&q('#info-fields').textContent.includes('私聊 81')");
    await click('#info-settings'); await see("!q('#settings').hidden");
    await click('#show-messages'); await open('private:81');
    for (const [width, height] of [[1440, 900], [1280, 720], [960, 720], [640, 720], [320, 720]]) {
      await resize(width, height);
      await see("q('#room').textContent.includes('合成茶友')&&getComputedStyle(q('.chat')).display!=='none'");
      await click('#room-details'); await see("q('#room-info').open"); await click('#info-close');
      await shot('qq-bubbles-'+width);
    }
    peer.send(JSON.stringify({post_type: 'notice', notice_type: 'friend_recall', self_id: 92, user_id: 81, message_id: ids[1]}));
    await see("q('#feed span.quote')?.textContent==='引用的消息已撤回' && !q('#feed .answer')");
    await stopReply(binding);
    assert.deepEqual(outgoing, Array(15).fill('send_private_msg'), 'only explicitly authorized loopback private deliveries');
    assert.equal(assetRequests, 0, 'neither the host nor the browser tries to load QQ attachment URLs');
  });
  if (receiptsOnly) console.log(JSON.stringify({ok: true, platform: process.platform, host: 'native', realQQ: false,
    realModel: false, loopbackModelPosts: qqWire.length, loopbackSendActions: sentTexts.length,
    widths: [1440, 1280, 960, 640, 320], uncaughtBrowserExceptions: 0}));
  else process.stdout.write(JSON.stringify({ok: true, platform: process.platform, synthetic: true, realQQ: false, realDSH: false,
    thoughtsDesktop: output ? join(output, 'thoughts-1220.png') : null, thoughtsMobile: output ? join(output, 'thoughts-320.png') : null,
    contactDesktop: output ? join(output, 'contact-1220.png') : null, actualVendorCalls: 0, qqOutbound: 0, qqSyntheticDeliveries: outgoing.length, qqLoopbackModelCalls: qqWire.length, desktopMockModelCalls: chatCalls+desktopWire.length,
    ownerLiveSwitch: true, modelGroupIsolation: true, desktopAndOwnerConcurrent: true, changedReceiverDenied: true,
    qqMedia: {typedReceipts: true, sameRoomQuote: true, retentionAndRecall: true, extraModelCalls: 0, assetRequests},
    checked: ['QQ reply must be authorized before connecting', 'QQ connection through native UI', 'Tide: simulated friend event through the native host, 72 h chart, four display combinations, manual setting, reset, pause, iframe reload, 1220/320', 'one-click from chosen local credentials with a fixed listen scope; changed auth stops reconnect', 'two isolated group feeds', 'compact back and popup', 'native local-file avatars for separate rooms and archives', 'stale stop does not replay after QQ re-locate', 'retention confirmation cancel', 'QQ explicit source-and-receiver cross-model continuity; legacy consent, echo, new scope and disabled-retention isolation', 'DSH shortcut, consent and actual local receipt', 'late read cannot lock reopened settings or erase receipt', '320/640 without overflow']})+'\n');
} finally {
  try {await closeHost();} catch {process.exitCode = 1;}
  for (const socket of qq.clients)socket.terminate();
  qq.close(); model.closeAllConnections(); model.close();
  const proven = await realpath(stage);
  assert.equal(dirname(proven), temp);
  assert.ok(basename(proven).startsWith('qx-channel-ui-'));
  await rm(proven, {recursive: true, force: true, maxRetries: 3, retryDelay: 150});
}
