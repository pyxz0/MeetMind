import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { VideoService } = require('../dist/video/video.service.js');

export async function checkVideo({db, request, expectStatus, check, owner, reader, outsider, a}) {
  const meeting = await db.meeting.create({data:{title:'视频会议隔离验收',content:'',ownerId:owner.id,tenantId:a.id,leaders:{create:{userId:owner.id}}}});
  const context = {...owner,activeTenantId:a.id,memberships:[{tenantId:a.id,role:'OWNER',type:'COMPANY'}]};
  const memberContext = {...reader,activeTenantId:a.id,memberships:[{tenantId:a.id,role:'MEMBER',type:'COMPANY'}]};
  const removed=[];
  const provider = {ready:true,ticket(roomId,userId){return {roomId,userId,sdkAppId:1,userSig:'fixture',privateMapKey:'fixture'}},async removeUser(roomId,userId){removed.push({roomId,userId})}};
  const service = new VideoService(db,provider);
  try {
    await check('video: disabled service denies entry and exposes no credentials',async()=>{
      const state=expectStatus(await request(`/meetings/${meeting.id}/video/status`,owner),200);
      assert.equal(state.eligible,true);assert.equal(state.ready,false);assert.equal('userSig' in state,false);
      expectStatus(await request(`/meetings/${meeting.id}/video/join`,owner,'POST'),503);
      expectStatus(await request(`/meetings/${meeting.id}/video/status`,outsider),404);
      await db.meetingShare.create({data:{meetingId:meeting.id,userId:reader.id,permission:'READ',grantedById:owner.id}});
      assert.equal(expectStatus(await request(`/meetings/${meeting.id}/video/status`,reader),200).eligible,false);
      expectStatus(await request(`/meetings/${meeting.id}/video/join`,reader,'POST'),404);
    });
    await check('video: concurrent joins reserve one seat and session access is scoped',async()=>{
      const joined=await Promise.allSettled([service.join(meeting.id,context),service.join(meeting.id,context)]);
      assert.equal(joined.filter(r=>r.status==='fulfilled').length,1);
      const ticket=joined.find(r=>r.status==='fulfilled').value;
      await assert.rejects(service.heartbeat(meeting.id,ticket.sessionId,memberContext));
      await assert.rejects(service.heartbeat(meeting.id+10000,ticket.sessionId,context));
      await assert.rejects(service.join(meeting.id,{...context,impersonatedBy:outsider.id}));
      assert.equal((await service.heartbeat(meeting.id,ticket.sessionId,context)).participants.length,1);
      await service.leave(meeting.id,ticket.sessionId,context);
      await assert.rejects(service.heartbeat(meeting.id,ticket.sessionId,context));
    });
    await check('video: removing participation disconnects media and survives service recreation',async()=>{
      await db.meetingMember.create({data:{meetingId:meeting.id,userId:reader.id}});
      const ticket=await service.join(meeting.id,memberContext);
      await db.meetingMember.delete({where:{meetingId_userId:{meetingId:meeting.id,userId:reader.id}}});
      await assert.rejects(service.heartbeat(meeting.id,ticket.sessionId,memberContext));
      const restarted=new VideoService(db,provider);await restarted.sweep();
      assert.ok(removed.some(r=>r.userId===ticket.userId));
      assert.ok((await db.videoSession.findUnique({where:{id:ticket.sessionId}})).endRequestedAt);
      assert.equal((await db.videoSession.findUnique({where:{id:ticket.sessionId}})).endedAt,null);
    });
    await check('video: deleting the meeting preserves revocation work until cloud cleanup',async()=>{
      const ticket=await service.join(meeting.id,context);
      await db.meeting.delete({where:{id:meeting.id}});
      await db.videoSession.updateMany({where:{meetingId:meeting.id},data:{ticketExpiresAt:new Date(Date.now()-20000)}});
      await service.sweep();assert.ok(removed.some(r=>r.userId===ticket.userId));
      assert.equal(await db.videoSession.count({where:{meetingId:meeting.id,endedAt:null}}),0);
    });
  }finally{
    await db.videoSession.deleteMany({where:{meetingId:meeting.id}});
    await db.meeting.deleteMany({where:{id:meeting.id}});
  }
}
