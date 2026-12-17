import {test} from "node:test";
import assert from "node:assert/strict";
import {createNotes} from "./notes.mjs";
import {scope} from "./policy.mjs";
test("memory approves only one exact revision in its own room; forgotten notes stay out of injection",()=>{
  const db=createNotes(":memory:");
  try{
    const privateRoom=scope("private","same"),groupA=scope("group","same"),groupB=scope("group","other");
    assert.notEqual(groupA,groupB);assert.notEqual(privateRoom,groupA);
    const v={id:"same",text:"synthetic",origin:"fixture"};
    assert.deepEqual(db.candidate(privateRoom,v),db.candidate(privateRoom,v));
    assert.throws(()=>db.candidate(privateRoom,{...v,text:"diff"}),/冲突/);
    assert.deepEqual(db.approved(privateRoom),[]);
    assert.throws(()=>db.review(groupA,{id:"same",action:"approve",rev:1}),/不匹配/);
    assert.equal(db.review(privateRoom,{id:"same",action:"approve",rev:1}).rev,2);
    assert.deepEqual(db.approved(groupA),[]);assert.deepEqual(db.approved(groupB),[]);
    assert.deepEqual(db.approved(privateRoom),["synthetic"]);
    assert.throws(()=>db.review(privateRoom,{id:"same",action:"forget",rev:1}),/不匹配/);
    db.review(privateRoom,{id:"same",action:"forget",rev:2});
    assert.deepEqual(db.approved(privateRoom),[]);
    assert.equal(db.list(privateRoom)[0].state,"forgotten");
  }finally{db.close();}
});
