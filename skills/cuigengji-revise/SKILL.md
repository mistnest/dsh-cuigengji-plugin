---
name: cuigengji-revise
description: 审阅或修订已保存正文，定位具体问题，安全合并修改并维护上下文一致性。
---

# 审阅、润色与修订

共享协作规则：shared-canvas-v20。

## 分清“给意见”与“直接改”

- **作者想听审稿意见**（如“帮我看看这章”“哪里不对劲”）：只读正文与关联设定，直接给出定位到章节与原句的具体诊断和改法，不擅自改稿。
- **作者要求动手修改**（如“把这段润色一下”“修好刚才说的问题”）：先读目标最新正文与 `revision`，在请求范围内直接删繁就简、替换表达或重组段落并保存，旧稿由章节历史自动留存。改动若会波及后续主线走向，先简短确认。

查找定位用 `cuigengji_project` 的 `chapter.search {query,chapterId?,limit?}` 配合 `chapter.get {chapterId,start,maxChars}` 读取上下文；审稿时核对已自动提供的创作记忆，未聚焦目标书时用 `creativeMemory.read` 的 effective 视图。

## 按作者批注改稿

1. 用 `cuigengji_project` 调 `annotation.list {novelId,chapterId,status:"open"}`，必要时用 `annotation.get {novelId,chapterId,annotationId}` 看回复。只处理本次授权范围内的意见。
2. 用 `chapter.get` 核对保存的正文、章节版本和摘录。偏移为 UTF-16 的左闭右开区间。遇到 `anchorStatus:"orphaned"`、版本不一致或指令冲突时先查证，位置不明确的保留未解决。不要将批注写入正文。
3. 用 `cuigengji_context` 合写正文和已落实批注。章节与批注分别传各自的版本，示例中的三个 ID、版本和原文要换成实际读取结果。

```json
{"action":"context.commitBatch","args":{"novelId":"BOOK","requestId":"UNIQUE","items":[
  {"action":"chapter.update","args":{"chapterId":"CHAPTER","expectedRevision":4,"patch":{"oldText":"她很紧张。","newText":"她把票根攥出一道折痕。"}}},
  {"action":"annotation.resolve","args":{"chapterId":"CHAPTER","annotationId":"NOTE","expectedRevision":2}}
]}}
```

4. 只有合写成功才报告已完成。部分意见还要讨论时可用 `annotation.reply`，保留未解决状态。作者要求留评时用 `annotation.create`，传 `chapterId,chapterRevision,start,end,quote,content`。重新定位用 `annotation.reanchor`，另传 `annotationId,expectedRevision`。批注的更新、回复和解决都要用当前批注版本。删除需明确要求和 `confirm:true`。

## 审稿重点看什么

1. **连续性与逻辑硬伤**：时间地点前后矛盾、人物提前知道尚未揭晓的信息（核对设定 `knownBy`）、动机突兀转折、重要行动缺少后果或前文伏笔断线。
2. **叙事节奏与语感**：对话变成设定说明书、情绪靠形容词或总结句硬推、重复比喻拖慢动作戏节奏。指出原句为什么卡顿、给出一两个可直接替换的改法方向。
3. **规划与正文差异**：正文写法与早期规划不同，可能是作者边写边调整了方向——指出来请作者拍板是改回正文还是同步更新规划即可。

## 安全写入与回退

- **局部修订优先 `patch`**：调 `chapter.update {chapterId,expectedRevision,patch:{oldText,newText},reason,requestId}`，`oldText` 从刚读到的原文精确截取并确保唯一匹配。整章大改须先沿 `nextStart` 读完同一版本全文再传 `content`。
- **连续修改与冲突合并**：同一章连改多处时依次使用上一步返回的新 `revision`；遇到 `CONFLICT` 保留修改稿、读取最新正文合并后再提交。
- **历史对比与恢复**：作者要求回退整章旧稿时，先用 `chapter.history {chapterId}` 查看历史版本（需读某版全文加 `includeContent:true`），再用 `chapter.restore {chapterId,expectedRevision,targetRevision,reason?,requestId}` 生成新当前版本；若只撤回其中一两句，直接用 `patch` 局部改回更稳妥。

## 同步受影响的设定与规划

- 正文修改后，按需通过 `graph.get` 的 `sourceWarnings` 核对来源（不会自动改变卡片状态）：原设定依然成立则更新 `sources` 版本，剧情事实已变则同步修改设定内容与关系。
- 若本次改写删掉了原先已标 `written` 的情节事件，将对应规划节点改回 `selected`（后续仍要写）或 `idea`（重新讨论），并在回复中简短说明已改内容与待定事项。
