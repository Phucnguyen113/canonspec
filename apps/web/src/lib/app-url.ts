import 'server-only';
import { parseAppUrlBase, type AppUrlBase } from '@screen-spec/shared';

// Read per call, not cached at module load: tests and deployments set the env before the server
// starts, but a module-level constant would freeze whatever was present at first import.
export function appUrlBase(): AppUrlBase {
  return parseAppUrlBase(process.env.NEXTAUTH_URL, process.env.NEXT_PUBLIC_BASE_PATH);
}
