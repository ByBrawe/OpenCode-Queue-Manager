import { spawnSync } from 'node:child_process';
import { defaultConfigPath, changeConfigFile, PACKAGE, parseConfig, isEnabledManagedEntry, isManagedEntry, readConfigText, inspectConfigEditLease } from './jsonc-config.mjs';
import { platforms, findPlatform } from '../platforms/registry.mjs';

export const USAGE = `OpenCode Queue Manager - installation and maintenance

Usage: opencode-queue-manager <command> [options]

Plugin management (OpenCode v2 Desktop + TUI):
  install                 Install/add the plugin (idempotent)
  uninstall               Remove the plugin registration (keeps OpenCode)
  update                  Update the plugin using OpenCode v2 CLI
  doctor                  Inspect OpenCode CLI and global plugin configuration
  platforms               Show supported host application adapters

Optional OpenCode CLI management (NOT the Desktop app):
  install-opencode --yes   Install official OpenCode CLI with npm -g
  uninstall-opencode --yes Remove npm-installed OpenCode CLI only

Options:
  --method auto|cli|config  Prefer official CLI, or edit Desktop config directly
  --config PATH             Override global config file (implies config mode)
  --platform opencode       Host integration (only OpenCode implemented)
  --dry-run                 Show what would happen, change nothing
  --yes                     Explicit approval for OpenCode CLI install/removal
  --json                    Output machine-readable JSON
  -h, --help                Show this help

Docs: https://github.com/ByBrawe/OpenCode-Queue-Manager
`;

export function parseArgs(argv) {
  // Help must never execute or reject a valid positional command simply
  // because --help appeared before it.
  if (argv.includes('-h') || argv.includes('--help')) return {command:'help',options:{method:'auto',platform:'opencode',dryRun:false,yes:false,json:argv.includes('--json')}};
  const options = { method: 'auto', platform: 'opencode', dryRun: false, yes: false, json: false };
  let command;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') { command = 'help'; continue; }
    if (arg === '--dry-run' || arg === '--yes' || arg === '--json') {
      options[arg.slice(2).replace('dry-run','dryRun')] = true;
      continue;
    }
    for (const name of ['method', 'config', 'platform']) {
      if (arg === `--${name}`) {
        if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Missing value for ${arg}`);
        options[name] = argv[++i];
        break;
      }
      if (arg.startsWith(`--${name}=`)) { options[name] = arg.slice(name.length + 3); break; }
    }
    if (['method', 'config', 'platform'].some((name) => arg === `--${name}` || arg.startsWith(`--${name}=`))) continue;
    if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
    if (command) throw new Error('Only one command is supported at a time');
    command = arg;
  }
  if (!['auto', 'cli', 'config'].includes(options.method)) throw new Error('Invalid method. Use auto, cli, or config');
  if (options.config !== undefined) {
    if (!options.config.trim()) throw new Error('Config path cannot be blank');
    if (options.method === 'cli') throw new Error('--config cannot be combined with --method cli');
    options.method = 'config';
  }
  if (!findPlatform(options.platform)?.supported) throw new Error(`Unsupported host platform: ${options.platform}`);
  if (!['help','install','uninstall','update','doctor','platforms','install-opencode','uninstall-opencode'].includes(command || 'help')) {
    throw new Error(`Unknown command: ${command}`);
  }
  return { command: command || 'help', options };
}

/**
 * Windows npm/OpenCode executables may be .cmd shims. Use cmd.exe explicitly
 * with shell:false (avoids Node DEP0190 shell:true + args deprecation).
 * Every token is from our fixed internal commands: reject CMD metacharacters.
 */
export function windowsInvocation(command, args = []) {
  if (!['opencode', 'npm'].includes(command)) {
    throw new Error('Unsupported Windows child process command');
  }
  if (!args.every((arg) => typeof arg === 'string' && /^[a-zA-Z0-9@/._=+:-]+$/.test(arg))) {
    throw new Error('Unsafe Windows child process argument');
  }
  return { command: 'cmd.exe', args: ['/d', '/s', '/c', [command, ...args].join(' ')] };
}

/** Accept "2.0.1" and real Windows CLI output "opencode v2.0.22". */
export function parseOpenCodeMajor(value) {
  const match = String(value ?? '').trim().match(/(?:^|\s)v?(\d+)\.\d+(?:\.\d+)?(?=$|[\s+-])/i);
  return match ? Number(match[1]) : NaN;
}

/** OpenCode 2.4.4 prints ID / VERSION / SOURCE, including TUI-only
 * targets whose ID is "-". Match SOURCE, not a substring of arbitrary
 * output or a similarly named package. A partial catalog does not prove
 * absence, and a listing does not prove plugin activation.
 * Reference: anomalyco/opencode v2.4.4, packages/cli/src/commands/handlers/plugin/list.ts.
 */
export function parsePluginListing(value) {
  const lines=String(value??'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').trim().split(/\r?\n/);
  if (lines.length===1 && lines[0]==='No plugins found') return {listed:false,recognized:true};
  const header=lines.findIndex(line=>/^\s*ID\s+VERSION\s+SOURCE\s*$/.test(line));
  if (header<0) return {listed:null,recognized:false};
  let malformed=false;
  for (const line of lines.slice(header+1)) {
    if (!line.trim()) continue;
    const row=line.match(/^\s*(\S+)\s{2,}(\S+)\s{2,}(.+?)\s*$/);
    if (!row) { malformed=true; continue; }
    if (isEnabledManagedEntry(row[3])) return {listed:true,recognized:true};
  }
  return {listed:malformed?null:false,recognized:!malformed};
}

/** All child commands and their arguments are fixed by the installer. */
export function systemRun(command, args = []) {
  const child = process.platform === 'win32'
    ? windowsInvocation(command, args)
    : { command, args };
  const result = spawnSync(child.command, child.args, {
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: args[0] === '--version' || (command === 'opencode' && args[0] === 'plugin' && args[1] === 'list') ? 10000 : 120000,
  });
  let error=result.error?.code;
  // cmd.exe itself can run successfully enough to report a missing command
  // as a nonzero exit, not ENOENT. On Windows distinguish a genuinely absent
  // CLI from an installed-but-broken one before allowing file-mode fallback.
  if(process.platform==='win32' && command==='opencode' && args[0]==='--version' && result.status!==0 && !error) {
    const found=spawnSync('where.exe',['opencode'],{encoding:'utf8',shell:false,windowsHide:true,timeout:3000});
    if(found.status===1 && !found.error && !String(found.stdout||'').trim())error='ENOENT';
  }
  return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '', error };
}

export async function execute(argv, deps = {}) {
  const { command, options } = parseArgs(argv);
  const run = deps.run ?? systemRun;
  const change = deps.change ?? changeConfigFile;
  const read = deps.read ?? readConfigText;
  const defaultPath = defaultConfigPath(deps.paths);
  let configPath = options.config || defaultPath;
  if (command === 'help') return { help: USAGE };
  if (command === 'platforms') return { platforms };
  const configOnly = options.method === 'config' && ['install','uninstall'].includes(command);
  const npmOnly = ['install-opencode','uninstall-opencode'].includes(command);
  // Explicit file-mode operations do not depend on a CLI executable.
  const version = configOnly || npmOnly ? {code:null,stdout:'',stderr:''} : run('opencode', ['--version']);
  const cliFound = version.code === 0 && !version.error;
  const versionText = (version.stdout || version.stderr || '').trim();
  const cliMajor = parseOpenCodeMajor(versionText);
  const cliV2 = cliFound && cliMajor >= 2;
  const cliProbeUncertain = Boolean(!configOnly && !npmOnly && version.error !== 'ENOENT' && (!cliFound || !Number.isFinite(cliMajor)));
  if (['install','uninstall'].includes(command) && options.method === 'auto' && cliProbeUncertain) {
    throw new Error('OpenCode CLI version probe was incomplete or unrecognized. No config was changed. Repair the CLI or explicitly use --method config for Desktop-only registration.');
  }
  // The host also supports opencode.json. Do not create an empty jsonc
  // beside an existing json file, or silently edit one of two configs.
  const configFiles = [];
  const configErrors = [];
  if (command === 'doctor' || (['install','uninstall'].includes(command) && (options.method === 'config' || (options.method === 'auto' && !cliV2)))) {
    const candidates = options.config ? [configPath] : [defaultPath, defaultPath.replace(/\.jsonc$/, '.json')];
    for (const file of [...new Set(candidates)]) {
      try {
        const raw = await read(file, 'utf8');
        configFiles.push({path:file,raw});
      } catch (error) {
        if (error.code !== 'ENOENT') configErrors.push({path:file,error:error.message});
      }
    }
    if (!options.config && configFiles.length === 1) configPath = configFiles[0].path;
  }
  if (command === 'doctor') {
    let configConfigured = false;
    let configDisabled = false;
    const configDetails = configFiles.map(({path,raw}) => {
      try {
        const data=parseConfig(raw);
        const entries=data.plugins||[];
        const enabledCount=entries.filter(isEnabledManagedEntry).length;
        const managedCount=entries.filter(isManagedEntry).length;
        const legacyOnly=Object.hasOwn(data,"plugin")&&!Object.hasOwn(data,"plugins");
        const ambiguous=enabledCount>1||(enabledCount===0&&managedCount>1);
        return {path,enabled:enabledCount>0,disabled:managedCount>0&&enabledCount===0,
          legacyOnly,managedCount,
          ...(ambiguous?{error:"Multiple Queue Manager registrations have ambiguous pins/options."}:{})};
      } catch (error) { return {path,error:error.message}; }
    });
    configConfigured = configDetails.some(file=>file.enabled===true);
    configDisabled = !configConfigured && configDetails.some(file=>file.disabled===true);
    const configError = [...configErrors,...configDetails.filter(file=>file.error)].map(file=>file.path+": "+file.error).join("; ") || undefined;
    // The OpenCode plugin manager can register packages independently of our
    // fallback config file. Distinguish that registration from file contents.
    let cliConfigured = null;
    let cliListed = null;
    let cliInventory = cliV2 ? 'unavailable' : 'not-probed';
    if (cliV2) {
      const listing = run('opencode', ['plugin', 'list']);
      if (listing.code === 0 && !listing.error) {
        const parsed=parsePluginListing(listing.stdout);
        cliListed=parsed.listed;
        cliInventory=parsed.recognized?'observed':'unrecognized';
        // The 2.4+ inventory may be incomplete during activation.
        // A negative observation is not a confirmed uninstall.
        if(cliListed===true)cliConfigured=true;
      }
    }
    const configured = configConfigured || cliConfigured === true;
    const registrationStatus=configured?'observed':configError||cliProbeUncertain||cliV2&&cliListed===null?'unknown':configDisabled?'disabled-in-config':'not-observed';
    const configLock=await (deps.inspectConfigLock??inspectConfigEditLease)(configPath);
    const lockNeedsReview=configLock.state!=='not-observed';
    const legacyOnly=configDetails.some(file=>file.legacyOnly);
    return {
      platform: 'opencode',
      cliFound,
      cliVersion: cliFound ? versionText : undefined,
      cliV2,
      cliProbeUncertain,
      configPath,
      configDetails,
      configLock,
      legacyOnly,
      configAmbiguous: !options.config && configFiles.length > 1,
      configured,
      registrationStatus,
      configConfigured,
      configDisabled,
      cliConfigured,
      cliListed,
      cliInventory,
      configError,
      nextStep: lockNeedsReview ? 'Inspect the recorded Queue Manager config lock before using file-mode install/uninstall. Doctor does not remove locks.' : configError ? 'Review the invalid or unreadable config before installing or uninstalling; no file was changed.' : !options.config && configFiles.length > 1 ? 'Both opencode.json and opencode.jsonc exist. Review both registrations; use the native CLI or specify --config PATH for a file edit.' : legacyOnly && !cliV2 ? 'Legacy V1 config detected. Queue Manager requires V2; migrate the config or install OpenCode v2 before registration.' : configured ? undefined : cliProbeUncertain || cliV2 && cliListed===null ? 'The native CLI inventory could not be confirmed. Inspect OpenCode plugin status or explicitly choose config mode before making changes.' : cliV2 ? 'Registration not observed in this config/inventory snapshot. Reload OpenCode and inspect its plugin list before registering again.' : 'Run npx @bybrawe/opencode-queue-manager@latest install to register the plugin in OpenCode.',
    };
  }
  if (command === 'install-opencode' || command === 'uninstall-opencode') {
    const installing = command === 'install-opencode';
    const args = [installing ? 'install' : 'uninstall', '-g', '@opencode/cli'];
    if (!options.yes && !options.dryRun) throw new Error('Explicit --yes is required to change the OpenCode CLI installation');
    if (!installing && !options.dryRun) {
      const owned = run('npm', ['ls', '-g', '@opencode/cli', '--depth=0', '--json']);
      let found = false;
      try {
        const installed=JSON.parse(owned.stdout).dependencies?.['@opencode/cli'];
        found=owned.code===0&&!owned.error&&Boolean(installed&&!installed.missing&&!installed.invalid&&typeof installed.version==='string'&&installed.version.trim());
      } catch { /* no confirmed npm installation */ }
      if (!found) throw new Error('Global npm ownership of OpenCode CLI could not be confirmed; refusing to uninstall a different installation');
    }
    if (options.dryRun) return { changed: true, dryRun: true, command: `npm ${args.join(' ')}`, note: 'Only OpenCode CLI; Desktop is unaffected' };
    const output = run('npm', args);
    if (output.code !== 0) throw new Error(`npm command failed: ${String(output.stderr || output.stdout || '').trim().slice(0, 500) || output.error || 'unknown error'}`);
    return { changed: true, command: `npm ${args.join(' ')}`, note: 'Desktop app and user settings are untouched' };
  }
  if (command === 'update' && (options.method === 'config' || !cliV2)) {
    throw new Error('Update requires OpenCode v2 CLI. Use `opencode plugin update @bybrawe/opencode-queue-manager` or install the OpenCode CLI first.');
  }
  const method = options.method === 'auto' ? (cliV2 ? 'cli' : 'config') : options.method;
  if (method === 'cli' && !cliV2) throw new Error('OpenCode v2 CLI not found. Use --method config for Desktop-only or install the v2 CLI.');
  if (method === 'config') {
    if (configErrors.length) throw new Error('Unable to inspect config: '+configErrors.map(file=>file.path+": "+file.error).join("; "));
    if (!options.config && configFiles.length > 1) throw new Error('Both opencode.json and opencode.jsonc exist. Specify --config PATH or use the official CLI; no file was changed.');
    return { platform: 'opencode', ...(await change({ action: command, configPath, dryRun: options.dryRun, requireSingleConfig: !options.config })) };
  }
  const subcommand = command === 'install' ? 'add' : command === 'uninstall' ? 'remove' : 'update';
  const args = ['plugin', subcommand, PACKAGE];
  if (options.dryRun) return { changed: true, dryRun: true, method: 'cli', command: `opencode ${args.join(' ')}` };
  const output = run('opencode', args);
  if (output.code !== 0) throw new Error(`OpenCode plugin ${subcommand} failed: ${String(output.stderr || output.stdout || '').trim().slice(0, 500) || output.error || 'unknown error'}`);
  return { changed: true, method: 'cli', command: `opencode ${args.join(' ')}`, note: 'Reload OpenCode Desktop/TUI to see plugin changes.' };
}