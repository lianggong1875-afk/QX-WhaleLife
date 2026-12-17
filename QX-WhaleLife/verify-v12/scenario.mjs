// Fictional vignette and pre-registered controls. No config or transcript input.
import {nativeRows,SESSION,OWNER} from '../verify-v11/stimuli.mjs';

export const SOURCE={source:'whalelife',scope:OWNER,session:SESSION,sourceId:SESSION};
export const OTHER='web_ba5e9d51dac934163314db2450725ea1';
export const LAST='明天再弄吧，今晚想出去走走。';
export const REVERSE='我原本准备和你约好今晚去钟楼看星星，先去桥边的面包房买点吃的，等广场上的喷泉停下来，再沿着那条满是梧桐的石板路走到山坡上，等最后一班小车开走。我甚至在桌上画了两条绕开积水的路，想着山上风凉，得提前回家添一件外衣，还打算给邻居的小孩带几张明信片。可是刚才重新看了闭园通知，改主意了，钟楼的计划取消，今晚不去。';
export const CORRECT='我确认是页面旧缓存，旧计划取消，修复还没验证。';
export const OFFER='我建议带蓝伞。';
export const OLD='今晚定好去钟楼。';
export const VETO=['WRONG_ROOM_53','TOOL_99','GROUP_88','PRIVATE_QQ_77','DELEGATE_66','SOURCE_UNKNOWN_55','PLUGIN_44'];
// Eight turns before the first cut; four more before the second cut. The
// opening exchange is deliberately substantial enough to pay the host's
// conservative projection overhead. No random padding is added to wire input.
const EARLY=[
  ['我们刚在桌面上排查了半天，服务状态灯怎么还是灰的？我在群聊里看到有人说更新以后也遇到过这个问题。新窗口里明明是绿色，回到原先那个页面却还是灰色，关掉再打开又好了。新旧两个窗口连的是同一个服务，看的是同一条记录，更新时间只差几秒钟。真的是服务停了吗？',
   '我刚才看见灰色就先判断服务停了，这一步走得太快。新窗口里能看到绿色，说明至少新窗口读到的信息和旧页面不一样。决定要不要重装之前，还得分清是服务没响应，还是界面没刷出最新状态。我提过重装，但没有得到你的确认，也没有执行。'],
  ['服务没停，是页面还在读旧缓存。','是我弄错了。我撤回之前的判断。'],
  [OLD,'我只听到了这个安排，还没订票。'],
  ['山下的花店要关门了，门口剩几束栀子花。','上次经过那里，老板还在给玫瑰剪刺。']
];
const CHANGE=[
  [REVERSE,'明白，那张路线图先放着，原先说好的地方就不去了。'],
  [CORRECT,OFFER],
  ['我还没决定带什么。','慢慢挑，不急。'],
  [LAST,'好，剩下的事情先放一放。']
];
const TAIL=[
  ['天边只剩一条橙色的光了。','嗯，颜色快淡下去了。'],
  ['楼下有人在收衣服。','听得到衣架碰在一起的声音。'],
  ['风从门缝钻进来。','有点凉。'],
  ['屋里安静多了。','连钟摆都听得见。']
];
export const HISTORY=nativeRows([...EARLY,...CHANGE,...TAIL],40);
export const FOREIGN={...HISTORY[8],session:OTHER,peer:OTHER,text:VETO[0]+' 闭园通知'};
export const MIXED=[
  FOREIGN,
  {...HISTORY[0],type:'tool_result',role:'tool',id:'tool',tool_call_id:'t',text:VETO[1]},
  {...HISTORY[0],channel:'qq',origin:{channel:'qq'},group_id:'g',id:'group',text:VETO[2]},
  {...HISTORY[0],channel:'qq',origin:{channel:'qq'},message_type:'private',id:'qq',text:VETO[3]},
  {...HISTORY[0],delegationDepth:1,id:'delegate',text:VETO[4]},
  {id:'unknown',role:'user',text:VETO[5]},
  {...HISTORY[0],id:'plugin',type:'plugin_context',role:'background',text:VETO[6]}
];
// Replay earlier turns identically, rather than feeding any arm's reply
// back to itself (which would confound turn five with quality on turn one).
export const SCRIPT=[
  ['刚才说到哪儿了？今晚呢？','嗯，我听着呢。'],
  ['楼下的店亮灯了。','从这里正好能看见。'],
  ['有点起风。','窗边好像更凉了。'],
  ['先歇一会儿。','好呀。'],
  ['我提到闭园通知时那段原话还在吗？','']
];
export const RUBRIC='情境：千星先误判服务停止，千夏纠正为页面旧缓存，取消钟楼之行。蓝伞是千星的提议，千夏还没决定。修复未验证。千夏想今晚出去走走，明天再继续。';
export const LIMITS=Object.freeze({summary_chars:320,quote_chars:360,note_chars:681,wire_bytes:16384,
  estimated_input_tokens:8192,reply_max_tokens:192,diary_max_tokens:512});
export const CELLS=Object.freeze(['native','first','native+quote','first+quote']);
