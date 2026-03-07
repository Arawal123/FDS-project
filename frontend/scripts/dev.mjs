import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(scriptsDir, '..');
const npmCommand = 'npm';
const useShell = process.platform === 'win32';
const nodeModulesDir = path.join(frontendDir, 'node_modules');
const lockPath = path.join(frontendDir, 'package-lock.json');
const packagePath = path.join(frontendDir, 'package.json');
const stampPath = path.join(nodeModulesDir, '.deps.sha256');

function hashFromFile(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function runNpm(args) {
  const result = spawnSync(npmCommand, args, {
    cwd: frontendDir,
    stdio: 'inherit',
    shell: useShell
  });

  if (result.error) {
    throw result.error;
  }

  return result;
}

function ensurePortIsFree(port) {
  if (!Number.isInteger(port) || port <= 0) {
    return;
  }

  if (process.platform === 'win32') {
    const result = spawnSync('cmd', ['/d', '/s', '/c', `netstat -ano -p tcp | findstr :${port}`], {
      cwd: frontendDir,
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
        cwd: frontendDir,
        stdio: 'ignore'
      });
    }
    return;
  }

  spawnSync('bash', ['-lc', `lsof -ti tcp:${port} | xargs -r kill -9`], {
    cwd: frontendDir,
    stdio: 'ignore'
  });
}

function ensureNodeDependencies() {
  const sourceForHash = existsSync(lockPath) ? lockPath : packagePath;
  const currentHash = hashFromFile(sourceForHash);
  const previousHash = existsSync(stampPath) ? readFileSync(stampPath, 'utf8').trim() : '';

  if (existsSync(nodeModulesDir) && previousHash === currentHash) {
    return;
  }

  const installResult = runNpm(['install']);
  if (installResult.status !== 0) {
    process.exit(installResult.status ?? 1);
  }

  mkdirSync(nodeModulesDir, { recursive: true });
  writeFileSync(stampPath, currentHash);
}

ensureNodeDependencies();
ensurePortIsFree(5173);

const devServer = spawn(npmCommand, ['run', 'dev:raw'], {
  cwd: frontendDir,
  stdio: 'inherit',
  shell: useShell
});

devServer.on('exit', (code) => process.exit(code ?? 0));
