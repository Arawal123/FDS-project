import { ensureDependencies, spawnVenv } from './lib.mjs';

ensureDependencies();

const server = spawnVenv(['-m', 'uvicorn', 'main:app', '--host', '0.0.0.0', '--port', '8000', '--reload']);
server.on('exit', (code) => process.exit(code ?? 0));