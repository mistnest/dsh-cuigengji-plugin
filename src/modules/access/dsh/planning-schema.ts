import { PLANNING_OPERATIONS } from '../../workspace/planning/types.ts';

export const planningToolDescription = '与作者在共享工作台讨论剧情。节点是事件、选择或阶段，不是章节。用 planning.pages/list/search 定位，planning.get {nodeId,resourceOffset?} 返回全文、前后邻居、子情节及有限关联资源摘要（resources:items/total/nextOffset），图谱全文按需 graph.get。具体推演时核对相关当前人物、地点和规则；没关联可按名字检索后补 memoryRefs，不强制每轮重查或拦截保存。node.parentId 表示阶段包含的子情节，原阶段摘要就是收纳概括，不另建重复详情页；因果和选择用 edge，包含不能代替连线。独立用途可开 page，同一讨论更新原页。groupId 自由归类到嵌套文件夹，便签记录台词和未决问题；新收纳使用文件夹，不另维护 frame.members。修改用 planning.apply {requestId,operations:[{op,id?,expectedRevision?,ref?,value}],reason} 原子提交；读取所得 ID/revision，不编造引用。未指定坐标的新卡自动避让已有内容，可用 planning.layout 补齐旧布局，mode:missing 保留已有布局，作者要求整理才 all。written 表示已写，chapterRefs 可按需关联正文版本，未采用方案可长期 idea；规划不自动改人物事实。';

// Keep the canonical shape visible to the model. Extra fields remain allowed
// for read actions and the narrowly supported legacy operation spellings.
export const planningArgsSchema = {
  type:'object',additionalProperties:true,
  description:'使用当前作品焦点或显式 novelId。读取/续接用 nodeId；页内查询用 args.pageId，apply 新情节、组和批注的所在页填各自 value.pageId。apply 用 operations:[{op,id,expectedRevision,value}]。节点是事件而非章节；可省略坐标，用 planning.layout 自动整理新增对象。',
  properties:{
    width:{oneOf:[{type:'number'},{type:'null'}],description:'文件夹宽 280–4000，null 恢复自适应'},
    height:{oneOf:[{type:'number'},{type:'null'}],description:'文件夹高 176–4000，null 恢复自适应'},
    novelId:{type:'string',description:'本次目标作品 ID，不改变会话焦点；未选择当前作品时也可显式使用'},
    requestId:{type:'string',description:'一次修改的唯一请求标识，重试同一请求保持不变'},
    nodeId:{type:'string',description:'planning.get/continue/node.history/node.restore 的节点 ID'},
    revision:{type:'integer',description:'planning.node.history 要读取的单个历史版本；读取历史全文须指定'},
    includeContent:{type:'boolean',description:'planning.node.history 默认只返回版本摘要；true 须同时指定 revision'},
    targetRevision:{type:'integer',description:'planning.node.restore 的目标历史版本；同时提供 expectedRevision、requestId。仅恢复这张卡片的内容与引用，保留当前目录、坐标、包含关系和连线'},
    query:{type:'string',description:'planning.list/search 检索事件标题与摘要；文件夹名查 planning.groups，便签读 planning.decorations'},
    name:{type:'string',description:'page.create/update 或 group.create/update 的名称'},
    summary:{type:'string',description:'page/group 的简短说明；节点摘要写在 value 中'},
    status:{type:'string',enum:['idea','selected','written','dropped'],description:'list/search 的节点状态筛选；写入状态用 value.status'},
    offset:{type:'integer',description:'list/search/decorations/history/changes 的分页起点，默认 0'},
    limit:{type:'integer',description:'普通分页每页 1–200 条，默认 50；关联资源另用 resourceOffset'},
    resourceOffset:{type:'integer',description:'planning.get 关联资源摘要的下一页起点，默认 0；须为非负整数，每页最多 12 条当前摘要，全文按需 graph.get'},
    expectedRevision:{type:'integer',description:'continue、node.restore 或页面/分组更新所读取的当前版本'},
    expectedSequence:{type:'integer',description:'planning.layout 必须填写已读取的 sequence；apply 可用它保护整批结构'},
    pageId:{oneOf:[{type:'string'},{type:'null'}],description:'planning.pages 返回的真实画布 ID；null 为主线，页内操作显式填写。list/search 省略时跨页检索；不改变作者的界面选择'},
    groupId:{oneOf:[{type:'string'},{type:'null'}],description:'检索父分组时包含子组；null 为当前画布根目录；group.update/delete 用它指定目标组'},
    parentId:{oneOf:[{type:'string'},{type:'null'}],description:'group.create/update 的父文件夹；list/search 用它筛选直接子情节，null 为顶层情节。新建/移动情节用 operations[].value.parentId，二者独立'},
    side:{type:'string',enum:['in','out'],description:'planning.continue 默认 out 为原事件→新事件，in 为新事件→原事件；继承原页、文件夹和父阶段'},
    value:{type:'object',additionalProperties:true,description:'planning.continue 新事件的 title/summary/content 等字段；title 必填。添加子情节须用 apply 的 node.create，不用 continue 假装包含关系'},
    transactionId:{type:'string',description:'planning.revert 要撤销的已读事务 ID；会撤销整批，单卡内容恢复用 planning.node.restore'},
    after:{type:'integer',description:'planning.changes 从这个 sequence 之后读取'},
    reason:{type:'string',description:'本次修改的原因'},
    confirm:{type:'boolean',description:'page.delete/group.delete 须为 true；apply 删除在对应 operation 中提供'},
    nodeIds:{type:'array',items:{type:'string'},description:'planning.layout 可选的局部节点、便签或文件夹 ID；省略时为当前页'},
    mode:{type:'string',enum:['missing','all'],description:'planning.layout 默认 missing，仅安放未定位的新对象；all 会重排指定对象，须符合作者的整理意图'},
    operations:{type:'array',description:'planning.apply 的 1–200 条操作，整批一起成功或失败',items:{
      type:'object',additionalProperties:true,properties:{
        op:{type:'string',enum:PLANNING_OPERATIONS,description:'操作名'},
        id:{type:'string',description:'更新/删除对象的真实 ID，与 op 同层'},
        expectedRevision:{type:'integer',description:'更新/删除对象的已读取版本，与 op 同层'},
        ref:{type:'string',description:'新对象的临时名字，本次后续操作直接用此字符串引用'},
        value:{type:'object',additionalProperties:true,description:'节点、连线、页或文件夹的字段；读取已有对象后只提交变动字段。新增可省略坐标，再 planning.layout 安放。',properties:{
          title:{type:'string'},name:{type:'string'},summary:{type:'string'},content:{type:'string'},
          parentId:{oneOf:[{type:'string'},{type:'null'}],description:'node.create/update 指向父阶段节点；group.create/update 指向父文件夹。只表示包含，不创建因果边'},
          pageId:{oneOf:[{type:'string'},{type:'null'}],description:'所属工作页；子情节必须与父阶段同页，创建时按父阶段读取结果显式填写'},
          width:{oneOf:[{type:'number'},{type:'null'}],description:'文件夹宽 280–4000，null 恢复自适应'},
          height:{oneOf:[{type:'number'},{type:'null'}],description:'文件夹高 176–4000，null 恢复自适应'},
          groupId:{oneOf:[{type:'string'},{type:'null'}],description:'自由归类的同页文件夹；null 为页根目录，不能用阶段 ID 代替'},
          memoryRefs:{type:'array',items:{type:'string'},description:'真实设定 ID。增补前保留已有引用，不在规划里复制角色卡'},
          chapterRefs:{type:'array',items:{type:'object',additionalProperties:true,properties:{chapterId:{type:'string'},revision:{type:'integer'}}},description:'已保存正文版本证据；可选，填写时须引用有效版本'},
          status:{type:'string',enum:['idea','selected','written','dropped']},
          from:{type:'string'},to:{type:'string'},type:{type:'string',enum:['next','requires','alternative']},label:{type:'string'},
          kind:{type:'string',enum:['note','frame'],description:'新批注通常用 note；frame 仅为旧讨论框兼容，收纳用阶段或文件夹'},
        }},
        confirm:{type:'boolean',description:'删除操作须明确为 true'},
        childPolicy:{type:'string',enum:['detach','subtree'],description:'node.delete 有下级时必须选择；detach 保留并上移子情节，仅作者明确删除整棵子树时用 subtree'},
      },
    }},
  },
};
