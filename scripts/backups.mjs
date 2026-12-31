// Local operator commands only. Neither the HTTP server nor the browser
// receives database archives, passwords, or permission to create databases.
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const [action, selection, ...extra] = process.argv.slice(2)
const root = fileURLToPath(new URL('../', import.meta.url))
const env = process.env
const storage = env.BRANCHFLOW_BACKUP_DIR || join(env.LOCALAPPDATA || join(homedir(),'.local','share'),'BranchFlow','backups')
const idPattern = /^bf-\d{8}T\d{9}Z-[0-9a-f]{12}$/
const random = () => randomBytes(6).toString('hex')
const required = ['Branch','Employee','Session','Stock','Sale','SaleLine','AuditEvent']

class Problem extends Error {}
function ensure(ok, message) {
  if (!ok) throw new Problem(message)
}

function directory() {
  ensure(isAbsolute(storage), 'BRANCHFLOW_BACKUP_DIR must be an absolute path.')
  const safe = path => {
    for (const protectedPath of [root, env.BRANCHFLOW_PGDATA].filter(Boolean)) {
      const base = existsSync(protectedPath) ? realpathSync(protectedPath) : resolve(protectedPath)
      const rel = relative(base, path)
      ensure(rel === '..' || rel.startsWith('..'+sep) || isAbsolute(rel),
        'Use a private backup folder outside the project and PostgreSQL data directory.')
    }
  }
  safe(resolve(storage))
  mkdirSync(storage,{recursive:true,mode:0o700})
  const folder = realpathSync(storage)
  safe(folder)
  return folder
}

function connection() {
  const url = URL.parse(env.DATABASE_URL ?? '')
  ensure(url && ['postgresql:','postgres:'].includes(url.protocol)
    && ['127.0.0.1','localhost','[::1]'].includes(url.hostname) && url.username
    && !url.hash && [...url.searchParams].every(([k,v]) => k==='schema' && v==='public'),
    'Set DATABASE_URL to the local PostgreSQL instance with the public schema.')
  const database = decodeURIComponent(url.pathname.slice(1))
  ensure(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(database),'Expected a local database name.')
  return { host:url.hostname==='[::1]' ? '::1' : url.hostname, port:Number(url.port || 5432),
    user:decodeURIComponent(url.username), password:decodeURIComponent(url.password), database,
    ssl:false, connectionTimeoutMillis:8000 }
}

async function connect(config, work) {
  const client = new pg.Client(config)
  try {
    await client.connect()
    return await work(client)
  } finally {
    await client.end()
  }
}

function tool(name, args, db) {
  let bin = env.PG_BIN
  if (!bin && process.platform==='win32') {
    const base = join(env.ProgramFiles || 'C:\\Program Files','PostgreSQL')
    if (existsSync(base)) {
      const version = readdirSync(base).filter(v => /^\d+$/.test(v)).sort((a,b) => Number(b)-Number(a))
        .find(v => existsSync(join(base,v,'bin',name+'.exe')))
      if (version) bin = join(base,version,'bin')
    }
  }
  // Never embed credentials in process arguments, filenames or the manifest.
  const child = Object.fromEntries(Object.entries(env).filter(([key]) =>
    /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE|APPDATA|LANG|LC_ALL|LD_LIBRARY_PATH)$/i.test(key)))
  if (db) Object.assign(child,{PGHOST:db.host,PGPORT:String(db.port),PGUSER:db.user,
    PGDATABASE:db.database,PGPASSWORD:db.password,PGCONNECT_TIMEOUT:'8',PGSSLMODE:'disable'})
  const result = spawnSync(bin ? join(bin,name) : name,args,{
    env:child,windowsHide:true,stdio:['ignore','ignore','pipe'],encoding:'utf8',
  })
  ensure(!result.error,'Cannot run '+name+'. Check PG_BIN and your PostgreSQL tools.')
  ensure(result.status===0,name+' failed. Check database access, tool versions, archive contents and free disk space.')
}

async function checksum(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

// Count using the exact snapshot supplied to pg_dump. A cashier can continue
// working during a backup without causing a spurious mismatch on restore.
async function counts(client) {
  const {rows} = await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")
  const tables = rows.map(r => r.tablename)
  ensure(required.every(t => tables.includes(t)), 'BranchFlow tables are missing. Check the database and migrations.')
  const totals = Object.create(null)
  for (const table of tables) {
    ensure(/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(table),'Unsupported table name in the public schema.')
    const result = await client.query('SELECT count(*)::text AS n FROM public."'+table+'"')
    totals[table] = result.rows[0].n
  }
  return totals
}

async function create(folder) {
  const db = connection()
  const createdAt = new Date().toISOString()
  const id = 'bf-'+createdAt.replace(/[-:.]/g,'')+'-'+random()
  const archive = join(folder,id+'.dump')
  const partial = archive+'.partial'
  const manifest = join(folder,id+'.json')
  ensure(!existsSync(archive) && !existsSync(manifest),'Backup ID already in use. Try again.')
  writeFileSync(partial,'',{flag:'wx',mode:0o600})
  try {
    const tables = await connect(db,async client => {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const snapshot = (await client.query('SELECT pg_export_snapshot() AS id')).rows[0].id
      const totals = await counts(client)
      tool('pg_dump',['--no-password','--format=custom','--schema=public','--no-privileges',
        '--exclude-table-data=public."Session"','--snapshot='+snapshot,'--file',partial],db)
      await client.query('COMMIT')
      return {...totals,Session:'0'}
    })
    tool('pg_restore',['--list',partial])
    const meta = {id,createdAt,format:1,bytes:lstatSync(partial).size,sha256:await checksum(partial),tables}
    writeFileSync(manifest+'.partial',JSON.stringify(meta,null,2)+'\n',{flag:'wx',mode:0o600})
    renameSync(partial,archive)
    renameSync(manifest+'.partial',manifest)
    console.log('Backup created:',id,'\nFolder:',folder,'\nKeep both the .dump and .json files private.')
  } finally {
    for (const path of [partial,manifest+'.partial']) if (existsSync(path)) unlinkSync(path)
  }
}

function load(folder,id) {
  ensure(idPattern.test(id),'Choose an ID from npm run db:backups.')
  const file = join(folder,id+'.dump')
  const manifest = join(folder,id+'.json')
  ensure(existsSync(manifest) && existsSync(file),'Backup pair missing. Keep the .dump and .json together.')
  ensure(lstatSync(manifest).isFile() && lstatSync(manifest).size<1024*1024 && lstatSync(file).isFile(),
    'Expected regular backup files.')
  const meta = JSON.parse(readFileSync(manifest,'utf8'))
  ensure(meta?.id===id && meta.format===1 && meta.bytes===lstatSync(file).size && meta.bytes>0 &&
    /^[0-9a-f]{64}$/.test(meta.sha256) && meta.tables?.Session==='0' &&
    required.every(key => /^\d+$/.test(meta.tables[key])), 'Invalid backup metadata or archive size.')
  return {meta,file}
}

async function restore(file,meta) {
  const db = connection()
  const destination = 'bf_restore_'+random()
  // CREATE DATABASE must succeed first. Never reuse an existing database,
  // never issue DROP/CLEAN, and never change the running application's URL.
  await connect({...db,database:'postgres'},client =>
    client.query('CREATE DATABASE "'+destination+'" TEMPLATE template0 ENCODING \'UTF8\''))
  console.log('New database:',destination)
  try {
    const target = {...db,database:destination}
    // template0 already supplies the public schema. Select its contents
    // explicitly so a schema-scoped dump cannot try to create it again.
    tool('pg_restore',['--no-password','--schema=public','--no-owner','--no-privileges','--single-transaction',
      '--exit-on-error','--dbname',destination,file],target)
    const actual = await connect(target,counts)
    ensure(Object.keys(actual).length===Object.keys(meta.tables).length &&
      Object.keys(actual).every(key => actual[key]===meta.tables[key]), 'Restored row counts differ from the backup.')
    console.log('Restore verified:',destination,'('+Object.keys(actual).length+' tables, no login sessions).')
    console.log('The original database and .env are unchanged. Inspect the new database before switching.')
  } catch (error) {
    console.error('Do not use the unverified database',destination+'. The original database was not changed.')
    throw error
  }
}

async function main() {
  ensure(!extra.length && ['create','list','verify','restore'].includes(action) &&
    (!selection || ['verify','restore'].includes(action)), 'Unexpected backup arguments.')
  const folder = directory()
  if (action==='create') return create(folder)
  const ids = readdirSync(folder).filter(f=>f.endsWith('.json')).map(f=>f.slice(0,-5)).filter(id=>idPattern.test(id)).sort().reverse()
  if (action==='list') {
    console.log('Backup folder:',folder)
    if (!ids.length) console.log('No backups found.')
    for (const id of ids) {
      try {
        const {meta} = load(folder,id)
        console.log(id,meta.createdAt,meta.bytes,'bytes')
      } catch { console.log(id,'incomplete or invalid') }
    }
    return
  }
  if (action==='restore') ensure(selection,'Use npm run db:restore -- latest or specify a backup ID.')
  const id = !selection || selection==='latest' ? ids[0] : selection
  ensure(id,'No backups found. Run npm run db:backup first.')
  const {file,meta} = load(folder,id)
  ensure(await checksum(file)===meta.sha256,'Backup checksum mismatch. Restore cancelled.')
  tool('pg_restore',['--list',file])
  console.log('Archive integrity checked:',id)
  if (action==='restore') await restore(file,meta)
}

main().catch(error => {
  console.error(error instanceof Problem ? error.message : error.code==='42501'
    ? 'Insufficient database permissions. Restore requires CREATEDB on this local cluster.'
    : 'Backup operation failed. Check local access, database configuration and files. '+(error.code || ''))
  process.exitCode=1
})
