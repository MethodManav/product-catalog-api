import { spawnSync } from 'child_process';
import path from 'path';

interface VerifyStep {
  title: string;
  command: string;
  args: string[];
  hint?: string;
}

const PROJECT_ROOT = path.resolve(__dirname, '..');

function runStep(stepNumber: number, totalSteps: number, step: VerifyStep): void {
  console.log(`\n[${stepNumber}/${totalSteps}] ${step.title}`);
  console.log(`> ${step.command} ${step.args.join(' ')}\n`);

  const result = spawnSync(step.command, step.args, {
    cwd: PROJECT_ROOT,
    stdio: 'inherit',
  });

  if (result.error) {
    console.error(`\n[ERROR] Step ${stepNumber} failed to start: ${result.error.message}`);
    if (step.hint) {
      console.error(`Hint: ${step.hint}`);
    }
    process.exit(1);
  }

  if (result.status !== 0) {
    console.error(
      `\n[ERROR] Step ${stepNumber} ("${step.title}") failed with exit code ${result.status ?? 1}.`
    );
    if (step.hint) {
      console.error(`Hint: ${step.hint}`);
    }
    process.exit(result.status ?? 1);
  }
}

function ensureDockerRunning(): void {
  const check = spawnSync('docker', ['info'], {
    cwd: PROJECT_ROOT,
    stdio: 'ignore',
  });

  if (check.error || check.status !== 0) {
    console.error(
      '\n[ERROR] Docker does not appear to be running or accessible.\n' +
        'Please start Docker Desktop and wait until it is ready, then re-run "npm run verify".'
    );
    process.exit(1);
  }
}

function main(): void {
  console.log('=== Product Catalog API: Full Verification Workflow ===');

  ensureDockerRunning();

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

  const steps: VerifyStep[] = [
    {
      title: 'Start Docker Compose services and wait for health checks',
      command: 'docker',
      args: ['compose', 'up', '-d', '--wait'],
      hint: 'Check container logs with "docker compose logs" if a service failed to become healthy.',
    },
    {
      title: 'Seed MongoDB only if the database is empty',
      command: 'docker',
      args: ['compose', 'exec', '-T', 'api', 'npm', 'run', 'seed', '--', '--if-empty'],
      hint: 'Ensure catalog-api and catalog-mongo are running and reachable.',
    },
    {
      title: 'Run automated test suite (Vitest + Supertest)',
      command: npmCmd,
      args: ['test'],
      hint: 'Verify MongoDB (localhost:27017) and Redis (localhost:6379) ports are exposed and healthy.',
    },
    {
      title: 'Run API load test and display cache/database metrics',
      command: npmCmd,
      args: ['run', 'load-test'],
      hint: 'Ensure catalog-api is listening on http://localhost:3000 and products are seeded.',
    },
    {
      title: 'Display final Docker container CPU and memory snapshot',
      command: 'docker',
      args: [
        'stats',
        '--no-stream',
        '--format',
        'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.NetIO}}',
        'catalog-api',
        'catalog-redis',
        'catalog-mongo',
      ],
    },
  ];

  steps.forEach((step, index) => {
    runStep(index + 1, steps.length, step);
  });

  console.log('\n=== Verification completed successfully ===');
}

main();

