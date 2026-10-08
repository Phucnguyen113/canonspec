// Which Figma plugin build is current. The plugin's build script writes dist/version.json; the
// web app offers that build for download and reports it on /api/plugin/me, and the running plugin
// compares its own build id against it.

export interface PluginBuildInfo {
  /** apps/figma-plugin/package.json `version`, bumped by hand -- for people to read. */
  version: string;
  /** Hash of the built files, so it changes with every code change even without a version bump. */
  buildId: string;
  /** ISO timestamp of the build; not part of buildId. */
  builtAt: string;
}

export function formatPluginVersion(info: Pick<PluginBuildInfo, 'version' | 'buildId'>): string {
  return `${info.version} (${info.buildId})`;
}

/** Build ids decide it, not version numbers: a forgotten bump must still read as out of date. */
export function isPluginOutdated(runningBuildId: string, latest: Pick<PluginBuildInfo, 'buildId'> | null): boolean {
  return latest !== null && latest.buildId !== runningBuildId;
}
