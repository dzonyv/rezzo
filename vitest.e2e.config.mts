import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.ts'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    // expect.poll waits for the app to react, often through IPC, a worker or a file; one second (the default) is too short on a busy CI runner.
    expect: { poll: { timeout: 10_000 } },
  },
});
