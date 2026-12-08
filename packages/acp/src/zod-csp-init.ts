const globalWithZod = globalThis as typeof globalThis & {
  __zod_globalConfig?: { jitless?: boolean };
};

globalWithZod.__zod_globalConfig ??= {};
globalWithZod.__zod_globalConfig.jitless = true;

export const ZOD_JITLESS_INITIALIZED = true;
