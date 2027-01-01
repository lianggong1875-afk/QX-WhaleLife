/** 兼容宿主 core/qx-bridge.ts 的固定加载入口，实际编解码与轮次绑定实现归属 continuity/chat-documents.mjs。 */
export {
  parseChatDocuments,
  chatDocumentEvidence,
  privateDocumentScope,
  bindChatDocuments,
  chatDocumentsOf,
  boundedDocumentHistory,
  historyWithDocuments,
} from '../continuity/chat-documents.mjs';
