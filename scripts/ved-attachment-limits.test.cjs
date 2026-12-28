const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {PGlite} = require("@electric-sql/pglite");
const {randomUUID} = require("node:crypto");
const ts = require("typescript");
const read = f=>readFileSync(f,"utf8");
async function check(){
  const db=new PGlite(), actor=randomUUID(), id=randomUUID();
  const max=100*1024*1024;
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint);
      create table storage.objects(bucket_id text,name text,metadata jsonb,created_at timestamptz default now());
      insert into storage.buckets(id) values ('workspace-messenger');`);
    for(const name of ["20261221153000_ved_document_drive","20261228191000_attachment_limits","20261228193000_storage_report"])
      await db.exec(read("supabase/migrations/"+name+".sql"));
    const start=size=>db.query("insert into ved_upload_sessions(id,actor,name,bytes) values ($1,$2,'test.pdf',$3)",[id,actor,size]);
    const finish=user=>db.query("select public.ved_finish_upload($1,$2)",[user,id]);
    await assert.rejects(start(max+1),{code:"23514"});
    await start(max);
    await assert.rejects(finish(randomUUID()),/missing_upload/);
    await db.query("insert into storage.objects(bucket_id,name,metadata) values ('ved-documents',$1,$2)",[id,{size:max-1}]);
    await assert.rejects(finish(actor),/incomplete/);
    await db.query("update storage.objects set metadata=$1",[{size:max}]);
    await finish(actor);await finish(actor);
    const stats=(await db.query("select panda_storage_usage() as usage")).rows[0].usage.stats;
    assert.deepEqual(stats.map(x=>[x.id,x.max_size,x.bytes]),[["ved-documents",max,max],["workspace-messenger",3*max,0]]);
    await db.exec("set role authenticated");
    await assert.rejects(db.query("select panda_storage_usage()"),{code:"42501"});
    await assert.rejects(finish(actor),{code:"42501"});
    const chat={};
    new Function("exports", ts.transpileModule(read("app/messenger/attachment.ts"),
      {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(chat);
    assert.equal(chat.attachmentLimit,3*max);
    await assert.rejects(chat.uploadAttachment({},"x",{size:3*max+1},()=>{}),/300 МБ/);
    await assert.rejects(chat.uploadAttachment({auth:{getSession:async()=>({error:true})}},"x",{size:3*max},()=>{}),/Сессия/);
    console.log("PASS storage limits, VED upload integrity, ownership, idempotency, privacy and messenger boundaries");
  } finally {await db.close()}
}
check().catch(e=>{console.error(e.message);process.exitCode=1});
