// Platform and Node version check. No imports: bin/canonspec.mjs loads this before anything else.
// Returns the message to show, or null when this machine can run canonspec.
// Windows on ARM is checked first, so it gets the team-setup pointer even with an old Node.
export function platformProblem({ platform, arch, nodeVersion, execPath }) {
  if (platform === 'win32' && arch !== 'x64') {
    return `canonspec runs on Windows x64 only; this machine is Windows ${arch}. Connect to a team server instead (the canonspec-setup skill, team setup).`;
  }
  // The floor matches engines in package.json.
  const [major, minor] = nodeVersion.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12)) {
    return `canonspec needs Node 22.12 or newer, but it was started with Node ${nodeVersion} (${execPath}). ` +
      'Switch to Node 22.12 or newer, then restart this terminal or your coding agent. Or run the canonspec-setup skill again.';
  }
  return null;
}
