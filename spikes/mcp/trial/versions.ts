import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { findCodex, type Client } from '../clients.ts';
import { loadJson, trialDir } from './episode.ts';

export async function versionOf(client: Client): Promise<string> {
  const [command, ...args] = client === 'claude' ? ['claude'] : findCodex();
  return (await promisify(execFile)(command!, [...args, '--version'])).stdout.trim();
}

/** The client's version, if isolation.ts found nothing wrong with it. */
export async function checkedVersion(client: Client): Promise<string> {
  const version = await versionOf(client);
  const checked = await loadJson<Record<Client, string>>(path.join(trialDir, 'isolation.json')).catch(() => null);
  if (checked?.[client] !== version) throw new Error(`${version} wasn't checked: run node mcp/trial/isolation.ts first`);
  return version;
}
