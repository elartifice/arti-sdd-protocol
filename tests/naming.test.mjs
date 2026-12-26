import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {repo,seedTicket,commitPlanning} from './harness.mjs';
import {acquireClaim} from '../.agents/skills/arti-sdd-protocol/scripts/claim.mjs';
import {nameTicket} from '../.agents/skills/arti-sdd-protocol/scripts/naming.mjs';
import {repoInfo,writeJson} from '../.agents/skills/arti-sdd-protocol/scripts/lib.mjs';
test('naming binds the actual native chat, verifies metadata readback, and cannot mark unfinished work complete',async t=>{
 const dir=repo(t);seedTicket(dir);const file=path.join(dir,'arti_sdd/tickets/T001.md');fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('title:', 'milestone: "M1"\ntitle:'));commitPlanning(dir);acquireClaim(dir,'T001','owner');
 const calls=[];let title='';const rpc=async(_repo,method,params)=>{calls.push(method);if(method==='thread/name/set'){title=params.name;return {};}return {thread:{id:'native',cwd:dir,name:title}};};
 const opts={host:'codex',nativeSession:'native',event:'claim',env:{CODEX_THREAD_ID:'native',ARTI_SESSION_ID:'owner'},rpc};
 assert.equal((await nameTicket(dir,'T001',opts)).status,'verified');assert.deepEqual(calls,['thread/read','thread/name/set','thread/read']);
 assert.ok(!title.startsWith('✅'));await assert.rejects(nameTicket(dir,'T001',{...opts,event:'land'}));
 await assert.rejects(nameTicket(dir,'T001',{...opts,nativeSession:'foreign'}),/identity/);
 const failed=await nameTicket(dir,'T001',{...opts,rpc:async()=>{throw Error('API unavailable');}});assert.equal(failed.status,'failed');assert.equal(failed.manual_user_task,false);
});
test('T3 Code naming checks repo ownership, verifies readback, marks done after closeout, and fails safely without leaking auth',async t=>{
 const dir=repo(t),other=repo(t);seedTicket(dir);const file=path.join(dir,'arti_sdd/tickets/T001.md');fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('title:','milestone: "M1"\ntitle:'));commitPlanning(dir);acquireClaim(dir,'T001','owner');
 const tid='mcp:launch:t3-thread-1';
 const bridgeEnv={T3CODE_THREAD_ID:tid,ARTI_SESSION_ID:'owner',T3_ACP_MCP_NODE:process.execPath,T3_ACP_MCP_ENDPOINT:'http://127.0.0.1:1',T3_ACP_MCP_AUTHORIZATION:'secret-token-value'};
 const makeSpawn=(threadState)=>{const seen=[];return {seen,spawnImpl:(bin,argv,opts)=>{assert.equal(bin,process.execPath);assert.equal(opts.env.ELECTRON_RUN_AS_NODE,'1');assert.equal(argv[0],'acp-mcp-call');const tool=argv[1],payload=JSON.parse(argv[2]);seen.push({tool,payload});if(tool==='t3_thread_read')return {status:0,stdout:JSON.stringify({structuredContent:{thread:{...threadState}}})};if(tool==='t3_project_read')return {status:0,stdout:JSON.stringify({structuredContent:{workspaceRoot:threadState.projectRoot}})};if(tool==='t3_thread_update'){threadState.title=payload.title;return {status:0,stdout:JSON.stringify({structuredContent:{ok:true}})};}return {status:1,stderr:'secret-token-value'};}};};
 // 1. Claim succeeds via worktreePath ownership check (colon-containing T3 thread ID)
 const stateWt={threadId:tid,title:'Initial',worktreePath:dir};const s1=makeSpawn(stateWt);
 const rClaim=await nameTicket(dir,'T001',{host:'t3',nativeSession:tid,event:'claim',env:bridgeEnv,spawnImpl:s1.spawnImpl});
 assert.equal(rClaim.status,'verified');assert.equal(rClaim.route,'t3-code-acp-mcp-call');assert.ok(!rClaim.observed_title.startsWith('✅'));
 assert.equal(rClaim.native_session,tid);
 assert.equal(fs.existsSync(path.join(repoInfo(dir).state,'naming','mcp_launch_t3-thread-1-T001-1-claim.json')),true);
 assert.deepEqual(s1.seen.map(c=>c.tool),['t3_thread_read','t3_thread_update','t3_thread_read']);
 // 2. Project ownership fallback via t3_project_read succeeds when worktreePath is absent
 const stateProj={threadId:tid,title:'Initial',projectId:'proj-1',projectRoot:dir};const s2=makeSpawn(stateProj);
 const rProj=await nameTicket(dir,'T001',{host:'t3',nativeSession:tid,event:'claim',env:bridgeEnv,spawnImpl:s2.spawnImpl});
 assert.equal(rProj.status,'verified');assert.deepEqual(s2.seen.map(c=>c.tool),['t3_thread_read','t3_project_read','t3_thread_update','t3_thread_read']);
 // 3. Foreign repo rejected
 const stateForeign={threadId:tid,title:'Initial',worktreePath:other};const s3=makeSpawn(stateForeign);
 const rForeign=await nameTicket(dir,'T001',{host:'t3',nativeSession:tid,event:'claim',env:bridgeEnv,spawnImpl:s3.spawnImpl});
 assert.equal(rForeign.status,'failed');assert.match(rForeign.reason,/another repository/);assert.equal(rForeign.manual_user_task,false);
 // 4. Missing bridge / relative binary / failed spawn fail cleanly without leaking auth
 const rMissing=await nameTicket(dir,'T001',{host:'t3',nativeSession:tid,event:'claim',env:{T3CODE_THREAD_ID:tid,ARTI_SESSION_ID:'owner'}});
 assert.equal(rMissing.status,'failed');assert.equal(rMissing.manual_user_task,false);
 const rRel=await nameTicket(dir,'T001',{host:'t3',nativeSession:tid,event:'claim',env:{...bridgeEnv,T3_ACP_MCP_NODE:'node'}});
 assert.equal(rRel.status,'failed');assert.match(rRel.reason,/Invalid T3 Code ACP MCP bridge executable/);
 const rErr=await nameTicket(dir,'T001',{host:'t3',nativeSession:tid,event:'claim',env:bridgeEnv,spawnImpl:()=>({status:1,stdout:'',stderr:'secret-token-value'})});
 assert.equal(rErr.status,'failed');assert.equal(JSON.stringify(rErr).includes('secret-token-value'),false);
 // 5. Mismatched T3CODE_THREAD_ID rejected
 await assert.rejects(nameTicket(dir,'T001',{host:'t3',nativeSession:'foreign',event:'claim',env:bridgeEnv,spawnImpl:s1.spawnImpl}),/identity/);
 // 6. Land rejected before closeout; succeeds with single leading checkmark after verified closeout
 await assert.rejects(nameTicket(dir,'T001',{host:'t3',nativeSession:tid,event:'land',env:bridgeEnv,spawnImpl:s1.spawnImpl}));
 fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace(/status:\s*"?(?:open|active)"?/,'status: "done"'));commitPlanning(dir);
 writeJson(path.join(repoInfo(dir).state,'closeout/T001.json'),{status:'done',generation:1},0o600);
 const rLand=await nameTicket(dir,'T001',{host:'t3',nativeSession:tid,event:'land',env:bridgeEnv,spawnImpl:makeSpawn({threadId:tid,title:'Old',worktreePath:dir}).spawnImpl});
 assert.equal(rLand.status,'verified');assert.ok(rLand.observed_title.startsWith('✅ '));assert.ok(!rLand.observed_title.startsWith('✅ ✅'));
});
