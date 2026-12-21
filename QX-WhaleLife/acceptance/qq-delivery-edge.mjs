// Uses the native channel UI fixture, loopback bridge and actual browser pointer input.
import assert from 'node:assert/strict';

export async function verifyQQDeliveryPanel({ read, see, evaluate, cdp, click, resize, shot,
  sentTexts, qqWire, token, bridge, emit, release }) {
  async function press(selector) {
    const literal = JSON.stringify(selector);
    await see('Boolean(q(' + literal + '))');
    const point = await evaluate(`(()=>{const frame=document.querySelector('iframe.extension-frame');
      const el=frame.contentDocument.querySelector(${literal});el.scrollIntoView({block:'center'});
      const outer=frame.getBoundingClientRect(),inner=el.getBoundingClientRect();
      return {x:outer.x+frame.clientLeft+inner.x+inner.width/2,
        y:outer.y+frame.clientTop+inner.y+inner.height/2}})()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
  }
  const form = { url: bridge, account: '91', accessToken: token, owner: '81', listen: '111' };
  await read("Object.entries(" + JSON.stringify(form) + ").forEach(([k,v])=>q('#connect').elements[k].value=v),true");
  await press('[name=reply]');
  await read("q('[name=model]').selectedIndex=1,q('[name=transfer]').value='conversation',true");
  await press('[name=fixed]');
  await press('#connect button.primary');
  await see("!q('#live').hidden&&q('#state').dataset.state==='ready'");
  const privateRoom = 'nav button[value="private:81"]';
  await press(privateRoom);
  function event(id, segments, group = false) {
    emit({ post_type: 'message', self_id: 91, user_id: 81, message_id: id,
      sender: { nickname: '合成茶友' }, message_type: group ? 'group' : 'private',
      sub_type: group ? 'normal' : 'friend', ...(group ? { group_id: 111 } : {}), message: segments });
  }
  const send = (id, value) => event(id, [{ type: 'text', data: { text: '换模验收：' + value } }]);
  send(201, '一段较长的来信。'.repeat(42));
  await see("q('#feed .receipt[data-status=sent]')&&q('#feed .long-bubble')");
  assert.equal(sentTexts.length, 3);
  assert.deepEqual(await read("Array.from(d.querySelectorAll('#feed .answer'),el=>el.textContent)"), sentTexts);
  await press('#feed .long-bubble summary'); await see("q('#feed .long-bubble').open");
  await press('#feed .long-bubble summary'); await see("!q('#feed .long-bubble').open");
  await press('#feed .receipt summary'); await see("q('#feed .receipt').open&&q('.steps').textContent.includes('3 条')");
  assert.ok(await read("q('.steps').textContent.includes('提交给 QQ 桥')"));
  // Synthetic server numbers each send starting at 1801. Quotes must resolve the exact confirmed bubble.
  event(202, [{ type: 'reply', data: { id: 1802 } }, { type: 'image' }]);
  await see("q('#feed button.quote')&&q('.media-note').textContent.includes('图片')");
  await press('#feed button.quote');
  assert.equal(await read("d.activeElement.textContent"), sentTexts[1]);
  send(203, '拒发样本');
  await see("q('#feed .receipt[data-status=send_rejected]')");
  const rejected = '#feed .receipt[data-status=send_rejected]';
  await press(rejected + ' summary');
  await see("q('" + rejected + "').open && q('" + rejected + " .steps').textContent.includes('1200')");
  assert.equal(await read("q('#state').dataset.state"), 'ready');
  assert.doesNotMatch(await read("q('#feed').textContent"), /PRIVATE_QQ_DIAGNOSTIC/);
  send(204, '空正文');
  await see("q('#feed .receipt[data-status=no_visible_reply]')");
  await press('#feed .receipt[data-status=no_visible_reply] summary');
  await see("q('.receipt[data-status=no_visible_reply] .steps').textContent.includes('最后一次模型返回没有可见正文')");
  send(205,'只有标记');
  await see("[...d.querySelectorAll('.receipt[data-status=no_visible_reply] .steps')].some(el=>el.textContent.includes('只有协议标记'))");
  send(206,'慢回合');
  await see("q('.receipt[data-status=generating]')");
  await press('#show-settings'); await press('#pause'); await see("q('#pause').textContent==='继续回复'");
  release();
  await press('#show-messages');
  await see("q('.receipt[data-status=observed] summary')?.textContent==='已主动取消'");
  await press('#show-settings'); await press('#pause'); await see("q('#pause').textContent==='暂停回复'");
  await press('#show-messages');
  assert.equal(sentTexts.length, 4, 'only the three confirmed bubbles and the explicitly rejected request reached the bridge');
  assert.ok(!JSON.stringify(qqWire).includes('合成茶友'), 'presentation metadata must not enter model history');
  assert.equal(await read("q('#state').dataset.state"), 'ready');
  for (const [width,height] of [[1440,900],[1280,720],[960,720],[640,720],[320,720]]) {
    await resize(width,height);
    await press('#room-details');
    await see("q('#room-info').open&&q('#info-fields').textContent.includes('允许按需查阅')");
    assert.ok(await read("q('#info-fields').textContent.includes('念头、日程')&&q('#info-fields').textContent.includes('合成千星')"));
    await press('#info-close'); await see("!q('#room-info').open");
    await read("q('.receipt[data-status=send_rejected]').scrollIntoView({block:'center'}),true");
    await shot('qq-receipts-' + width);
  }
  await press('#room-details'); await press('#info-settings'); await see("!q('#settings').hidden");
  await click('#show-messages'); await press('#back'); await press('nav button[value="group:111"]');
  await press('#room-details');
  await see("q('#info-fields').textContent.includes('不读取主人私聊记忆')");
  await press('#info-close'); await press('#back'); await press('#source-saved');
  await see("q('nav button[value$=\":private:81\"]')");
  await press('nav button[value$=":private:81"]');
  await see("q('#feed .receipt[data-status=send_rejected]')");
  await press(rejected + ' summary');
  await see("q('" + rejected + " .steps').textContent.includes('1200')");
  assert.deepEqual(await read("Array.from(d.querySelectorAll('#feed .answer'),el=>el.textContent)"), sentTexts.slice(0,3));
  await press('#room-details');
  await see("q('#info-fields').textContent.includes('本机留存')&&q('#info-settings').hidden");
  assert.ok(qqWire.length >= 3);
}
