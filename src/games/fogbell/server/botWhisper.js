'use strict';

const {roles}=require('../brewing');
const cluePatterns=Object.freeze({
  washerwoman:/^\d+号和\d+号之中有一位|^未看到合适的镇民线索/u,
  librarian:/^\d+号和\d+号之中有一位|^没有外来者/u,
  investigator:/^\d+号和\d+号之中有一位/u,
  chef:/^相邻邪恶座位对数：/u,
  empath:/^相邻活人中的邪恶数：/u,
  fortune_teller:/^\d+号与\d+号中(?:没有|有)恶魔/u,
  undertaker:/^因处决死亡的\d+号是/u,
  ravenkeeper:/^\d+号是/u
});
const phases={waiting:'还没开局，开局后我们再交换线索。',night:'夜间暂时没有新的公开结果，等天亮再对一下。',
  day:'先对一下昨晚的线索和公开发言，再考虑提名。',vote:'先把这轮提名的理由说清楚，我再决定要不要赞成。',finished:'这局结束了，可以看公开身份复盘。'};
function shareableClue(view){
  const pattern=view.team==='light'&&cluePatterns[view.role];
  return pattern?[...view.notes].reverse().find(note=>pattern.test(note.text)):undefined;
}
// This policy gets a whitelisted per-bot view, not the table or its RNG.
function reply({text,previous='',sender,seat,view}){
  const line=text.toLowerCase(),name=i=>`${i+1}号`;
  const subject=/([1-9])\s*(?:号|座)/u.exec(line);
  const target=subject?Number(subject[1])-1:null;
  const follow=/^(?:嗯|然后呢|为什么|怎么说|还有呢|确定吗|真的吗|继续)[？?！!。\s]*$/u.test(line);
  const question=follow?previous:line;
  const clue=shareableClue(view);
  let out;
  if(view.phase==='finished'||view.phase==='waiting')out=phases[view.phase];
  else if(/你.*(?:什么|啥).*?(?:身份|角色)|(?:身份|角色|你是|你什么|跳什么|阵营)/u.test(question)&&target===null){
    out=follow?'身份说法不等于坐实，可以拿公开发言互相印证。':view.team==='light'&&Object.hasOwn(roles,view.role)
      ?`我认的是${roles[view.role].name}。${clue?'可以聊聊我拿到的线索。':'我的身份先供你参考。'}`
      :'我先不报身份。你可以问我怎么看当前的提名。';
  }else if(/查|线索|信息|昨晚|昨夜|首夜|结果|知道什么/u.test(question)){
    out=clue?(follow?'先把这条和别人的说法对一对：':'我能分享这条：')+clue.text:
      target!==null?`我没有可以确认${name(target)}身份的线索，别只凭这一点定人。`:
        '我没有能确认谁身份的新线索。可以先聊聊今天谁的说法有矛盾。';
  }else if(/投|怀疑|提名|处决|怎么打|怎么看/u.test(question)||target!==null){
    if(target!==null&&!view.occupied.includes(target))out=`${name(target)}现在不是在场玩家。`;
    else if(target!==null&&view.alive[target]===false)out=`${name(target)}已经死亡。先说说你对这个座位的判断依据吧。`;
    else if(view.ballot&&(!subject||target===view.ballot.nominee))out=`这轮在表决${name(view.ballot.nominee)}，要${view.ballot.threshold}票。你觉得提名理由站得住吗？`;
    else if(target!==null)out=target===seat?'我可以回答你对我说法的疑问，但不建议仅凭私聊就下结论。':
      `${name(target)}还活着。你听到了什么线索，还是觉得发言有矛盾？`;
    else if(view.standings.length){const high=[...view.standings].sort((a,b)=>b.votes-a.votes)[0];
      out=`目前${name(high.nominee)}有${high.votes}票，门槛是${high.threshold}票。票数不是身份实锤。`;}
    else out=phases[view.phase];
  }else if(/^(?:你好|嗨|哈喽|在吗|hi|hello)[！!。？?\s]*$/u.test(line))out=`${name(sender)}，我在。想交换线索，还是聊聊今天要提名谁？`;
  else if(view.alive[seat]===false)out='我已经死亡，不能主动提名。可以帮你对一下已知线索和公开票数。';
  else out=phases[view.phase]??'我们可以聊角色、昨夜线索，或你想提名的座位。';
  return out.slice(0,120);
}
module.exports={reply};
