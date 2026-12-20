'use strict';
// Opt-in only: create a temporary real lobby, then look it up on this same device.
// The native helper must refuse a self-join; this is not a two-peer P2P test.
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { generateRoomCode } = require('../src/server/network');
const { loadEos } = require('../src/main/eosTunnel');

async function check() {
  if (!process.argv.includes('--live')) throw Error('Pass --live to contact Epic');
  const friend = process.argv.includes('--friend-client');
  const dir = friend ? path.resolve(__dirname,`../dist/v${require('../package.json').version}/win-unpacked/resources/eos`) : path.resolve(__dirname,'../vendor/eos');
  const setup = loadEos(dir,friend ? path.join(dir,'unused-profile') : path.join(process.env.APPDATA,'HoldLab'));
  if (!setup) throw Error('Missing EOS components or local profile');
  const roomCode = generateRoomCode();
  const children = [];
  function run(role) {
    return new Promise((resolve,reject) => {
      const child = spawn(setup.exe,[],{cwd:dir,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,HOLDLAB_EOS_DIAGNOSTICS:'1'}});
      children.push(child);
      const seen = new Set();
      createInterface({input:child.stderr}).on('line',line=>{
        if (/^HoldLabEOS diagnostics: category=[a-z_-]+(?: (?:curl|http)=\d{1,3})*$/.test(line) && !seen.has(line)) {
          seen.add(line);
          console.error(role,line);
        }
      });
      const fail = () => reject(Error(`${role}: bridge unavailable`));
      child.on('error',fail);
      child.stdin.on('error',fail);
      const timer = setTimeout(()=>reject(Error(`${role}: startup timeout`)),65000);
      child.once('close',code=>{ clearTimeout(timer); reject(Error(`${role}: exit ${code}`)); });
      createInterface({input:child.stdout}).on('line',line=>{
        let msg;
        try {msg=JSON.parse(line);} catch {return fail();}
        if (msg.type==='ready' && role==='host') { clearTimeout(timer); resolve(); return; }
        if (role==='client' && msg.type==='error' && msg.message==='EOS host and client share one device identity; use a second device') {
          clearTimeout(timer); resolve(); return;
        }
        // Never print raw SDK payloads, room codes, credentials, or device identifiers.
        const stage = /^(EOS [A-Za-z ]{1,45})(?:: (EOS_\w{1,60}))?$/.exec(msg.message || '');
        reject(Error(`${role}: ${stage ? stage[0] : 'unexpected bridge response'}`));
      });
      child.stdin.write(JSON.stringify({type:'start',role,roomCode,config:setup.config})+'\n');
    });
  }
  try {
    await run('host');
    console.log('EOS_LOGIN_AND_PUBLISH_OK');
    await run('client');
    if (children[0].exitCode!==null) throw Error('Host exited during lookup');
    console.log('EOS_LOOKUP_AND_SELF_JOIN_GUARD_OK');
  } finally {
    for (const child of children) {
      child.stdin.end();
      if (child.exitCode===null) setTimeout(()=>{if(child.exitCode===null)child.kill();},3500).unref();
    }
  }
}
check().catch(e=>{console.error(e.message);process.exitCode=1;});
