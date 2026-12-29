// node --import ./src/swap.ts: every import of PGlite gets the class above instead.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== '@electric-sql/pglite') return next(specifier, context);
    return { url: new URL('./pglite-on-postgres.ts', import.meta.url).href, shortCircuit: true };
  },
});
