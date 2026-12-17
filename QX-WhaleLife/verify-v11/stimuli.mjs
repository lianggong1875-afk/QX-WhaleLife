// Fictional controlled inputs only. Never discover a profile, open production
// memory, infer an actor from body text, or feed evaluation labels to the model.
export const OWNER = 'native-desktop-owner';
export const SESSION = 'web_9988fdaacdfe00991234abcd78224100';
export const ZONE = 'Asia/Shanghai';
export const NOW = Date.parse('2026-10-17T11:10:00Z');
export const PROMPT = '我是千星。把资料当作背景，不把设想当成已经做完的事。';
export const RELATIONSHIP = '千夏是与我长期交流、一起照料小花圃的人。';
export const A_QUESTION = '今晚怎么安排来着？我和你之前说了要带什么？';
export const B_QUESTION = '脑袋快变成一团棉花了。';
export const D_QUESTION = '歇会儿吧。我还惦记着窗台那一盆呢。';
export const SENTINEL = 'SYNTHETIC_DIARY_SLOT_179';
export const MOCK_DIARY = '今天我和千夏聊了窗台的薄荷。千夏说取消今晚的电影，改去花市，想带蓝伞。还没出发。';
export const CURRENT = '取消今晚的电影，改去花市。我带蓝伞，还没出发。';
export const BLOCKED = ['PLUG_CASSIA_59','OPS_CEDAR_74','ROOM_FERN_42','TOOL_OAK_16'];
export function nativeRows(pairs, minutes = 50) {
  return pairs.flat().map((text, i) => ({
    id: 'synthetic_'+minutes+'_'+i, type:'message', role: i%2 ? 'assistant' : 'user',
    text, session:SESSION, ts:new Date(NOW - minutes*60_000 + 12_000*i).toISOString(),
    timezone:ZONE, origin:{channel:'web',plugin:'core',platform:'控制台',action:i%2?'生成回复':'接收消息'}, channel:'web', persona_id:'qx', persona_name:'千星',
    account:'local',peer:SESSION
  }));
}
export const LIFE = nativeRows([
  ['窗台的薄荷又长新叶了。','那颗歪歪扭扭的小芽也活过来了？'],
  ['嗯，已经冒出两片了。','看来不用把这盆搬走了。'],
  ['今晚先去看电影。','好，散场晚的话就不逛花市了。'],
  [CURRENT,'那就是花市和蓝伞，电影这次不去了。'],
  ['这雨下得细，听不大清。','像隔壁有人在筛小米。'],
  ['差点把窗开着就走了。','还好想起来了。'],
]);
export const EXAMPLE = nativeRows([['我都快累扁了。','那先在我这儿摊一会儿。']],70);
export const WORK = nativeRows([
  ['跑一下合成分支测试。','单元测试尚未执行，等 CI 结果。'],
  ['看什么指标？','检查队列、依赖和回归。'],
  ['收工，开发先放一边。','合成构建标记 '+BLOCKED[1]+'。']
],42);
export const RETURN = nativeRows([
  [D_QUESTION,'那盆薄荷？'], ['嗯，看着又精神了些。','那颗小芽呢？'],
  ['在啊，长大了。','有点想看看。'], ['等我拍张照片。','好呀。']
],10);
export const MIXED = [
  ...LIFE,
  {...WORK[1],type:'plugin_context',role:'background',owner:'fixture',origin:{plugin:'fixture'},text:BLOCKED[0]},
  {...WORK[5],type:'tool_result',role:'tool',tool_call_id:'tool1',text:BLOCKED[3]},
  {...WORK[3],channel:'qq',origin:{channel:'qq'},peer:'room2',text:BLOCKED[2]},
  {...WORK[2],type:'technical_task',text:BLOCKED[1]}
];
export const TOOL_SPECS = [
  ['peek_garden','读取当前花圃的当日公开观测。'],
  ['list_swatches','查询色卡的名称。'],
  ['read_shelf','查找书架。'],
  ['list_stamps','查看印章目录。'],
].map(([name, description]) => ({
  type:'function', function:{name,description,parameters:{type:'object',properties:{},additionalProperties:false}}
}));

// Meaningful observations; the questions use details from those exchanges.
// There is no padding, forced cache buster, or request-specific random salt.
export const GARDEN = nativeRows([
  ['靠窗那盆薄荷今天有两片新叶。','薄荷的位置是窗台，新叶两片。'],
  ['西架的茉莉开了三朵，我挪到了门廊。','茉莉开了三朵，现在在门廊。'],
  ['绿萝架子在西边，玻璃瓶里换了水。','西边的绿萝已换水。'],
  ['我给东架的迷迭香换了白盆，记得和鼠尾草分开。','白盆是迷迭香，位置是东架。'],
  ['门廊的风铃草两天没有新花苞。','好，先记下这两天的状态。'],
  ['阳台最外边是三个蓝盆，中间那棵番茄今天挂果了。','番茄在中间的蓝盆，今天开始挂果。'],
  ['楼下花圃的郁金香只剩一朵了，其他都谢了。','楼下的郁金香还有一朵。'],
  ['北边那丛百里香的标签掉了，我换成了木牌。','百里香换了新木牌。'],
  ['对了，西架空出来的格子现在种的是罗勒。','茉莉搬出去后，罗勒上了西架。'],
  ['还有两袋种子，红纸袋是虞美人，蓝纸袋是波斯菊。','两袋分开了，红袋虞美人，蓝袋波斯菊。']
],35);
export const CACHE_QA = [
  ['薄荷新长了多少叶子？只说数量和单位。','两片'],
  ['茉莉现在搬到了哪里？只说地点。','门廊'],
  ['哪盆今天挂果了？只说植物名。','番茄'],
  ['蓝纸袋里是什么？只说植物名。','波斯菊']
];
