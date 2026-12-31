// Real dump and restore on an isolated loopback cluster with a temporary password.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'

const host = '127.0.0.1'
const listener = createServer()
await new Promise((ok, fail) => listener.once('error',fail).listen(0,host,ok))
const {port} = listener.address()
await new Promise(ok => listener.close(ok))
const base = join(process.env.ProgramFiles || 'C:\\Program Files','PostgreSQL')
const bin = process.env.PG_BIN || (process.platform==='win32' && existsSync(base)
  ? join(base,readdirSync(base).filter(v=>/^\d+$/.test(v)).sort((a,b)=>Number(b)-Number(a))[0],'bin') : '')
const dir = mkdtempSync(join(tmpdir(),'bf-backup-test-'))
const data = join(dir,'data')
const backups = join(dir,'local backups')
const password = randomBytes(20).toString('hex')+'!?&*'
const config = {host,port,user:'tester',password,database:'branchflow_test',ssl:false,connectionTimeoutMillis:5000}
const env = {...process.env,PG_BIN:bin,BRANCHFLOW_PGDATA:data,BRANCHFLOW_BACKUP_DIR:backups,
  DATABASE_URL:'postgresql://tester:'+encodeURIComponent(password)+'@'+host+':'+port+'/branchflow_test'}
const run = (name,args) => {
  console.log(name,args.includes('stop')?'stop':'')
  const output = spawnSync(bin ? join(bin,name) : name,args,{encoding:'utf8',windowsHide:true,timeout:35000,
    stdio:name==='pg_ctl'?'ignore':'pipe'})
  if (output.error) throw output.error
  if (output.status && name==='pg_ctl') {
    const log = join(dir,'test.log')
    if (existsSync(log)) console.error(readFileSync(log,'utf8').slice(-1300))
  }
  assert.equal(output.status,0,output.stderr || output.stdout)
}
function command(args, success=true, options={}) {
  console.log('Testing',args[0])
  const result = spawnSync(process.execPath,['scripts/backups.mjs',...args],
    {env:{...env,...options},windowsHide:true,encoding:'utf8',timeout:90000})
  if (result.error) throw result.error
  const message = result.stdout+result.stderr
  assert(!message.includes(password) && !message.includes(encodeURIComponent(password)))
  assert.equal(result.status,success?0:1,message)
  return message
}

const source = new pg.Client(config)
let started = false
let copy
try {
  const pwfile = join(dir,'initpw')
  writeFileSync(pwfile,password+'\n',{mode:0o600})
  run('initdb',['-D',data,'--locale=C','--encoding=UTF8','--no-sync','--auth=scram-sha-256','-U','tester','--pwfile='+pwfile])
  unlinkSync(pwfile)
  run('pg_ctl',['-D',data,'-l',join(dir,'test.log'),'-o','-h '+host+' -p '+port+' -F','-t','15','-w','start'])
  started = true
  const maintenance = new pg.Client({...config,database:'postgres'})
  try {
    await maintenance.connect()
    await maintenance.query('CREATE DATABASE branchflow_test')
  } finally { await maintenance.end() }
  await source.connect()
  console.log('Migrating the temporary cluster')
  const migrations = join('prisma','migrations')
  for (const folder of readdirSync(migrations,{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>d.name).sort()) {
    await source.query(readFileSync(join(migrations,folder,'migration.sql'),'utf8'))
  }
  await source.query("CREATE TABLE _prisma_migrations (id text PRIMARY KEY); INSERT INTO _prisma_migrations VALUES ('local-test')")
  await source.query(`INSERT INTO "Branch" (code,name) VALUES ('DAM','دمشق');
    INSERT INTO "Employee" ("branchId",email,name,"passwordHash") VALUES(1,'ops@example.com','Test','sample');
    INSERT INTO "EmployeeRole" ("employeeId",role) VALUES (1,'OPERATIONS_MANAGER');
    INSERT INTO "Session" ("employeeId","tokenHash","expiresAt") VALUES(1,'sample-token',now()+interval '1 hour')`)
  for (const file of ['sample','returns','transfers','showcase']) {
    await source.query(readFileSync(join('backend','local',file+'.sql'),'utf8'))
  }
  await source.query(`SELECT save_customer_account(5,2,NULL,'عميل تجريبي','+963900000555',true,222.25)`)
  assert.match(command(['list']),/No backups/)
  assert.match(command(['restore'],false),/restore -- latest/)
  assert.match(command(['create'],false,{BRANCHFLOW_BACKUP_DIR:data}),/outside/)
  const id = command(['create']).match(/Backup created: (\S+)/)?.[1]
  assert(id)
  assert(command(['list']).includes(id))
  assert(command(['verify',id]).includes(id))
  assert.match(command(['verify','../anything'],false),/Choose an ID/)
  assert.match(command(['create'],false,{DATABASE_URL:'postgresql://localhost:5432/test?schema=other'}),/DATABASE_URL/)
  assert.match(command(['create'],false,{BRANCHFLOW_BACKUP_DIR:process.cwd()}),/outside/)
  const archive = join(backups,id+'.dump')
  const bytes = readFileSync(archive)
  const corrupt = Buffer.from(bytes)
  corrupt[500] ^= 1
  writeFileSync(archive,corrupt)
  assert.match(command(['restore','latest'],false),/checksum mismatch/)
  assert.equal((await source.query("SELECT datname FROM pg_database WHERE datname LIKE 'bf_restore_%'")).rowCount,0)
  writeFileSync(archive,bytes)
  await source.query(`UPDATE "Branch" SET name='Still live' WHERE id=1`)
  const output = command(['restore','latest'])
  const name = output.match(/Restore verified: (bf_restore_[0-9a-f]+)/)?.[1]
  assert(name,output)
  copy = new pg.Client({...config,database:name})
  await copy.connect()
  assert.equal((await copy.query('SELECT id FROM _prisma_migrations')).rows[0].id,'local-test')
  assert.equal((await copy.query('SELECT * FROM "Session"')).rowCount,0)
  assert.equal((await source.query('SELECT * FROM "Session"')).rowCount,1)
  assert.equal((await source.query('SELECT name FROM "Branch" WHERE id=1')).rows[0].name,'Still live')
  assert.equal((await copy.query('SELECT name FROM "Branch" WHERE id=1')).rows[0].name,'دمشق')
  for (const view of ['RegisterBalance','OpeningBalance','Receivable','PurchaseBalance']) {
    const query = 'SELECT * FROM "'+view+'" ORDER BY 1'
    const original = (await source.query(query)).rows
    assert(original.length)
    assert.deepEqual((await copy.query(query)).rows,original)
  }
  const invoice = `SELECT invoice_details(id) FROM "Sale" WHERE "invoiceNo"='CR-1001'`
  assert.deepEqual((await copy.query(invoice)).rows,(await source.query(invoice)).rows)
  assert.equal((await copy.query(`INSERT INTO "Branch"(code,name) VALUES('TEST','Restored') RETURNING id`)).rowCount,1)
  console.log('Backup checks passed: snapshot, checksum, isolated restore, balances, invoices, sequences and session exclusion.')
} finally {
  await copy?.end()
  await source.end()
  if (started || existsSync(join(data,'postmaster.pid'))) run('pg_ctl',['-D',data,'-m','fast','-w','stop'])
  rmSync(dir,{recursive:true,force:true,maxRetries:3})
}
