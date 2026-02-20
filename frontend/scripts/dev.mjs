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

const devServer = spawn(npmCommand, ['run', 'dev:raw'], {
  cwd: frontendDir,
  stdio: 'inherit',
  shell: useShell
});

devServer.on('exit', (code) => process.exit(code ?? 0));
