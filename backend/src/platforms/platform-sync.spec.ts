import { createCipheriv } from 'node:crypto';
import { TencentPlatformProvider } from './providers/tencent.provider';
import { decodeTencentWebhook, normalizeTencentEvents } from './tencent-webhook-payload';
import { TencentTicketService } from './tencent-ticket.service';
import { assertTencentDownloadUrl } from './platform-download';
import { PlatformSyncService } from './platform-sync.service';
import { PlatformEventService } from './platform-event.service';

describe('Tencent protocol and source safety', () => {
  it('maps meeting_info_list, meeting_code and Unix-second scheduling', async () => {
    const provider = new TencentPlatformProvider({} as any) as any;
    provider.request = jest.fn(async () => ({ meeting_info_list: [{ meeting_id:'m1', meeting_code:'123456789', join_url:'https://meeting.tencent.com/test' }] }));
    const startAt = new Date('2026-12-03T02:00:00Z'), endAt = new Date(startAt.getTime()+3600000);
    const result = await provider.createMeeting({ title:'评审', startAt, endAt });
    expect(result).toMatchObject({ externalId:'m1', code:'123456789', startAt });
    expect(provider.request.mock.calls[0][2]).toMatchObject({ start_time:String(startAt.getTime()/1000), end_time:String(endAt.getTime()/1000) });
  });
  it('reads every page, filters other meetings and preserves chronological segment order', async () => {
    const provider = new TencentPlatformProvider({} as any) as any;
    provider.request = jest.fn().mockResolvedValueOnce({ total_page:2, record_meetings:[{meeting_id:'m',state:3,record_files:[{record_file_id:'later', record_start_time:2000, record_size:9}]},{meeting_id:'other',state:3,record_files:[{record_file_id:'secret'}]}] })
      .mockResolvedValueOnce({ total_page:2, record_meetings:[{meeting_id:'m',state:3,record_files:[{record_file_id:'first', record_start_time:1000,record_size:5}]}] });
    const result = await provider.listRecordings('m',new Date('2026-12-01'));
    expect(result.map((row:any)=>row.externalId)).toEqual(['first','later']);
    expect(provider.request.mock.calls[1][1]).toContain('page=2');
    expect(provider.request.mock.calls[0][1]).toContain('start_time=');
  });
  it('chooses original transcripts and audio fallback without treating AI summaries as speech', async () => {
    const provider = new TencentPlatformProvider({ get:async()=> 'ticket' } as any) as any;
    provider.request = jest.fn(async()=>({ meeting_id:'m',record_file_id:'r',meeting_summary:[{file_type:'txt',download_address:'https://a.myqcloud.com/source'}],ai_minutes:[{file_type:'txt',download_address:'wrong'}], audio_address:'https://a.myqcloud.com/audio',audio_address_file_type:'m4a' }));
    expect(await provider.getRecording('m',{externalId:'r',downloadUrl:'',size:1})).toMatchObject({transcriptUrl:'https://a.myqcloud.com/source',downloadUrl:'https://a.myqcloud.com/audio',format:'m4a'});
    await expect(provider.getRecording('other',{externalId:'r'})).rejects.toThrow('不属于');
  });
  it('decrypts AES callbacks, normalizes every meeting_info entry and rejects a wrong key', () => {
    const key = Buffer.alloc(32,7), value = JSON.stringify({event:'recording.completed',payload:[{meeting_info:{meeting_id:'one'}},{meeting_info:{meeting_id:'two'}}]});
    const cipher = createCipheriv('aes-256-cbc',key,key.subarray(0,16));
    const encoded = Buffer.concat([cipher.update(value),cipher.final()]).toString('base64');
    const result = JSON.parse(decodeTencentWebhook(encoded,key.toString('base64').replace(/=$/,'')));
    expect(normalizeTencentEvents(result).map(item=>item.payload.meeting_id)).toEqual(['one','two']);
    expect(()=>decodeTencentWebhook(encoded,Buffer.alloc(32,8).toString('base64'))).toThrow();
  });
  it('refuses arbitrary, credential-bearing, insecure and lookalike download hosts', () => {
    expect(assertTencentDownloadUrl('https://bucket.cos.ap-guangzhou.myqcloud.com/a?sign=private').hostname).toContain('myqcloud.com');
    for (const value of ['http://a.myqcloud.com/x','https://127.0.0.1/x','https://a.myqcloud.com.attacker.test/x','https://a.myqcloud.com:3000/x','https://user:password@a.qq.com/x']) expect(()=>assertTencentDownloadUrl(value)).toThrow();
  });
  it('refreshes one short-lived ticket for concurrent consumers and ignores expired credentials', async () => {
    const old = process.env.TENCENT_MEETING_STS_TOKEN; delete process.env.TENCENT_MEETING_STS_TOKEN;
    const tickets = new TencentTicketService();
    const request = jest.fn(async()=>{ tickets.receive({sts_token:'fresh',expire_ts:Math.floor(Date.now()/1000)+3600}); });
    try {
      tickets.receive({sts_token:'expired',expire_ts:1});
      expect(await Promise.all([tickets.get(request),tickets.get(request)])).toEqual(['fresh','fresh']);
      expect(request).toHaveBeenCalledTimes(1);
    } finally { if(old!==undefined) process.env.TENCENT_MEETING_STS_TOKEN=old; }
  });
});

describe('platform import coordination', () => {
  it('reuses all imported segments without downloading twice and assembles them in order', async () => {
    const rows = [{id:1,sizeBytes:10,status:'SUCCEEDED'},{id:2,sizeBytes:20,status:'SUCCEEDED'}];
    const db:any = { asrJob:{findUnique:jest.fn().mockResolvedValueOnce(rows[0]).mockResolvedValueOnce(rows[1]),findMany:jest.fn(async({where})=>where.id.in.map((id:number)=>({id,status:'SUCCEEDED'})))} };
    const asr:any = { processImportedSources:jest.fn(async()=>({id:3})) };
    const platform:any = { listRecordings:jest.fn(async()=>[{externalId:'a'},{externalId:'b'}]),getRecording:jest.fn() };
    const service:any = new PlatformSyncService(db,asr,platform);
    service.actor = jest.fn(async()=>({id:8})); service.assertAvailable = jest.fn(async()=>({externalId:'m',createdAt:new Date()}));
    await Promise.all([service.sync(10),service.sync(10)]);
    expect(platform.listRecordings).toHaveBeenCalledTimes(1); expect(platform.getRecording).not.toHaveBeenCalled();
    expect(asr.processImportedSources).toHaveBeenCalledWith(10,[1,2],{id:8});
  });
  it('claims an event once and never associates an external id outside the bound tenant/provider', async () => {
    let claimed = false;
    const db:any = { platformEvent:{updateMany:jest.fn(async()=>{if(claimed)return{count:0};claimed=true;return{count:1}}),findUniqueOrThrow:jest.fn(async()=>({platform:'tencent',eventType:'recording.completed',payload:{meeting_id:'m'}})),update:jest.fn()},meeting:{findFirst:jest.fn(async()=>({id:4}))} };
    const syncer:any = {sync:jest.fn()};
    const before = process.env.TENCENT_MEETING_TENANT_ID; process.env.TENCENT_MEETING_TENANT_ID='tenant-a';
    try {
      const service = new PlatformEventService(db,syncer,{} as any);
      await Promise.all([service.process(1),service.process(1)]);
      expect(syncer.sync).toHaveBeenCalledTimes(1);
      expect(db.meeting.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({tenantId:'tenant-a',sourcePlatform:'tencent',externalId:'m'})}));
    } finally { if(before===undefined)delete process.env.TENCENT_MEETING_TENANT_ID;else process.env.TENCENT_MEETING_TENANT_ID=before; }
  });
});
