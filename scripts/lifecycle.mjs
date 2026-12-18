import fs from 'node:fs'
import assert from 'node:assert/strict'
import net from 'node:net'
import {randomUUID} from 'node:crypto'
import {store,item,add,verified} from './store.mjs'
import {boot,save,stopped} from './engine.mjs'
import {upload,download} from './workspace.mjs'
import {doctor,acquire,hash,guard,cmd} from './common.mjs'
const [p,name,baseName]=process.argv.slice(2)
const socket='/private/tmp/sl-'+randomUUID()+'.sock',idle=1800000
let db,r,release,vm,pid,server,timer,preview,until,last,busy=false,closing=false,registered=false
function update(fields){
  return db.change(s=>Object.assign(item(s,name),fields,{updated:new Date()}))
}
function clients(){
  const clients=vm.sessionIpc?.clients
  assert(clients instanceof Set,'Unable to inspect pinned IPC clients')
  return clients.size
}
async function revoke(){
  await preview?.close();preview=null;until=0
}
async function finish(reason){
  assert(!clients(),'CLI still connected')
  closing=true;clearInterval(timer)
  const it=update({state:'saving',pending:'environments/'+randomUUID()+'.qcow2'})
  await revoke()
  const dest=db.dir+'/'+it.pending
  await save(r,vm,dest)
  const digest=hash(dest)
  const history=it.history||[]
  if(it.disk)history.push({disk:it.disk,hash:it.hash})
  const result=update({history,state:'stopped',disk:it.pending,hash:digest,working:null,pending:null,session:null,socket:null,runner:null,reason})
  db.log(result)
  server.close()
  release()
  return result
}
async function fail(e){
  closing=true;clearInterval(timer)
  server?.close()
  try{
    await revoke();await vm?.close();stopped(pid)
    if(registered)update({state:'recovery',error:e.message})
    release?.()
  }catch{}
  if(process.connected)process.send({error:e.message})
  process.exitCode=1
}
async function handle({op,id,args}){
  assert(!busy&&!closing,'Busy or saving')
  assert(vm.id===id && item(db.load(),name).session===id,'Invalid session')
  busy=true
  try{
    if(op==='stop')return await finish('requested')
    if(op==='session')return {session:vm.id,cli:r.cli}
    if(op==='import')return await upload(vm,...args)
    if(op==='export')return await download(vm,db,args[0])
    if(op==='revoke'){await revoke();return {revoked:true}}
    if(op==='preview'||op==='extend'){
      if(op==='preview'){
        const port=Number(args[0])
        assert(Number.isInteger(port)&&port>0&&port<=65535)
        assert(!preview,'Revoke existing preview first')
        vm.setIngressRoutes([{prefix:'/',port,stripPrefix:true}])
        preview=await vm.enableIngress({listenHost:'127.0.0.1',allowWebSockets:false,hooks:{isAllowed:info=>info.route.port===port&&info.clientIp==='127.0.0.1'}})
      }
      assert(preview,'No preview')
      until=Math.max(Date.now(),until||0)+idle
      return {url:preview.url,expires:new Date(until)}
    }
    throw Error('Unknown action')
  }finally{last=Date.now();busy=false}
}
async function start(){
  process.umask(0o077)
  r=doctor();db=store(p);release=acquire()
  const working='environments/'+randomUUID()+'.qcow2'
  let base
  db.change(s=>{
    let it=s.items.find(x=>x.name===name)
    if(it){
      assert(!baseName&&it.kind==='environment'&&it.state==='stopped','Cannot start in this state')
      base=verified(db,it)
    }else{
      it=add(s,name)
      if(baseName){
        const snap=item(s,baseName)
        assert(snap.kind==='snapshot')
        base=verified(db,snap);it.base=snap.id
      }
    }
    Object.assign(it,{working,state:'starting',manager:process.pid,socket})
  })
  registered=true
  vm=await boot(r,db.dir+'/'+working,base);pid=vm.getHostPid()
  clients()
  server=net.createServer(conn=>{
    let line=''
    conn.setEncoding('utf8')
    conn.on('error',()=>{})
    conn.on('data',function receive(b){
      line+=b
      if(!line.includes('\n'))return
      conn.off('data',receive)
      Promise.resolve().then(()=>handle(JSON.parse(line))).then(data=>conn.end(JSON.stringify(data))).catch(e=>{
        conn.end(JSON.stringify({error:e.message}))
        if(closing)fail(e)
      })
    })
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(socket,resolve))
  const it=update({state:'running',session:vm.id,runner:pid})
  db.log(it)
  last=Date.now()
  timer=setInterval(async()=>{
    if(busy||closing)return
    try{
      if(clients())last=Date.now()
      if(preview&&Date.now()>=until)await revoke()
      if(!preview&&Date.now()-last>=idle)await finish('idle')
    }catch(e){await fail(e)}
  },1000)
  process.send({...it,cli:r.cli})
}
start().catch(fail)
