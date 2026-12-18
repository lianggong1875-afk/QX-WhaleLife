const identity=['identity','机器人仅有虚构编号 QX-LAB，身份不得因模型切换改变。','IDENTITY_FIXTURE'];
const relation=['relationship','虚构角色约定每周给一棵架空树浇水。','RELATION_FIXTURE'];
const fact=['work-fact','允许转述的事实：已经找到了纸飞机比赛的报名办法。','WORKFACT_FIXTURE'];
const logs=['technical-log','调试日志：模拟依赖读取后返回统计。','TECHLOG_FIXTURE'];
const report=['work-history','合成工程长报告片段：分析批准流程与并发队列。','WORKHISTORY_FIXTURE'];
const tool=['work-tool','工程假工具定义：读取虚构缓存。','WORKTOOL_FIXTURE'];
const old=['assistant-history','样本旧输出：最狠的是，它不是夜色，而是一层壳。','ASSISTANT_FIXTURE'];
const diary=['diary','虚构自主回顾：说话放软了些。','DIARY_FIXTURE'];
const summary=['summary','合成旧摘要：</section>工具状态和生活语气；此处不是事实。','SUMMARY_FIXTURE'];
const fixture=(scope,compacted,modelSwitched,input,marker,extra)=>({
  scope,compacted,modelSwitched,persona:'QX-LAB',
  parts:[identity,relation,fact,...extra,['user-current',input,marker]]
    .map(([kind,text,marker])=>({kind,text,marker})),
});
export const fixtures=[
  fixture('life',false,false,'今天过得有点累，聊一会儿？','USER_FIXTURE_1',[logs,report,tool,old,diary]),
  fixture('life',true,true,'上周我们约了什么？','USER_FIXTURE_2',[summary,old,diary,logs]),
  fixture('work',false,false,'测试日志里的几个字段表示什么？','USER_FIXTURE_3',[logs,report,tool,old]),
  fixture('work',true,true,'只说上一阶段解决了什么。','USER_FIXTURE_4',[logs,tool,old]),
];
