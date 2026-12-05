#!/usr/bin/env node
import { execute } from '../src/installer/cli.mjs';

const args = process.argv.slice(2);
try {
  const result = await execute(args);
  if (args.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else if (result.help) process.stdout.write(result.help);
  else console.log(JSON.stringify(result, null, 2));
} catch (error) {
  const message=error instanceof Error?error.message:String(error);
  if(args.includes("--json"))console.log(JSON.stringify({ok:false,error:message}));
  else console.error(`OpenCode Queue Manager: ${message}`);
  process.exitCode = 1;
}
