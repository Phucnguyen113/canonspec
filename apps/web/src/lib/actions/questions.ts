'use server';

// Q&A server actions (2026-11-20-offshore-pivot-design, part 2): the web half of the questions the
// agent also writes over MCP. Every write needs the editor role on the question's project.
import { revalidatePath } from 'next/cache';
import { tryAuthorize } from '@/lib/project-access';
import { withUsage } from '@/lib/usage/with-usage';
import { prisma } from '@/lib/prisma';
import {
  answerQuestionCore,
  createQuestionsCore,
  QUESTION_PRIORITIES,
  QuestionError,
  setQuestionStatusCore,
  type QuestionPriority,
} from '@/lib/questions/core';
import { importAnswersCore } from '@/lib/questions/import-answers';

export type QuestionFormState = { status: 'idle' } | { status: 'error'; message: string } | { status: 'ok'; message: string };

const str = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

async function finish(projectId: string, fn: () => Promise<string>): Promise<QuestionFormState> {
  try {
    const message = await fn();
    revalidatePath(`/[locale]/projects/${projectId}/questions`, 'page');
    return { status: 'ok', message };
  } catch (e) {
    if (e instanceof QuestionError) return { status: 'error', message: e.message };
    throw e;
  }
}

export const createQuestion = withUsage('createQuestion', async (projectId: string, _prev: QuestionFormState, form: FormData): Promise<QuestionFormState> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { status: 'error', message: auth.error };
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { languages: true } });
  const body = Object.fromEntries((project?.languages ?? []).map((lang) => [lang, str(form, `body.${lang}`)]));
  const target = str(form, 'target');
  const [kind, id] = target.includes(':') ? target.split(':') : ['', ''];
  const priority = str(form, 'priority');
  return finish(projectId, async () => {
    const [q] = await createQuestionsCore({ actorId: auth.user.id, via: 'ui' }, projectId, [
      {
        body,
        screenId: kind === 'screen' ? id : null,
        nodeId: kind === 'node' ? id : null,
        priority: (QUESTION_PRIORITIES as readonly string[]).includes(priority) ? (priority as QuestionPriority) : 'normal',
      },
    ]);
    return q!.code;
  });
});

export const answerQuestion = withUsage('answerQuestion', async (questionId: string, _prev: QuestionFormState, form: FormData): Promise<QuestionFormState> => {
  const auth = await tryAuthorize({ questionId }, ['editor']);
  if (!auth.ok) return { status: 'error', message: auth.error };
  const projectId = auth.access.projectId;
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { languages: true } });
  const answer = Object.fromEntries((project?.languages ?? []).map((lang) => [lang, str(form, `answer.${lang}`)]).filter(([, t]) => t));
  const date = str(form, 'answeredAt');
  return finish(projectId, async () => {
    const q = await answerQuestionCore(projectId, questionId, {
      answer,
      answeredBy: str(form, 'answeredBy') || null,
      answeredAt: /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T12:00:00`) : null,
    });
    return q.code;
  });
});

export const setQuestionStatus = withUsage('setQuestionStatus', async (questionId: string, _prev: QuestionFormState, form: FormData): Promise<QuestionFormState> => {
  const auth = await tryAuthorize({ questionId }, ['editor']);
  if (!auth.ok) return { status: 'error', message: auth.error };
  const projectId = auth.access.projectId;
  const status = str(form, 'status') === 'open' ? 'open' : 'closed';
  return finish(projectId, async () => {
    const q = await setQuestionStatusCore(projectId, questionId, {
      status,
      ...(status === 'closed' ? { resolution: str(form, 'resolution') || null } : {}),
    });
    return q.code;
  });
});

export const importQuestionAnswers = withUsage('importQuestionAnswers', async (projectId: string, _prev: QuestionFormState, form: FormData): Promise<QuestionFormState> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { status: 'error', message: auth.error };
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return { status: 'error', message: 'Choose the Excel file the client sent back.' };
  const buffer = Buffer.from(await file.arrayBuffer());
  return finish(projectId, async () => {
    const r = await importAnswersCore(projectId, buffer);
    return JSON.stringify(r);
  });
});
