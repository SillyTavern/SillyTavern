# HANDOFF.md — SillyTavern 问题修复

## 活跃任务
- 标题：修复多个高影响 SillyTavern bug（issue #6527/#6529 / #6108 / #6137 / #6018 / #6200 / #5977 / #6075 / #6322 / #6014 / #5857 / #6572 / #6575 / #6574 / #6531 / #6548 / #5756 / #5793 / #5870）
- 当前状态：新增：src/endpoints/chats.js trySaveChat 对落盘 revision 做并发校验，拒绝过期保存（延迟请求或第二窗口）覆盖新消息（#6572）。client 端加载时初始 revision=0，每次保存递增；src/endpoints/characters.js tryReadImage 对缺失头像文件回退到 DEFAULT_AVATAR_PATH，避免删除关联的 Lorebook 时把角色头像抹掉；/api/characters/all 的 filter 加上 filter(Boolean) 防止 processCharacter 返回 undefined 时整个接口 500（#6075）。public/scripts/extensions/vectors/index.js activateWorldInfo 按 world 隔离激活哈希，防止不同 Lorebook 间内容哈希冲突导致条目污染（#6322）；per-world try/catch 读取矢量库哈希，单个世界失败不中断整个生成拦截器（#6014）；public/script.js getFirstMessage 存储 alternate greetings 为原始文本，让 {{setvar}} 等宏在显示时再求值，避免在聊天创建时就提前触发（#5857）。eslint 通过，已 push 到 myfork，PR #6568 自动收录。
- 下一步动作：#5870 {{if}} 宏变量简写求值已修复并 push，PR #6568 自动收录。继续扫描剩余 open issue（#5864 双窗口设置覆盖、#5697 向量存储空输入等）。（#6576 本地推理移至 worker_threads、#6567 复制自动重命名、#5864 双窗口数据损坏等）。（#5864 双窗口数据损坏、#5894 状态宏重复求值、#6577 等）。（#5864 双窗口数据损坏、#5894 状态宏重复求值、#6575 转换器缓存损坏等）。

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
