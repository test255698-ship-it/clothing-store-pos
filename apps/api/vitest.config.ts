import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000, // first run downloads a mongod binary
    // Each file boots its own replica set + bcrypt hashing; running files
    // sequentially keeps the suite deterministic on modest hardware.
    fileParallelism: false,
  },
});
