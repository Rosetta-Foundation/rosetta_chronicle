/** @type {import('jest').Config} */
module.exports = {
  // @swc/jest transpiles only (no per-file type-check); type-checking is the
  // build's job (`tsc`, TypeScript 7 native). legacyDecorator+decoratorMetadata
  // mirror the tsconfig flags InversifyJS requires.
  transform: {
    '^.+\\.ts$': [
      '@swc/jest',
      {
        jsc: {
          parser: { syntax: 'typescript', decorators: true },
          transform: { legacyDecorator: true, decoratorMetadata: true },
          target: 'es2022',
        },
        module: { type: 'commonjs' },
      },
    ],
  },
  globalSetup: '<rootDir>/scripts/jest-build.cjs',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts', '**/*.test.ts'],
  coverageProvider: 'v8',
  // src/bin/cli.ts is excluded from the coverage metric, not from testing: the
  // CLI is exercised end-to-end in cli.test.ts via child_process against the
  // built artifact, which V8 in-process coverage cannot attribute.
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.test.ts', '!src/bin/**'],
  // New portable-evidence modules must stay above 90% when coverage
  // is collected (`bun run test:coverage`). CLI wiring is covered by
  // child_process e2e tests and excluded from this metric with src/bin.
  coverageThreshold: {
    './src/evidence-backup.handler.ts': {
      branches: 90,
      functions: 90,
      lines: 90,
      statements: 90,
    },
    './src/services/evidence-backup.service.ts': {
      branches: 90,
      functions: 90,
      lines: 90,
      statements: 90,
    },
    './src/repositories/evidence-backup-bundle.repository.ts': {
      branches: 90,
      functions: 90,
      lines: 90,
      statements: 90,
    },
    './src/repositories/private-exclusive-file.repository.ts': {
      branches: 90,
      functions: 90,
      lines: 90,
      statements: 90,
    },
    './src/utils/evidence-backup.utils.ts': {
      branches: 90,
      functions: 90,
      lines: 90,
      statements: 90,
    },
  },
};
