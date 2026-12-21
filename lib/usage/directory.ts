// The web runner sets PANDA_RELEASE_SHA and mounts the existing Next.js cache
// volume. An explicit empty directory setting disables the file backend.
export function usageDirectory(env: NodeJS.ProcessEnv = process.env) {
  if (env.PANDA_USAGE_DIRECTORY !== undefined) return env.PANDA_USAGE_DIRECTORY || null;
  return env.NODE_ENV === "production" && env.PANDA_RELEASE_SHA
    ? "/app/.next/cache/panda-usage"
    : null;
}
