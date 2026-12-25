/** 示例收藏夹能力模块，向本机桌面私聊注册临时收藏工具；严禁在 QQ 或非本人会话中暴露，依赖 store.mjs 与 capabilities/catalog.mjs。 */
import {join} from 'node:path';
import {openBookmarks} from './store.mjs';
import {registerTransientTool} from '../catalog.mjs';

const OWNER_SCOPE = 'native-desktop-owner';
// Only the local desktop private chat owns this store. A route bound to QQ
// carries its own channel/origin (and often a sender), so it never qualifies.
const isOwnerChat = session => session?.channel === 'web' && session?.personaId === 'qx' &&
  session?.account === 'local' && (!session.origin || session.origin.channel === 'web') && !session.sender;

const TOOL_NAMES = ['bookmark_save', 'bookmark_list', 'bookmark_remove'];

export const bookmarksCapability = {
  id: 'bookmarks', name: '本地收藏夹',
  description: '保存、查询和移除主人私聊里的本地书签；数据保存在独立的本机 JSON 文件中。',
  config: {enabled: true, storage: 'qx-capability-bookmarks.json'},
  tools: TOOL_NAMES,
  mount(ctx, {dataRoot}) {
    const store = openBookmarks(join(dataRoot, 'qx-capability-bookmarks.json'));
    const disposers = [];
    const register = tool => { disposers.push(registerTransientTool(ctx, tool)); };
    const deny = { ok: false, error: '收藏夹只在主人的桌面私聊里可用。' };
    const bookmarkError = (error) => {
      if (error?.code) {
        return { ok: false, error: '收藏夹本机文件暂时不可读写，数据未改。' };
      }
      const message = error instanceof Error && error.message ? error.message : '收藏夹操作失败。';
      return { ok: false, error: message };
    };
    try {
      register({
        name: 'bookmark_save', danger: 'safe', description: '把一条书签保存在本机收藏夹。',
        schema: {
          type: 'object', additionalProperties: false, required: ['title'],
          properties: { title: { type: 'string' }, url: { type: 'string' }, note: { type: 'string' } },
        },
        run(args, session) {
          if (!isOwnerChat(session)) return deny;
          const title = typeof args?.title === 'string' ? args.title.trim() : '';
          if (!title) return { ok: false, error: '书签需要标题' };
          try {
            return { ok: true, item: store.add(OWNER_SCOPE, { ...args, title }) };
          } catch (error) {
            return bookmarkError(error);
          }
        },
      });
      register({
        name: 'bookmark_list', danger: 'safe', description: '列出或按关键词查询本机收藏夹。',
        schema: {
          type: 'object', additionalProperties: false,
          properties: { query: { type: 'string' }, limit: { type: 'integer' } },
        },
        run(args, session) {
          if (!isOwnerChat(session)) return deny;
          try {
            return { ok: true, items: store.list(OWNER_SCOPE, args ?? {}) };
          } catch (error) {
            return bookmarkError(error);
          }
        },
      });
      register({
        name: 'bookmark_remove', danger: 'safe', description: '按 id 移除本机收藏夹中的一条书签。',
        schema: {
          type: 'object', additionalProperties: false, required: ['id'],
          properties: { id: { type: 'string' } },
        },
        run(args, session) {
          if (!isOwnerChat(session)) return deny;
          const id = typeof args?.id === 'string' ? args.id.trim() : '';
          if (!id) return { ok: false, error: '缺少书签 id' };
          try {
            return store.remove(OWNER_SCOPE, id)
              ? { ok: true, id }
              : { ok: false, error: '没有找到这条书签' };
          } catch (error) {
            return bookmarkError(error);
          }
        },
      });
    } catch (error) {
      for (const remove of disposers.reverse()) remove?.();
      store.close();
      throw error;
    }
    let closed = false;
    return {
      tools: TOOL_NAMES,
      diagnostics: () => ({storage: 'qx-capability-bookmarks.json', count: store.size(OWNER_SCOPE)}),
      dispose() {
        if (closed) return;
        closed = true;
        for (const remove of disposers.reverse()) remove?.();
        store.close();
      }
    };
  }
};
