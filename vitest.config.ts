import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        include: ['tests/**/*.test.ts'],
        // The PK engine fixtures simulate multi-week concentration grids; the
        // numerically heavy calibration cases need more than the 5 s default.
        testTimeout: 20000,
    },
});
