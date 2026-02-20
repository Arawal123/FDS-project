import { ensureDependencies, runVenvSync } from './lib.mjs';

ensureDependencies();

const pipelineResult = runVenvSync(['pipeline/build_dataset.py']);
process.exit(pipelineResult.status ?? 1);