import { zipSync } from 'fflate';
import { getOptionalSession } from '@/lib/auth-guard';
import { readPluginBundle, rebaseBundle } from '@/lib/figma-plugin-dist';

const FOLDER = 'screen-spec';

// The Figma plugin as a zip, for "Import plugin from manifest" in Figma desktop. Signed-in users
// only, like every other file this app serves: the build carries this server's URL.
export async function GET() {
  const user = await getOptionalSession();
  if (!user) {
    return new Response('Unauthorized', { status: 401 });
  }

  const bundle = await readPluginBundle();
  if (!bundle) {
    return new Response('The Figma plugin has not been built on this server.', { status: 404 });
  }

  const buildOrigin = process.env.FIGMA_PLUGIN_BUILD_ORIGIN;
  const files = buildOrigin ? rebaseBundle(bundle.files, buildOrigin, new URL(process.env.NEXTAUTH_URL ?? '').origin) : bundle.files;
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([name, bytes]) => [`${FOLDER}/${name}`, bytes])));
  const { version, buildId } = bundle.info;
  return new Response(zip, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${FOLDER}-${version}-${buildId}.zip"`,
      'Cache-Control': 'private, no-cache',
    },
  });
}
