// Vitest alias target for the `server-only` package (vitest.config.ts). The real package
// throws unconditionally outside Next's "react-server" webpack resolve condition, which is
// exactly the plain-Node environment vitest runs in -- so every `import 'server-only'` in a
// module this harness imports (prisma.ts, build-input.ts, the spec-write cores) must resolve
// here instead. No-op on purpose: this harness's whole point is exercising real Prisma writes,
// not enforcing the server/client boundary `server-only` exists for.
export {};
