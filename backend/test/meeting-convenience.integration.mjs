import assert from 'node:assert/strict';
import { existsSync, unlinkSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

export async function checkMeetingConvenience({db,api,request,expectStatus,check,owner,reader,outsider,a,b,companyMeeting}) {
  const cleanup = [];
  const upload = async (actor, meetingId, name, content, tenantId=a.id) => {
    const form=new FormData();form.append('meetingId',String(meetingId));form.append('file',new Blob([content]),name);
    const response=await fetch(api+'/asr/jobs',{method:'POST',headers:{Authorization:`Bearer ${actor.token}`,'X-Tenant-Id':tenantId},body:form});
    const data=await response.json();
    if(response.ok)cleanup.push(data.id);
    return {status:response.status,body:data};
  };
  try {
    await check('convenience: agenda, copied unfinished tasks and private tenant templates',async()=>{
      const created=expectStatus(await request('/meetings/scheduled',owner,'POST',{title:'会前准备验收',agenda:'议题一：交付',scheduledAt:new Date().toISOString()},a.id),201);
      const updated=expectStatus(await request(`/meetings/${created.id}/agenda`,owner,'PATCH',{agenda:'议题二：验收'},a.id),200);
      assert.equal(updated.agenda,'议题二：验收');
      await db.todo.createMany({data:[{meetingId:created.id,content:'待讨论事项',status:'OPEN'},{meetingId:created.id,content:'已完成不复制',status:'COMPLETED'}]});
      const copy=expectStatus(await request(`/meetings/${created.id}/preparation`,owner,'GET',undefined,a.id),200);
      assert.ok(copy.agenda.includes('待讨论事项'));assert.ok(!copy.agenda.includes('已完成不复制'));
      assert.equal((await db.todo.findFirst({where:{meetingId:created.id,content:'待讨论事项'}})).status,'OPEN');
      expectStatus(await request(`/meetings/${created.id}/preparation`,owner),400);
      expectStatus(await request(`/meetings/${created.id}/preparation`,outsider,'GET',undefined,b.id),404);
      const template=expectStatus(await request('/meeting-templates',owner,'POST',{name:'验收周会',title:copy.title,agenda:copy.agenda,leaderIds:copy.leaderIds,memberIds:copy.memberIds},a.id),201);
      assert.equal(expectStatus(await request('/meeting-templates',owner,'GET',undefined,a.id),200).length,1);
      assert.equal(expectStatus(await request('/meeting-templates',owner),200).length,0);
      assert.equal(expectStatus(await request('/meeting-templates',reader,'GET',undefined,a.id),200).length,0);
      expectStatus(await request(`/meeting-templates/${template.id}`,reader,'DELETE',undefined,a.id),404);
      expectStatus(await request(`/meeting-templates/${template.id}`,outsider,'DELETE',undefined,b.id),404);
      expectStatus(await request(`/meeting-templates/${template.id}`,owner,'DELETE',undefined,a.id),200);
      expectStatus(await request('/meeting-templates/------------------------------------',owner,'DELETE',undefined,a.id),404);
      expectStatus(await request(`/meetings/${companyMeeting.id}/agenda`,reader,'PATCH',{agenda:'越权'},a.id),403);
    });
    await check('convenience: subtitle imports compose in chosen order and reject foreign sources',async()=>{
      const first=expectStatus(await upload(owner,companyMeeting.id,'会议第一段🎙️.srt','1\n00:00:01,000 --> 00:00:02,000\n张三：确认交付'),201);
      assert.equal(first.filename,'会议第一段🎙️.srt');
      const second=expectStatus(await upload(owner,companyMeeting.id,'second.vtt','WEBVTT\n\n00:00:03.000 --> 00:00:04.000\n李四：负责验收'),201);
      assert.equal(first.provider,'text');assert.ok(first.transcript.includes('00:00:01,000'));
      const combined=expectStatus(await request(`/asr/meetings/${companyMeeting.id}/compose`,owner,'POST',{jobIds:[second.id,first.id]},a.id),201);
      assert.ok(combined.content.indexOf('李四')<combined.content.indexOf('张三'));
      expectStatus(await request(`/asr/meetings/${companyMeeting.id}/compose`,reader,'POST',{jobIds:[first.id]},a.id),403);
      expectStatus(await request(`/asr/meetings/${companyMeeting.id}/compose`,outsider,'POST',{jobIds:[first.id]},b.id),404);
      const foreign=await db.meeting.create({data:{title:'另一会议',content:'',ownerId:owner.id,tenantId:a.id}});
      expectStatus(await request(`/asr/meetings/${foreign.id}/compose`,owner,'POST',{jobIds:[first.id]},a.id),404);
      expectStatus(await request(`/asr/meetings/${companyMeeting.id}/compose`,owner,'POST',{jobIds:[first.id,first.id]},a.id),400);
      expectStatus(await upload(reader,companyMeeting.id,'blocked.txt','不能上传'),403);
      expectStatus(await upload(owner,companyMeeting.id,'invalid.docx','invalid zip'),400);
      expectStatus(await upload(owner,companyMeeting.id,'long.txt','字'.repeat(200001)),400);
    });
    await check('convenience: platform status exposes no event payload and sync requires edit/audio access',async()=>{
      const event=await db.platformEvent.create({data:{platform:'tencent',eventType:'recording.completed',externalEventId:'qa-private-status',meetingId:companyMeeting.id,status:'FAILED',error:'private-provider-response',payload:{signedUrl:'secret-url'}}});
      const result=expectStatus(await request(`/platforms/meetings/${companyMeeting.id}/sync`,reader,'GET',undefined,a.id),200);
      assert.equal(result.canSync,false);assert.equal(result.event.id,event.id);
      assert.ok(!JSON.stringify(result).includes('private-provider'));assert.ok(!JSON.stringify(result).includes('secret-url'));
      expectStatus(await request(`/platforms/meetings/${companyMeeting.id}/sync`,reader,'POST',{},a.id),403);
      expectStatus(await request(`/platforms/meetings/${companyMeeting.id}/sync`,outsider,'GET',undefined,b.id),404);
      expectStatus(await request(`/platforms/meetings/${companyMeeting.id}/sync`,owner,'POST',{},a.id),400);
    });
    await check('convenience: multiple real transcripts generate once without replacing audio or confirmed minutes',async()=>{
      const {AsrService}=await import('../dist/asr/asr.service.js');
      const {AiService}=await import('../dist/ai/ai.service.js');
      const previous=process.env.DEEPSEEK_API_KEY, previousAsr=process.env.ASR_PROVIDER;
      process.env.DEEPSEEK_API_KEY='isolated-test-only';process.env.ASR_PROVIDER='mock';
      try {
        const created=expectStatus(await request('/meetings/scheduled',owner,'POST',{title:'分段平台同步验收',scheduledAt:new Date().toISOString()},a.id),201);
        await db.meeting.update({where:{id:created.id},data:{audioUrl:'uploads/qa-preserved-audio.flac'}});
        const one=expectStatus(await upload(owner,created.id,'segment1.txt','张三：周五交付'),201);
        const two=expectStatus(await upload(owner,created.id,'segment2.txt','李四：我来验收'),201);
        const context={id:owner.id,name:owner.name,phone:owner.phone,role:'USER',isActive:true,activeTenantId:a.id,tenantRole:'OWNER',tenantType:'COMPANY',memberships:[{tenantId:a.id,role:'OWNER',type:'COMPANY'}]};
        const ai=new AiService(db);let calls=0;
        ai.client = { chat: { completions: { create: async () => {
          calls++;
          return { choices: [{ message: { content: JSON.stringify({ summary:'两段资料的合并纪要', decisions:[], todos:[] }) } }] };
        } } } };
        const service=new AsrService(db,{record:async()=>{}},ai);
        const attempts=await Promise.all([service.processImportedSources(created.id,[one.id,two.id],context),service.processImportedSources(created.id,[one.id,two.id],context)]);
        assert.equal(attempts[0].id,attempts[1].id);cleanup.push(attempts[0].id);
        let job;
        for(let i=0;i<100;i++){job=await db.asrJob.findUnique({where:{id:attempts[0].id}});if(['SUCCEEDED','FAILED'].includes(job.status))break;await delay(150)}
        assert.equal(job.status,'SUCCEEDED',job.error);assert.equal(calls,1);
        const saved=await db.meeting.findUnique({where:{id:created.id}});
        assert.equal(saved.audioUrl,'uploads/qa-preserved-audio.flac');assert.ok(saved.content.indexOf('张三')<saved.content.indexOf('李四'));
        assert.equal(saved.tenantId,a.id);assert.equal(await db.meetingNotice.count({where:{meetingId:created.id,kind:'minutes-ready'}}),1);
        assert.equal((await service.processImportedSources(created.id,[one.id,two.id],context)).id,job.id);
        await assert.rejects(service.processImportedSources(created.id,[two.id,one.id],context),/已有纪要/);
        assert.equal(calls,1);
      } finally {for(const [key,value] of [['DEEPSEEK_API_KEY',previous],['ASR_PROVIDER',previousAsr]]){if(value===undefined)delete process.env[key];else process.env[key]=value}}
    });
  } finally {
    const rows=await db.asrJob.findMany({where:{id:{in:cleanup}}});
    for(const row of rows)for(const path of [row.storedPath,row.normalizedPath])if(path&&existsSync(path))unlinkSync(path);
  }
}
