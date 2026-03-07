import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
export const backendDir = path.resolve(scriptsDir, '..');
const venvDir = path.join(backendDir, '.venv');
export const venvPython = process.platform === 'win32'
  ? path.join(venvDir, 'Scripts', 'python.exe')
  : path.join(venvDir, 'bin', 'python');

function runSync(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: backendDir,
    stdio: 'inherit',
    ...options
  });

  if (result.error) {
    throw result.error;
  }

  return result;
}

function detectPythonLauncher() {
  const candidates = process.platform === 'win32'
    ? [
        { command: 'py', args: ['-3'] },
        { command: 'python', args: [] }
      ]
    : [
        { command: 'python3', args: [] },
        { command: 'python', args: [] }
      ];

  for (const candidate of candidates) {
    const probe = spawnSync(candidate.command, [...candidate.args, '--version'], {
      cwd: backendDir,
      stdio: 'ignore'
    });

    if (probe.status === 0) {
      return candidate;
    }
  }

  throw new Error('Python 3 was not found. Install Python 3 and retry.');
}

export function ensureVenv() {
  if (existsSync(venvPython)) {
    return;
  }

  const launcher = detectPythonLauncher();
  const createResult = runSync(launcher.command, [...launcher.args, '-m', 'venv', '.venv']);

  if (createResult.status !== 0) {
    process.exit(createResult.status ?? 1);
  }
}

function requirementsHash() {
  const requirementsPath = path.join(backendDir, 'requirements.txt');
  const content = readFileSync(requirementsPath, 'utf8');
  return createHash('sha256').update(content).digest('hex');
}

export function ensureDependencies() {
  ensureVenv();

  const stampPath = path.join(venvDir, '.requirements.sha256');
  const currentHash = requirementsHash();
  const previousHash = existsSync(stampPath) ? readFileSync(stampPath, 'utf8').trim() : '';

  if (previousHash === currentHash) {
    return;
  }

  const pipUpgrade = runVenvSync(['-m', 'pip', 'install', '--upgrade', 'pip']);
  if (pipUpgrade.status !== 0) {
    process.exit(pipUpgrade.status ?? 1);
  }

  const pipInstall = runVenvSync(['-m', 'pip', 'install', '-r', 'requirements.txt']);
  if (pipInstall.status !== 0) {
    process.exit(pipInstall.status ?? 1);
  }

  writeFileSync(stampPath, currentHash);
}

export function runVenvSync(args, options = {}) {
  return runSync(venvPython, args, options);
}

export function spawnVenv(args, options = {}) {
  return spawn(venvPython, args, {
    cwd: backendDir,
    stdio: 'inherit',
    ...options
  });
}

export function ensurePortIsFree(port) {
  if (!Number.isInteger(port) || port <= 0) {
    return;
  }

  if (process.platform === 'win32') {
    const result = spawnSync('cmd', ['/d', '/s', '/c', `netstat -ano -p tcp | findstr :${port}`], {
      cwd: backendDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });

    const output = result.stdout || '';
    const processIds = new Set();
    for (const rawLine of output.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || !line.includes('LISTENING')) {
        continue;
      }

      const tokens = line.split(/\s+/);
      const pid = tokens[tokens.length - 1];
      if (/^\d+$/.test(pid)) {
        processIds.add(pid);
      }
    }

    for (const pid of processIds) {
      spawnSync('taskkill', ['/PID', pid, '/T', '/F'], {
        cwd: backendDir,
        stdio: 'ignore'
      });
    }
    return;
  }

  spawnSync('bash', ['-lc', `lsof -ti tcp:${port} | xargs -r kill -9`], {
    cwd: backendDir,
    stdio: 'ignore'
  });
}
