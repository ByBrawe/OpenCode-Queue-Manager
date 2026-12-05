import { mkdir, rename, rm, lstat, open, link } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';

export const PACKAGE = '@bybrawe/opencode-queue-manager';

/** Match OpenCode v2 global config directory selection for file-mode operations. */
export function defaultConfigPath({ home = homedir(), env = process.env } = {}) {
  const directory = env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode');
  return join(directory, 'opencode.jsonc');
}

/** Replace JSONC comments with spaces, preserving all offsets for precise editing. */
export function stripJsonc(source) {
  const out = String(source).split('');
  if (out[0] === '\uFEFF') out[0] = ' '; // Windows UTF-8 BOM, preserve offsets.
  let string = false;
  for (let i = 0; i < out.length; i++) {
    const ch = source[i];
    if (string) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') string = false;
      continue;
    }
    if (ch === '"') { string = true; continue; }
    if (ch === '/' && source[i + 1] === '/') {
      out[i] = out[i + 1] = ' ';
      i += 2;
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') out[i++] = ' ';
      i--;
    } else if (ch === '/' && source[i + 1] === '*') {
      out[i] = out[i + 1] = ' ';
      const start = i;
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] !== '\n' && source[i] !== '\r') out[i] = ' ';
        i++;
      }
      if (i >= source.length) throw new Error(`Unterminated block comment at ${start}`);
      out[i++] = ' ';
      out[i] = ' ';
    }
  }
  if (string) throw new Error('Unterminated JSON string in OpenCode config');
  // Ignore valid JSONC trailing commas without affecting string literals.
  string = false;
  for (let i = 0; i < out.length; i++) {
    if (out[i] === '"') { string = !string; continue; }
    if (string && out[i] === '\\') { i++; continue; }
    if (string || out[i] !== ',') continue;
    let next = i + 1;
    while (/\s/.test(out[next] ?? '') && next < out.length) next++;
    let previous = i - 1;
    while (previous >= 0 && /\s/.test(out[previous] ?? '')) previous--;
    if ((out[next] === '}' || out[next] === ']') && previous >= 0 &&
        !['{', '[', ',', ':'].includes(out[previous])) out[i] = ' ';
  }
  return out.join('');
}

export function parseConfig(source) {
  const cleaned = stripJsonc(source);
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('OpenCode config must contain a JSON object');
  }
  if ('plugins' in parsed && !Array.isArray(parsed.plugins)) {
    throw new Error('OpenCode config plugins setting is not an array; refused to overwrite it');
  }
  // Also detect duplicate root plugin properties in read-only doctor mode.
  findRoot(cleaned);
  return parsed;
}

// Read a JSON string token starting at offset; returns the closing quote position.
function closeString(s, at) {
  for (let i = at + 1; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '"') return i;
  }
  throw new Error('Unterminated config string');
}

function findRoot(s) {
  let level = 0;
  let rootStart = -1;
  let rootEnd = -1;
  let property = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      const end = closeString(s, i);
      if (level === 1 && JSON.parse(s.slice(i, end + 1)) === 'plugins') {
        let j = end + 1;
        while (/\s/.test(s[j] ?? '') && j < s.length) j++;
        if (s[j] === ':') {
          j++;
          while (/\s/.test(s[j] ?? '') && j < s.length) j++;
          if (s[j] !== '[') throw new Error('OpenCode config plugins is not an array');
          const start = j;
          let nested = 0;
          for (; j < s.length; j++) {
            if (s[j] === '"') { j = closeString(s, j); continue; }
            if (s[j] === '[') nested++;
            if (s[j] === ']') {
              nested--;
              if (nested === 0) break;
            }
          }
          if (nested !== 0) throw new Error('Unterminated plugins array');
          if (property) throw new Error('Duplicate root plugins settings; choose the intended array before using the installer');
          property = { start, end: j + 1 };
        }
      }
      i = end;
    } else if (c === '{') { level++; if (level === 1) rootStart = i; }
    else if (c === '}') { level--; if (level === 0) rootEnd = i; }
  }
  if (rootStart < 0 || rootEnd < 0) throw new Error('OpenCode config must contain an object');
  return { rootStart, rootEnd, property };
}

function managedTarget(item) {
  return typeof item === 'string' ? item : item?.package;
}
export function isManagedEntry(item) {
  const target = managedTarget(item);
  return typeof target === 'string' && [PACKAGE, `-${PACKAGE}`].some((id) => target === id || target.startsWith(`${id}@`));
}
export function isEnabledManagedEntry(item) {
  return isManagedEntry(item) && !managedTarget(item).startsWith('-');
}
function enableManagedEntry(item) {
  const target = managedTarget(item);
  return typeof item === 'string' ? target.slice(1) : { ...item, package: target.slice(1) };
}

// Scan only top-level plugin entries. Comments are masked, not removed, so
// token ranges retain their offsets in the original JSONC file.
function pluginEntrySpans(masked, property) {
  const entries = [];
  let start = -1;
  let depth = 0;
  const finish = (end, comma) => {
    if (start < 0) return;
    while (end > start && /\s/.test(masked[end - 1])) end--;
    entries.push({ start, end, comma });
    start = -1;
  };
  for (let i = property.start + 1; i < property.end - 1; i++) {
    const char = masked[i];
    if (start < 0 && /\s/.test(char)) continue;
    if (char === ',' && depth === 0) {
      finish(i, i);
      continue;
    }
    if (start < 0) start = i;
    if (char === '"') { i = closeString(masked, i); continue; }
    if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') depth--;
  }
  finish(property.end - 1, undefined);
  if (depth !== 0) throw new Error('Unbalanced plugins array');
  return entries;
}

function applyConfigEdits(source, edits) {
  let content = source;
  for (const {start,end,text} of edits.sort((a,b) => b.start-a.start || b.end-a.end)) {
    content = content.slice(0,start) + text + content.slice(end);
  }
  return content;
}

function editPluginArray(original, property, before, keep, enabledIndex, chosen, append) {
  const spans = pluginEntrySpans(stripJsoncCommentsOnly(original), property);
  if (spans.length !== before.length) throw new Error('Plugin array offsets could not be verified');
  const edits = [];
  const kept = spans.flatMap((span,i) => keep[i] ? [i] : []);
  // Delete only this package's tokens and surplus separators; preserve
  // comments/whitespace and every untouched plugin entry verbatim.
  for (const [i,span] of spans.entries()) {
    if (!keep[i]) edits.push({start:span.start,end:span.end,text:''});
    else if (i === enabledIndex && !isEnabledManagedEntry(before[i])) {
      edits.push({start:span.start,end:span.end,text:JSON.stringify(chosen)});
    }
    if (span.comma !== undefined && (!keep[i] || i === kept.at(-1)) && !append) {
      edits.push({start:span.comma,end:span.comma+1,text:''});
    }
  }
  if (append) {
    const closing = property.end - 1;
    const last = spans.at(-1);
    const line = original.slice(0,property.start).split(/\r?\n/).at(-1) || '';
    const indent = /^\s*/.exec(line)?.[0] || '  ';
    const newline = original.includes('\r\n') ? '\r\n' : '\n';
    const needsComma = !!last && last.comma === undefined;
    let prefix = '';
    if (needsComma && last.end === closing) prefix = ',';
    else if (needsComma) edits.push({start:last.end,end:last.end,text:','});
    edits.push({start:closing,end:closing,text:prefix+newline+indent+'  '+JSON.stringify(chosen)+newline+indent});
  }
  return applyConfigEdits(original,edits);
}

/** Return new config text with unrelated properties/comments untouched. */
export function planConfigChange(source, action) {
  if (action !== 'install' && action !== 'uninstall') throw new Error('Unknown config action');
  const original = source.trim() ? source : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
  const data = parseConfig(original);
  // Queue Manager requires native V2. A legacy-only file is not proof of a
  // migrated host; never silently introduce the second config dialect.
  if (action === 'install' && Object.hasOwn(data, 'plugin') && !Object.hasOwn(data, 'plugins')) {
    throw new Error('Legacy V1 plugin config detected. Queue Manager requires OpenCode v2. Migrate the config to the native plugins array or use the official V2 CLI. No configuration was changed.');
  }
  const before = data.plugins ?? [];
  const clean = stripJsonc(original);
  const { rootStart, rootEnd, property } = findRoot(clean);
  // Preserve the exact enabled registration, including its position, pin
  // and options. Ambiguous disabled configurations also require review.
  const managed = before.flatMap((item,i) => isManagedEntry(item) ? [i] : []);
  const active = managed.filter(i => isEnabledManagedEntry(before[i]));
  if (action === 'install' && (active.length > 1 || (!active.length && managed.length > 1))) {
    throw new Error('Multiple Queue Manager registrations; resolve their pins/options manually before installation');
  }
  const enabledIndex = action === 'install' ? (active[0] ?? managed[0] ?? -1) : -1;
  const chosen = enabledIndex < 0 ? PACKAGE : isEnabledManagedEntry(before[enabledIndex]) ? before[enabledIndex] : enableManagedEntry(before[enabledIndex]);
  const append = action === 'install' && enabledIndex < 0;
  const keep = before.map((item,i) => !isManagedEntry(item) || i === enabledIndex);
  const next = before.flatMap((item,i) => keep[i] ? [i === enabledIndex ? chosen : item] : []);
  if (append) next.push(chosen);
  if (JSON.stringify(before) === JSON.stringify(next)) return { changed: false, content: original, entries: next };
  let content;
  if (property) {
    content = editPluginArray(original, property, before, keep, enabledIndex, chosen, append);
  } else {
    if (action === 'uninstall') return { changed: false, content: original, entries: next };
    // Detect an existing trailing comma in the JSONC so we never add a double comma.
    const withoutComments = stripJsoncCommentsOnly(original);
    const hasPrior = clean.slice(rootStart + 1, rootEnd).trim().length > 0;
    const endsInComma = withoutComments.slice(rootStart + 1, rootEnd).trimEnd().endsWith(',');
    const prefix = hasPrior && !endsInComma ? ',' : '';
    content = original.slice(0, rootEnd) + `${prefix}\n  "plugins": ["${PACKAGE}"]\n` + original.slice(rootEnd);
  }
  const verified = parseConfig(content); // Fail closed before writing any file.
  if (JSON.stringify(verified) !== JSON.stringify({ ...data, plugins: next })) {
    throw new Error('Config edit would change unexpected settings; no file was written');
  }
  return { changed: true, content, entries: next };
}

function stripJsoncCommentsOnly(text) {
  // A trailing comma differs from whitespace in JSONC; preserve original comma bytes.
  const source = String(text);
  const out = source.split('');
  if (out[0] === '\uFEFF') out[0] = ' ';
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    if (quoted) {
      if (source[i] === '\\') { i++; continue; }
      if (source[i] === '"') quoted = false;
      continue;
    }
    if (source[i] === '"') { quoted = true; continue; }
    if (source[i] === '/' && source[i + 1] === '/') {
      out[i] = out[++i] = ' ';
      while (++i < source.length && source[i] !== '\n' && source[i] !== '\r') out[i] = ' ';
      i--;
    } else if (source[i] === '/' && source[i + 1] === '*') {
      out[i] = out[++i] = ' ';
      while (++i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] !== '\n' && source[i] !== '\r') out[i] = ' ';
      }
      out[i] = out[++i] = ' ';
    }
  }
  return out.join('');
}

// Reject malformed UTF-8 instead of replacing bytes with U+FFFD and then
// rewriting unrelated settings. Preserve a leading Windows UTF-8 BOM.
const MAX_CONFIG_BYTES = 16 * 1024 * 1024;

function sameFileSnapshot(before, after) {
  return before.dev===after.dev && before.ino===after.ino &&
    before.size===after.size && before.mtimeMs===after.mtimeMs &&
    before.ctimeMs===after.ctimeMs && before.mode===after.mode;
}

async function readBoundedRegularFile(file, maximum, expected) {
  const info=await lstat(file);
  if(expected && !sameFileSnapshot(expected,info)) throw new Error('File changed before reading: '+file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('Not a regular file: '+file);
  if (info.size>maximum) throw new Error('File exceeds '+maximum+' bytes: '+file);
  // Avoid opening a newly substituted FIFO or following a replaced last
  // component on POSIX. The subsequent identity check still applies on Windows.
  const flags=constants.O_RDONLY | (process.platform==='win32' ? 0 : (constants.O_NONBLOCK || 0) | (constants.O_NOFOLLOW || 0));
  let handle;
  try {
    handle=await open(file,flags);
    const opened=await handle.stat();
    if (!opened.isFile() || opened.size>maximum || !sameFileSnapshot(info,opened)) throw new Error('File changed during open: '+file);
    const chunks=[];
    let offset=0;
    // Small config files should not allocate the full 16 MiB allowance
    // on every snapshot comparison. Still detect concurrent growth.
    while(offset<=opened.size){
      const chunk=Buffer.allocUnsafe(Math.min(65536,opened.size+1-offset));
      const {bytesRead}=await handle.read(chunk,0,chunk.length,offset);
      if(!bytesRead)break;
      chunks.push(chunk.subarray(0,bytesRead));
      offset+=bytesRead;
    }
    if(offset>maximum)throw new Error('File grew beyond '+maximum+' bytes: '+file);
    if(!sameFileSnapshot(opened,await handle.stat()) || !sameFileSnapshot(opened,await lstat(file)) || offset!==opened.size) {
      throw new Error('File changed during reading: '+file);
    }
    return Buffer.concat(chunks,offset);
  } catch(error) {
    // The initial lstat already observed a file. A later ENOENT is a
    // concurrent disappearance, not proof that this config never existed.
    if(error?.code==='ENOENT')throw new Error('File disappeared during inspection; review before retrying: '+file,{cause:error});
    throw error;
  } finally {if(handle)await handle.close();}
}

async function readConfigSnapshotText(file, expected) {
  const bytes=await readBoundedRegularFile(file,MAX_CONFIG_BYTES,expected);
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error('OpenCode config is not valid UTF-8; repair its encoding before using the installer'); }
}

export async function readConfigText(file) {
  return readConfigSnapshotText(file);
}

// Rename/link publication already committed. Do not report a successful
// edit as rejected on a filesystem that cannot flush directory metadata.
async function flushConfigDirectory(directory) {
  if(process.platform==='win32') return;
  try {
    const handle=await open(directory,'r');
    try { await handle.sync(); } finally { await handle.close(); }
  } catch {}
}

function configLockPath(directory) {
  return join(directory,'.opencode-queue-manager-config.lock');
}

/** Doctor only observes the cooperative installer lock; it never claims,
 * repairs, deletes or grants permission based on a PID observation. */
export async function inspectConfigEditLease(configPath) {
  const file=configLockPath(dirname(configPath));
  let timer;
  try {
    const raw=await Promise.race([
      readBoundedRegularFile(file,4096),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Config lock read timed out')),3000);}),
    ]);
    const owner=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    if (!owner || Array.isArray(owner) || owner.version!==1 ||
        !Number.isSafeInteger(owner.pid) || owner.pid<1 || owner.pid>2147483647 ||
        typeof owner.token!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(owner.token) ||
        !Number.isFinite(owner.createdAt) || owner.createdAt<=0 || owner.createdAt>8.64e15) {
      return {state:'invalid',file,detail:'Invalid lock owner metadata. No lock was removed.'};
    }
    return {state:'recorded',file,pid:owner.pid,createdAt:new Date(owner.createdAt).toISOString(),detail:'Owner liveness is unverified. Inspect before editing.'};
  } catch(error) {
    if(error.code==='ENOENT')return {state:'not-observed',file};
    return {state:'unavailable',file,detail:'Lock metadata could not be read safely: '+String(error?.message||error).slice(0,300)};
  } finally {clearTimeout(timer);}
}

async function writeDurableBackup(file, text) {
  const handle = await open(file, 'wx', 0o600);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally { await handle.close(); }
}

// Serialize this installer's edits in the same config directory. Do not
// claim cooperation from the host CLI or an external editor; the content
// comparison below remains necessary. A stale lock is review-only.
async function acquireConfigEditLease(directory) {
  const file=configLockPath(directory);
  const owner=JSON.stringify({version:1,pid:process.pid,token:randomUUID(),createdAt:Date.now()})+'\n';
  let handle;
  try { handle=await open(file,'wx',0o600); }
  catch(error) {
    if (error.code==='EEXIST') throw new Error('Another Queue Manager config edit is active or left an unresolved lock: '+file+'. Review its owner before retrying.');
    throw error;
  }
  let published;
  try { await handle.writeFile(owner,'utf8'); await handle.sync(); published=await handle.stat(); }
  catch(error) {
    // A partial lock is intentionally retained rather than blindly removed.
    throw new Error('Config edit lock could not be published; inspect '+file,{cause:error});
  } finally { await handle.close(); }
  const assertOwned=async()=>{
    if ((await readBoundedRegularFile(file,4096,published)).toString('utf8')!==owner) {
      throw new Error('Config edit lock changed; no further edit authorized: '+file);
    }
  };
  return { assertOwned, release:async()=>{
    await assertOwned();
    await rm(file);
  }};
}

export async function changeConfigFile({ configPath = defaultConfigPath(), action, dryRun = false, requireSingleConfig = false } = {}) {
  let original = '';
  let originalInfo;
  try { originalInfo=await lstat(configPath); }
  catch(error) { if(error.code!=='ENOENT') throw error; }
  const exists=Boolean(originalInfo);
  // Only the initial lstat may establish absence. A file that disappears
  // during reading is a concurrent change, not a new empty config.
  if (exists) original=await readConfigSnapshotText(configPath,originalInfo);
  if (!exists && action === 'uninstall') return { changed: false, configPath, method: 'config' };
  const plan = planConfigChange(original, action);
  if(plan.changed && Buffer.byteLength(plan.content,'utf8')>MAX_CONFIG_BYTES) {
    throw new Error('Edited config exceeds 16 MiB; existing file was not changed');
  }
  if (!plan.changed || dryRun) return { changed: plan.changed, dryRun, configPath, method: 'config' };
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  const lease=await acquireConfigEditLease(dirname(configPath));
  let backup, lockWarning;
  try {
  // Detect external edits before replacing the config; the backup is the
  // exact snapshot used to compute the change, not a later version of it.
  const assertUnchanged = async () => {
    await lease.assertOwned();
    // The auto-selection performed by the CLI happened before our lease.
    // Recheck the alternate dialect before publishing, not only before
    // acquiring the lock. An explicit --config selection is different.
    if (requireSingleConfig) {
      const name=basename(configPath).toLowerCase();
      const other=name==="opencode.jsonc"?"opencode.json":name==="opencode.json"?"opencode.jsonc":undefined;
      if (other) {
        const sibling=join(dirname(configPath),other);
        let present=false;
        try { await lstat(sibling); present=true; }
        catch(error) { if(error.code!=="ENOENT")throw error; }
        if(present)throw new Error("Another OpenCode config now exists: "+sibling+". Select --config PATH explicitly; no config was replaced.");
      }
    }
    try {
      const info = await lstat(configPath);
      if (!exists || !info.isFile() || info.isSymbolicLink() || !sameFileSnapshot(originalInfo,info) ||
          await readConfigSnapshotText(configPath,originalInfo) !== original) {
        throw new Error('OpenCode config changed during this operation; retry after reviewing it');
      }
    } catch (error) {
      if (error.code === 'ENOENT' && !exists) return;
      throw error;
    }
  };
  await assertUnchanged();
  if (exists) {
    backup = `${configPath}.bak.${new Date().toISOString().replace(/[:.]/g, '-') }.${randomUUID()}`;
    await writeDurableBackup(backup, original);
    await flushConfigDirectory(dirname(configPath));
  }
  const tmp = join(dirname(configPath), `.opencode-queue-manager-${randomUUID()}.tmp`);
  let handle;
  let created = false;
  try {
    handle = await open(tmp, 'wx', 0o600);
    created = true;
    await handle.writeFile(plan.content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await assertUnchanged();
    if (!exists) {
      // Atomic no-replace publication: a concurrent creation must win.
      // rename(tmp, configPath) would overwrite it even after our last read.
      try { await link(tmp, configPath); }
      catch (error) {
        if (error.code === 'EEXIST') throw new Error('Another process created the OpenCode config; retry after reviewing it');
        if (['ENOTSUP','EOPNOTSUPP','ENOSYS','EPERM','EACCES'].includes(error.code)) {
          throw new Error('This filesystem cannot safely publish a new config without replacing an existing file. Create the config explicitly or use the official OpenCode CLI.');
        }
        throw error;
      }
    } else {
      // Antivirus/indexers may briefly hold the destination on Windows.
      // Every retry must still see the same snapshot before replacement.
      for (let attempt=0; ; attempt++) {
        await assertUnchanged();
        try { await rename(tmp, configPath); break; }
        catch (error) {
          if (attempt >= 5 || !['EPERM','EACCES','EBUSY','EEXIST','EAGAIN'].includes(error.code)) throw error;
          await new Promise(resolve=>setTimeout(resolve,25*(attempt+1)));
        }
      }
    }
  } finally {
    if (handle) await handle.close().catch(()=>{});
    if (created) await rm(tmp, {force:true}).catch(()=>{});
  }
  await flushConfigDirectory(dirname(configPath));
  } finally {
    try { await lease.release(); }
    catch(error) { lockWarning=String(error?.message||error); }
  }
  return { changed: true, configPath, backup, method: 'config', ...(lockWarning?{lockWarning}:{}) };
}