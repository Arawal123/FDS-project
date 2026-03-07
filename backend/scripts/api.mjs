import { ensureDependencies, ensurePortIsFree, spawnVenv } from './lib.mjs';

ensureDependencies();
ensurePortIsFree(8000);

const server = spawnVenv(['-m', 'uvicorn', 'main:app', '--host', '0.0.0.0', '--port', '8000']);
server.on('exit', (code) => process.exit(code ?? 0));
