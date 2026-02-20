import { ensureDependencies, runVenvSync, spawnVenv } from './lib.mjs';

ensureDependencies();

const pipelineResult = runVenvSync(['pipeline/build_dataset.py']);
if (pipelineResult.status !== 0) {
  process.exit(pipelineResult.status ?? 1);
}

const server = spawnVenv(['-m', 'uvicorn', 'main:app', '--host', '0.0.0.0', '--port', '8000', '--reload']);
server.on('exit', (code) => process.exit(code ?? 0));