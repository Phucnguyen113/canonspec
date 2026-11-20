// `export_spec_files` (2026-11-18-canonspec-sync): one project's spec rendered as repository
// Markdown files. The `canonspec sync` CLI calls it once per project and writes the files under
// `.canonspec/spec/`; the files are a read-only copy, so the tool never writes anything.
import 'server-only';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { renderRepoSpecFiles } from '@canonspec/shared';
import type { SessionUser } from '@/lib/auth-guard';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { makeToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { idSchema } from '@/lib/mcp/write-schemas';
import { loadRepoSpecInput } from '@/lib/spec-sync/load-repo-spec-input';

export function registerSyncTools(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor);
  server.registerTool(
    'export_spec_files',
    {
      title: 'Export a project spec as repository files',
      description:
        'Returns a project\'s whole spec as Markdown files (`README.md`, `_shared.md`, one file per screen, `changes/CR-<n>.md` per change request), as `{ path, content }` with paths relative to the spec folder. ' +
        'The files are a read-only copy for the repository: to put them in the repo, run `canonspec sync` instead of writing them by hand. ' +
        'The output is deterministic: the same spec gives the same files.',
      inputSchema: z.object({ projectId: idSchema.describe('A project id from list_projects[].id.') }),
      outputSchema: z.object({
        projectName: z.string(),
        folderName: z.string(),
        files: z.array(z.object({ path: z.string(), content: z.string() })),
      }),
      annotations: { readOnlyHint: true },
    },
    async (input) =>
      guard('export_spec_files', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
        if (!gate.ok) return gate.result;
        const loaded = await loadRepoSpecInput(input.projectId);
        if (!loaded) return businessError('unknown project id');
        const sc = {
          projectName: loaded.input.project.name,
          folderName: loaded.folderName,
          files: renderRepoSpecFiles(loaded.input),
        };
        return { content: [{ type: 'text', text: JSON.stringify(sc) }], structuredContent: sc };
      }),
  );
}
