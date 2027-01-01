/** 读取并校验 desktop-release.json，作为当前原生运行时唯一权威宿主提交基线；不读取历史发布证据常量。 */
// Single source for the host revision used by the current native runtime.
// Historical release evidence may name its own older baseline; never use those
// constants for installation, diagnostics, or a new verification run.
import {readFileSync} from 'node:fs';

const release = JSON.parse(readFileSync(new URL('../desktop-release.json', import.meta.url), 'utf8'));
if (!/^[a-f0-9]{40}$/u.test(release.whaleLifeCommit ?? ''))throw new Error('Invalid WhaleLife revision in desktop-release.json');
if (typeof release.version !== 'string' || !release.version)throw new Error('Missing release version in desktop-release.json');
export const RELEASE = Object.freeze(release);
export const HOST_PIN = release.whaleLifeCommit;
