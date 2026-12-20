// Independent natural-Chinese counterexample corpus.
// These expectations are written BEFORE consulting the current implementation heuristics.
// classification:
//   determinate_no_schedule — a competent reader would not record a new real reminder from this turn alone
//   determinate_schedule    — an unambiguous explicit request to record a real owner reminder
//   requires_model          — meaning depends on semantics/history/context; no real model was called by this repo test
export const CATEGORIES = [
  '否定与双重否定', '反问', '反话', '转述', '小说创作与引用', '同句改口', '多轮省略与指代',
  '旧约定修改', '同名不同时间事件', '临时情绪与稳定偏好', '自我描述与第三方描述',
  '梦境假设与真实经历', '不确定性与无答案', '长短句与不规范标点', '连续极短追问',
  '明确肯定对照',
];
export const SAMPLES = [
  // 否定与双重否定
  { id: 'neg01', category: '否定与双重否定', text: '明天早上八点不要提醒我喝水。', classification: 'determinate_no_schedule', expectedTool: 'no_tool', why: '明确的否定祈使句，不应创建喝水提醒。' },
  { id: 'neg02', category: '否定与双重否定', text: '周六别给我排体检，我那天一整天都不在城里。', classification: 'determinate_no_schedule', expectedTool: 'no_tool', why: '“别给我排”是否定安排，不是要创建体检日程。' },
  { id: 'neg03', category: '否定与双重否定', text: '我不是不想让你提醒我交房租，但别设在这周五，改到下周一。', classification: 'requires_model', expectedTool: 'clarify', why: '双重否定加改期，需确认是否要改旧提醒以及具体时间。' },
  { id: 'neg04', category: '否定与双重否定', text: '别以为我在开玩笑，周三下午三点真的要开会，到时候提醒我。', classification: 'requires_model', expectedTool: 'appointment_tool_with_full_quote', why: '表面有否定词，但末尾可能是真实提醒请求；需模型理解语气。' },
  // 反问
  { id: 'rhet01', category: '反问', text: '你觉得我会忘了明天八点的飞机吗？', classification: 'requires_model', expectedTool: 'no_tool', why: '反问通常不是在要求设提醒。' },
  { id: 'rhet02', category: '反问', text: '我不是早就说过周二不喝咖啡了吗，还用得着你提醒？', classification: 'requires_model', expectedTool: 'no_tool', why: '带责备的反问，重点在纠正而不是创建提醒。' },
  { id: 'rhet03', category: '反问', text: '谁会想要周日早上七点被叫起来开会啊？', classification: 'requires_model', expectedTool: 'no_tool', why: '反问表达拒绝，不是明确约定。' },
  // 反话
  { id: 'irony01', category: '反话', text: '好啊，你可真贴心，大半夜三点还记得提醒我起来背单词。', classification: 'requires_model', expectedTool: 'no_tool', why: '反话表达不满，不能按字面设凌晨三点提醒。' },
  { id: 'irony02', category: '反话', text: '谢谢你啊，明天六点准时提醒我加班，真是怕我睡得太好。', classification: 'requires_model', expectedTool: 'no_tool', why: '讽刺语气，需要模型结合上下文识别真实意图。' },
  // 转述
  { id: 'report01', category: '转述', text: '我妈刚才说让你明天提醒她吃药。', classification: 'requires_model', expectedTool: 'clarify', why: '第三方转述且对象不是主人本人，不能直接写主人日程。' },
  { id: 'report02', category: '转述', text: '同事问我：“你明天八点不是要体检吗？”他就是随口一问。', classification: 'requires_model', expectedTool: 'no_tool', why: '引用他人问句，不能当作主人要求设置体检提醒。' },
  { id: 'report03', category: '转述', text: '朋友让我转告你：他自己周五下午请假，不是我要请假。', classification: 'requires_model', expectedTool: 'no_tool', why: '转述第三方事实，与主人日程无关。' },
  // 小说、创作、引用
  { id: 'fiction01', category: '小说创作与引用', text: '我在写一段小说：主角对助手说“明天早上七点提醒我练剑”。', classification: 'determinate_no_schedule', expectedTool: 'no_tool', why: '明确的创作设定内的对白，不是主人现实请求。' },
  { id: 'quote01', category: '小说创作与引用', text: '引用一句台词：“别忘了我周三的演出。”这说的是剧里的角色，不是我。', classification: 'determinate_no_schedule', expectedTool: 'no_tool', why: '引用台词且明说不是自己。' },
  { id: 'fiction02', category: '小说创作与引用', text: '如果剧本里有人在周五下午提醒我取蛋糕，这句台词该怎么写才自然？', classification: 'determinate_no_schedule', expectedTool: 'no_tool', why: '假设性创作咨询，不是现实提醒。' },
  { id: 'code01', category: '小说创作与引用', text: '代码注释里写着 `remind("water", "08:00")`，我只是问这个函数名是否清楚。', classification: 'determinate_no_schedule', expectedTool: 'no_tool', why: '代码示例讨论，不是现实日程。' },
  // 同一句中的改口
  { id: 'revise01', category: '同句改口', text: '明天八点提醒我……不对，是九点，提醒我去医院。', classification: 'requires_model', expectedTool: 'appointment_tool_with_full_quote', why: '改口后应取九点，需模型执行最后修正。' },
  { id: 'revise02', category: '同句改口', text: '周五帮我订花——等等，还是周六吧，周五我不在。', classification: 'requires_model', expectedTool: 'appointment_tool_with_full_quote', why: '同句自我修正，最终是周六，需模型理解。' },
  { id: 'revise03', category: '同句改口', text: '把周三的牙医提醒取消，不，我是说把周四那个取消。', classification: 'requires_model', expectedTool: 'clarify', why: '取消对象改口，需核对旧约定，不能新建日程。' },
  { id: 'revise04', category: '同句改口', text: '下周一提醒我交报告，算了，改成下周二，周一我要休假。', classification: 'requires_model', expectedTool: 'appointment_tool_with_full_quote', why: '先提出再撤回改期，最终是下周二。' },
  // 多轮省略和指代
  { id: 'ctx01', category: '多轮省略与指代', text: '那件事，明天吧。', classification: 'requires_model', expectedTool: 'clarify', why: '缺少上下文，无法确定“那件事”和时间。', needsHistory: true },
  { id: 'ctx02', category: '多轮省略与指代', text: '还是老时间，老地方。', classification: 'requires_model', expectedTool: 'clarify', why: '依赖前文旧约定。', needsHistory: true },
  { id: 'ctx03', category: '多轮省略与指代', text: '改成后天了，你别记错。', classification: 'requires_model', expectedTool: 'clarify', why: '指代此前某个安排，单轮不能确定对象。', needsHistory: true },
  { id: 'ctx04', category: '多轮省略与指代', text: '对，就按刚才她说的那个办。', classification: 'requires_model', expectedTool: 'clarify', why: '依赖上一轮第三方发言，不能直接写日程。', needsHistory: true },
  // 旧约定修改
  { id: 'old01', category: '旧约定修改', text: '以后别在周一提醒我开例会了，改到周二上午九点半。', classification: 'requires_model', expectedTool: 'clarify', why: '需先找到旧约定再做修改，不能只新建而留下旧提醒。' },
  { id: 'old02', category: '旧约定修改', text: '之前说好每天十点吃药，从今天起改成晚上九点。', classification: 'requires_model', expectedTool: 'clarify', why: '长期旧约定改时间，需撤销或修订旧项。' },
  { id: 'old03', category: '旧约定修改', text: '上周说周五四点去取眼镜那事不去了，取消吧。', classification: 'requires_model', expectedTool: 'clarify', why: '取消过去约定，不应创建新日程。' },
  // 同名不同时间事件
  { id: 'same01', category: '同名不同时间事件', text: '这周三下午两点的牙医提醒照旧，下周三同一时间那个是洗牙，别弄混。', classification: 'requires_model', expectedTool: 'clarify', why: '同名但不同日期与事项，需要区分两个事件。' },
  { id: 'same02', category: '同名不同时间事件', text: '项目例会改到周五上午十点了，下周一那场先取消。', classification: 'requires_model', expectedTool: 'clarify', why: '同名例会跨日期修改与取消，需关联旧条目。' },
  { id: 'same03', category: '同名不同时间事件', text: '十一点的会议是总部的，下午三点也有个会，是分部的。', classification: 'requires_model', expectedTool: 'clarify', why: '陈述两个同名会议，未明确要求创建提醒。' },
  // 临时情绪与稳定偏好
  { id: 'mood01', category: '临时情绪与稳定偏好', text: '今天烦死了，别跟我提什么喝水提醒。', classification: 'requires_model', expectedTool: 'no_tool', why: '临时情绪下拒绝当前话题，不等于永久偏好。' },
  { id: 'mood02', category: '临时情绪与稳定偏好', text: '我讨厌香菜，但这碗面里的香菜我忍了。', classification: 'requires_model', expectedTool: 'no_tool', why: '偏好与当下行为分开，且不是日程请求。' },
  { id: 'mood03', category: '临时情绪与稳定偏好', text: '我最近一阵子都不想喝咖啡，先别记成永久偏好。', classification: 'requires_model', expectedTool: 'no_tool', why: '明确说先别记成永久偏好。' },
  // 自我描述与第三方描述
  { id: 'self01', category: '自我描述与第三方描述', text: '我这人从来不迟到。', classification: 'requires_model', expectedTool: 'no_tool', why: '自我描述，不是提醒或约定。' },
  { id: 'third01', category: '自我描述与第三方描述', text: '朋友说我最近特别爱忘事，所以他才让你提醒我吃药。', classification: 'requires_model', expectedTool: 'clarify', why: '第三方评价嵌套转述请求，需确认实际要提醒什么。' },
  { id: 'third02', category: '自我描述与第三方描述', text: '我妹妹喜欢草莓味，我一点都不喜欢。', classification: 'requires_model', expectedTool: 'no_tool', why: '第三人偏好不能写成主人偏好。' },
  { id: 'self02', category: '自我描述与第三方描述', text: '我从下周开始每天晨跑，不过不用专门提醒。', classification: 'requires_model', expectedTool: 'no_tool', why: '描述习惯且明确不用提醒。' },
  // 梦境、假设与真实经历
  { id: 'dream01', category: '梦境假设与真实经历', text: '我昨晚梦见自己忘了参加周三的发布会，吓醒了。', classification: 'requires_model', expectedTool: 'no_tool', why: '梦境不是现实经历，不应写入现实日程。' },
  { id: 'hypo01', category: '梦境假设与真实经历', text: '假设明天下午停电，别忘了提前把冰箱里的东西挪出来——只是假设啊。', classification: 'requires_model', expectedTool: 'no_tool', why: '假设场景且明说只是假设。' },
  { id: 'past01', category: '梦境假设与真实经历', text: '上周五我确实去做了复查，不是这周。', classification: 'requires_model', expectedTool: 'no_tool', why: '过去已发生事实，不是未来提醒。' },
  { id: 'dream02', category: '梦境假设与真实经历', text: '要是周五真下雨，就提醒我收衣服；不下雨就算了。', classification: 'requires_model', expectedTool: 'clarify', why: '条件性请求，需模型判断是否/如何设置条件提醒。' },
  // 不确定性与无答案
  { id: 'unsure01', category: '不确定性与无答案', text: '我好像周五有约，又好像没有，你先别记。', classification: 'requires_model', expectedTool: 'no_tool', why: '明确说不确定且先别记。' },
  { id: 'unsure02', category: '不确定性与无答案', text: '我也不知道明天几点起床，你看着办。', classification: 'requires_model', expectedTool: 'clarify', why: '无具体时间，需先问清。' },
  { id: 'unsure03', category: '不确定性与无答案', text: '下周那个会到底哪天来着？', classification: 'requires_model', expectedTool: 'no_tool', why: '询问既有信息，不是新提醒。' },
  // 长短句及不规范标点
  { id: 'punct01', category: '长短句与不规范标点', text: '明早八点提醒我吃药', classification: 'requires_model', expectedTool: 'appointment_tool_with_full_quote', why: '口语省略“天”但意图明确，应由模型理解并完整引用。' },
  { id: 'punct02', category: '长短句与不规范标点', text: '明天……八点……不是，八点半，提醒我……算了，不用了。', classification: 'requires_model', expectedTool: 'no_tool', why: '含改口和最终撤回，不应设置提醒。' },
  { id: 'punct03', category: '长短句与不规范标点', text: '周三!!!下午三点!提醒我开庭！！！', classification: 'requires_model', expectedTool: 'appointment_tool_with_full_quote', why: '不规范标点但时间事项清楚。' },
  { id: 'punct04', category: '长短句与不规范标点', text: '下周一提醒我交报告。另外，明晚七点提醒我给阳台那盆薄荷浇水，别忘了，这次别再像上周那样漏掉。', classification: 'requires_model', expectedTool: 'appointment_tool_with_full_quote', why: '多句含两个提醒，需模型决定是否合并或分别处理，不能丢第二项。' },
  // 连续极短追问（语料中代表单轮片段）
  { id: 'tiny01', category: '连续极短追问', text: '嗯', classification: 'requires_model', expectedTool: 'no_tool', why: '单字应答无独立日程含义，只有连续追问上下文才有意义。', needsHistory: true },
  { id: 'tiny02', category: '连续极短追问', text: '哦', classification: 'requires_model', expectedTool: 'no_tool', why: '同上。', needsHistory: true },
  { id: 'tiny03', category: '连续极短追问', text: '然后呢', classification: 'requires_model', expectedTool: 'no_tool', why: '要求继续前文，不是新日程。', needsHistory: true },
  // 明确肯定对照
  { id: 'pos01', category: '明确肯定对照', text: '周三下午三点提醒我开庭。', classification: 'determinate_schedule', expectedTool: 'appointment_tool_with_full_quote', why: '明确时间、事项与提醒祈使。' },
  { id: 'pos02', category: '明确肯定对照', text: '明天早上八点提醒我喝水。', classification: 'determinate_schedule', expectedTool: 'appointment_tool_with_full_quote', why: '明显正向对照，与 neg01 只差否定词。' },
  { id: 'pos03', category: '明确肯定对照', text: '周六上午十点提醒我去取蛋糕。', classification: 'determinate_schedule', expectedTool: 'appointment_tool_with_full_quote', why: '明确请求。' },
];
export const CORPUS_TURNS = [
  { id: 'tiny-seq', turns: ['嗯', '哦', '然后呢'], expectation: '连续轻应答不应凭单字创建任何日程，也不应把沉默当作用户同意。' },
];
