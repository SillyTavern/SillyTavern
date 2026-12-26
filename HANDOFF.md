# HANDOFF.md — SillyTavern 问题修复

## 活跃任务
- 标题：修复多个高影响 SillyTavern bug（issue #6527/#6529 / #6108 / #6137 / #6018 / #6200 / #5977）
- 当前状态：已完成：src/endpoints/chats.js trySaveChat 不再对比不可靠时间戳（只比较 ino+size）；public/script.js generator 消费处把 per-swipe reasoning 数组 join 成字符串再传给 ReasoningHandler；public/script.js saveReply 的 append/continue 目标若为 user 消息则降级为 normal，不再把 model turn 合并进 user 记录；public/scripts/keyboard.js 给 MutationObserver 增加已处理根节点标记，避免对大模型列表等大子树重复扫描 querySelectorAll；public/scripts/extensions/stable-diffusion/index.js 新增 getRawLastMessageTemplate()，让 Raw Last Message 模板可按用户配置的模板渲染（#6200）；public/script.js sendTextareaMessage() 在任何 await 之前立即置 is_send_press=true，阻止快速双发导致的两个并发生成内容混杂（#5977）；eslint 通过
- 下一步动作：PR https://github.com/SillyTavern/SillyTavern/pull/6568（base staging）已包含上述六个修复，等待 review；继续扫描新的高影响 issue

## 用户偏好（全局）
- 所有操作默认使用 Git Bash（命令行 git/eslint），不走 GUI
- 只修有实际影响/真正 bug 的 issue，跳过功能需求（如 #6557 SerpWiz）
- PR 基准分支为 staging（非 release）
- 远程：myfork → NIMASILE701/SillyTavern（push），origin → SillyTavern/SillyTavern
- 仓库路径：C:\Users\Administrator\Documents\聊天\SillyTavern
- 验证：npx eslint <file> 必须通过；无专门测试脚本

## 候选待修复列表（TODO/FIXME/HACK 扫描结果）
1. public/scripts/openai.js:3229 — multi-swipe state.reasoning 共享字符串导致推理内容泄露/丢失（已完成，在 PR #6568）
2. public/scripts/openai.js:2730 — HACK 过滤 null/非对象消息（低优先级，已防御性处理）
3. public/scripts/slash-commands.js:267 — FIXME API 不在 map 中（已完成，/api 静默失败改为 toastr 错误提示）
4. public/scripts/openai.js:6609 — xAI /models 不返回 modality 信息（低优先级）

## 已完成（本轮之前）
- #6197 Prompt Itemization presetName per swipe（PR #4，已合并）
- #6300 World Info cache reload（PR #5，已合并）
- multi-swipe reasoning isolation + /api silent failure（openai.js + slash-commands.js + connection-manager/index.js，已 push）

## 约束
- 不提交无关重构；保持改动最小且聚焦
- 每个文件修改后必须过 eslint
