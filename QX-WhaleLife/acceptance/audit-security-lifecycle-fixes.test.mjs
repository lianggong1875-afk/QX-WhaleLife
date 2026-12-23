import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateHost } from '../native-life/agent-tools.mjs';

test('isPrivateHost blocks IPv4-mapped IPv6, IPv6 link-local fe80::/10, and IPv4 CGNAT 100.64.0.0/10', () => {
  const blocked = [
    'localhost',
    '127.0.0.1',
    '100.64.0.1',
    '100.127.255.254',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '[::ffff:7f00:1]',
    '[::ffff:192.168.1.1]',
    '[fe80::1]',
    '[fe90::1]',
    '[fea0::1]',
    '[febf::1]',
    'printer.local',
    'api.internal',
  ];
  for (const host of blocked) {
    assert.equal(isPrivateHost(host), true, `expected ${host} to be blocked`);
  }

  const allowed = [
    'example.com',
    '8.8.8.8',
    '100.63.255.255',
    '100.128.0.1',
    '[2606:4700:4700::1111]',
  ];
  for (const host of allowed) {
    assert.equal(isPrivateHost(host), false, `expected ${host} to be allowed`);
  }
});
