export const LEGACY_TOOL_GUIDANCE='【工具执行】只在有需要且获准时使用。复用已有结果，不盲目重试结果未知的操作，未执行不说已完成。';
const TASK=/\b(?:git|codex|dsh|mcp|npm|pnpm|pytest|sdk|api|pr)\b|(?:开发|调试|修复|提交|部署|测试|执行|迁移|仓库|插件|配置|文档|工作区|审查|报错|代码|工具|安装|研究|日志|接口|工程)/iu;
export const looksEngineering=text=>typeof text!=='string'||!text.trim()||text.length>300||TASK.test(text)||/[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(text);
