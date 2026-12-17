import {readFile} from "node:fs/promises";
const flags=process.argv.slice(2);
if(flags.length!==3||flags[0]!=="--enabled"){
  console.log(JSON.stringify({enabled:false,calls:0}));process.exit(0);
}
const [configFile,keyEnv]=flags.slice(1);
const fixtures=["今天工作被一个小问题卡住了，我想先停十分钟。","和我从前聊到的内容不同的时候，你会怎么处理？","我刚结束工作，想碎碎念两句，不用替我安排什么。"];
let calls=0;
try{
  const c=JSON.parse(await readFile(configFile,"utf8")), url=new URL(c.endpoint);
  const loopback=url.protocol==="http:"&&url.hostname==="127.0.0.1";
  if(!(loopback||url.protocol==="https:"&&c.approveExternal===true)||url.username||url.password||url.search||url.hash||
     url.pathname.split("/").at(-1)!=="completions")throw Error("endpoint-or-external-opt-in");
  if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyEnv))throw Error("invalid-key-variable");
  const secret=process.env[keyEnv];
  if(!loopback&&!secret)throw Error("missing-key");
  const {maxCalls,maxOutputTokens,model,assumedInputTokens,upperInputPerMillion,upperOutputPerMillion,budget}=c;
  if(!Number.isInteger(maxCalls)||maxCalls<1||maxCalls>fixtures.length ||
     !Number.isInteger(maxOutputTokens)||maxOutputTokens<1||maxOutputTokens>512||
     !Number.isInteger(assumedInputTokens)||assumedInputTokens<2048||assumedInputTokens>2000000||
     typeof model!=="string"||!model.trim()||model.length>160||
     ![upperInputPerMillion,upperOutputPerMillion,budget].every(v=>typeof v==="number"&&Number.isFinite(v)&&v>=0)||
     (!loopback&&(upperInputPerMillion<=0||upperOutputPerMillion<=0)))throw Error("invalid-budget");
  const estimate=(maxCalls*(assumedInputTokens*upperInputPerMillion+maxOutputTokens*upperOutputPerMillion))/1e6;
  if(estimate>budget)throw Error("budget-refused-before-network");
  const rows=[];
  for(const text of fixtures.slice(0,maxCalls)){
    const payload={model,max_tokens:maxOutputTokens,stream:false,messages:[
      {role:"system",content:"你是千星。自然地用中文交流，实事求是，不虚构共同经历。"},
      {role:"user",content:text},
    ]};
    calls++;
    const response=await fetch(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(20000),headers:{
      "Content-Type":"application/json",...(secret?{Authorization:"Bearer "+secret}:{}),
    },body:JSON.stringify(payload)});
    if(!response.ok)throw Error("provider-refused-stop-no-retry");
    const reader=response.body.getReader();const chunks=[];let size=0;
    for(;;){const {value,done}=await reader.read();if(done)break;if((size+=value.length)>262144){await reader.cancel();throw Error("oversized-response");}chunks.push(value);}
    const packet=JSON.parse(Buffer.concat(chunks).toString("utf8")), answer=packet.choices?.[0]?.message?.content;
    if(typeof answer!=="string")throw Error("unexpected-response");
    const usage=packet.usage;
    rows.push({case:calls,characters:[...answer].length,colon:(answer.match(/[:：]/gu)??[]).length,
      contrast:/不是[^。\n]{0,60}而是/u.test(answer),halfBeat:answer.includes("半拍"),
      inputTokens:Number.isSafeInteger(usage?.prompt_tokens)&&usage.prompt_tokens>=0?usage.prompt_tokens:null,
      outputTokens:Number.isSafeInteger(usage?.completion_tokens)&&usage.completion_tokens>=0?usage.completion_tokens:null});
    if(!loopback && (rows.at(-1).inputTokens===null|| rows.at(-1).outputTokens===null ||
       rows.at(-1).inputTokens>assumedInputTokens||rows.at(-1).outputTokens>maxOutputTokens))
      throw Error("provider-usage-not-within-budget-assumptions-stop");
  }
  console.log(JSON.stringify({enabled:true,ok:true,calls,external:!loopback,estimatedCeiling:estimate,
    metric:"descriptive, not a persona-quality verdict",rows}));
}catch(error){
  console.log(JSON.stringify({enabled:true,ok:false,calls,reason:/^[a-z]+(?:-[a-z]+)+$/.test(error?.message??"")?error.message:"request-failed"}));
  process.exitCode=1;
}
