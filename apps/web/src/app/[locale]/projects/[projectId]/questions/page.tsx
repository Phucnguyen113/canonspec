import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { itemCodeLabel, locTextOrAny, specLanguageLabel, type LocMap } from '@canonspec/shared';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { recordPageView } from '@/lib/usage/record';
import { formatDate } from '@/lib/format-date';
import { withBasePath } from '@/lib/base-path';
import { listQuestionsCore, QUESTION_STATUSES, type QuestionStatus, type QuestionView } from '@/lib/questions/core';
import { answerQuestion, createQuestion, importQuestionAnswers, setQuestionStatus } from '@/lib/actions/questions';
import { SpecText } from '@/components/spec-text';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';
import { QuestionActionForm } from '@/components/question-action-form';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; projectId: string }>;
  searchParams: Promise<{ status?: string | string[] }>;
};

const STATUS_TONE: Record<QuestionStatus, string> = {
  open: 'border-warning-text text-warning-text',
  answered: 'border-accent text-accent-text',
  closed: 'border-line text-ink-faint',
};

/** Q&A with the client (質問管理表): list, ask, record answers, close; Excel out and back in. */
export default async function QuestionsPage({ params, searchParams }: Props) {
  const { locale, projectId } = await params;
  setRequestLocale(locale);
  const { access } = await requireProjectPage(projectId);
  await recordPageView('project-questions', { projectId });
  const t = await getTranslations('Questions');
  const eyebrow = await getTranslations('Eyebrow');
  const nav = await getTranslations('Nav');

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      name: true,
      languages: true,
      primaryLanguage: true,
      screens: {
        orderBy: { screenId: 'asc' },
        select: {
          id: true,
          screenId: true,
          name: true,
          nodes: {
            where: { include: true },
            orderBy: [{ specScope: 'asc' }, { badgeNumber: 'asc' }],
            select: { id: true, specScope: true, badgeNumber: true, ruleNumber: true, externalKey: true, itemName: true },
          },
        },
      },
    },
  });
  if (!project) notFound();
  const canEdit = access.roles.has('editor');
  const lang = project.languages.includes(locale) ? locale : project.primaryLanguage;
  const textIn = (loc: LocMap) => locTextOrAny(loc, lang);

  const raw = (await searchParams).status;
  const wanted = Array.isArray(raw) ? raw[0] : raw;
  const status = (QUESTION_STATUSES as readonly string[]).includes(wanted ?? '') ? (wanted as QuestionStatus) : undefined;
  const all = await listQuestionsCore(projectId);
  const rows = status ? all.filter((q) => q.status === status) : all;
  const counts = Object.fromEntries(QUESTION_STATUSES.map((s) => [s, all.filter((q) => q.status === s).length]));
  const base = `/projects/${projectId}/questions`;
  const order = [project.primaryLanguage, ...project.languages.filter((l) => l !== project.primaryLanguage)];

  const target = (q: QuestionView) =>
    q.item ? `${q.screen?.code ?? ''} ${q.item.code} ${textIn(q.item.name)}` : q.screen ? `${q.screen.code} ${q.screen.name}` : t('projectWide');

  return (
    <div className="shell">
      <ProjectBreadcrumbs projectId={projectId} current={nav('questions')} />

      <div className="page-header">
        <div>
          <p className="eyebrow mb-1.5">{eyebrow('questions')}</p>
          <h1 className="text-xl font-extrabold sm:text-2xl">
            {t('title')} <span className="font-normal text-ink-faint">&mdash; {project.name}</span>
          </h1>
          <p className="mt-2 max-w-3xl text-sm text-ink-muted">{t('intro')}</p>
          <p className="mt-1 text-sm text-ink-faint">{t('counts', counts)}</p>
        </div>
      </div>

      <section className="card mb-6 flex flex-col gap-3 p-4" data-testid="questions-excel">
        <h2 className="text-sm font-semibold">{t('excelTitle')}</h2>
        <div className="flex flex-wrap gap-2">
          <a href={withBasePath(`/${locale}/projects/${projectId}/export/excel?kind=qa&scope=open`)} className="btn btn-outline btn-sm">
            {t('downloadOpen', { count: counts.open })}
          </a>
          <a href={withBasePath(`/${locale}/projects/${projectId}/export/excel?kind=qa`)} className="btn btn-ghost btn-sm">
            {t('download')}
          </a>
        </div>
        {canEdit && (
          <QuestionActionForm action={importQuestionAnswers.bind(null, projectId)} submitLabel={t('import')} importTemplate={t.raw('importResult') as string} buttonClassName="btn btn-outline btn-sm">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-ink-muted">{t('importLabel')}</span>
              <input type="file" name="file" accept=".xlsx" required className="text-sm" />
            </label>
          </QuestionActionForm>
        )}
      </section>

      <nav aria-label={t('colStatus')} className="mb-4 flex flex-wrap gap-2">
        {[undefined, ...QUESTION_STATUSES].map((s) => (
          <Link
            key={s ?? 'all'}
            href={s ? `${base}?status=${s}` : base}
            aria-current={s === status ? 'page' : undefined}
            className={`rounded border px-2.5 py-1 text-sm ${s === status ? 'border-accent bg-accent-soft text-accent-text' : 'border-line text-ink-muted hover:bg-surface-2'}`}
          >
            {s ? `${t(`status.${s}`)} (${counts[s]})` : `${t('filterAll')} (${all.length})`}
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <p className="empty-state mb-6">{status ? t('emptyFiltered') : t('empty')}</p>
      ) : (
        <ul className="mb-8 flex flex-col gap-3">
          {rows.map((q) => (
            <li key={q.id} id={q.code} className="card flex flex-col gap-2 p-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono font-semibold">{q.code}</span>
                <span className={`rounded border px-1.5 py-0.5 text-xs ${STATUS_TONE[q.status]}`}>{t(`status.${q.status}`)}</span>
                {q.priority !== 'normal' && (
                  <span className={`rounded border px-1.5 py-0.5 text-xs ${q.priority === 'high' ? 'border-danger-text text-danger-text' : 'border-line text-ink-faint'}`}>
                    {t('priorityLabel')}: {t(`priority.${q.priority}`)}
                  </span>
                )}
                {q.screen ? (
                  <Link href={`/projects/${projectId}/screens/${q.screen.id}/curate${q.item ? `?item=${q.item.id}` : ''}`} className="link">
                    {target(q)}
                  </Link>
                ) : (
                  <span className="text-ink-muted">{target(q)}</span>
                )}
                <span className="ml-auto text-xs text-ink-faint">
                  {t('askedBy', { name: q.createdVia === 'agent' ? `${q.createdByName ?? ''} (${t('askedByAgent')})` : (q.createdByName ?? '-') })} · {formatDate(q.createdAt, locale)}
                </span>
              </div>
              <dl className="grid gap-1 text-sm">
                {order.map((l) =>
                  (q.body as Record<string, string>)[l] ? (
                    <div key={l} className="flex gap-2">
                      <dt className="w-8 shrink-0 font-mono text-xs text-ink-faint">{l}</dt>
                      <dd className="min-w-0 flex-1">
                        <SpecText text={(q.body as Record<string, string>)[l]} />
                      </dd>
                    </div>
                  ) : null,
                )}
              </dl>
              {Object.values(q.answer).some((a) => a) && (
                <div className="rounded border-l-2 border-accent bg-surface-2 px-3 py-2 text-sm">
                  <p className="mb-1 text-xs text-ink-faint">
                    {t('colAnswer')} — {t('answerBy', { name: q.answeredBy ?? '-', date: q.answeredAt ? formatDate(q.answeredAt, locale) : '-' })}
                  </p>
                  {order.map((l) =>
                    (q.answer as Record<string, string>)[l] ? (
                      <div key={l} className="flex gap-2">
                        <span className="w-8 shrink-0 font-mono text-xs text-ink-faint">{l}</span>
                        <SpecText className="min-w-0 flex-1" text={(q.answer as Record<string, string>)[l]} />
                      </div>
                    ) : null,
                  )}
                </div>
              )}
              {q.resolution && <p className="text-sm text-ink-muted">✓ {q.resolution}</p>}
              {canEdit && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-ink-muted">{q.status === 'closed' ? t('reopen') : `${t('answerTitle')} / ${t('closeTitle')}`}</summary>
                  <div className="mt-3 flex flex-col gap-4">
                    {q.status !== 'closed' && (
                      <QuestionActionForm action={answerQuestion.bind(null, q.id)} submitLabel={t('saveAnswer')} okText={{ template: t.raw('answered') as string }}>
                        {order.map((l) => (
                          <label key={l} className="flex flex-col gap-1">
                            <span className="text-ink-muted">{t('answerLabel', { language: specLanguageLabel(l) })}</span>
                            <textarea name={`answer.${l}`} rows={2} className="input" defaultValue={(q.answer as Record<string, string>)[l] ?? ''} />
                          </label>
                        ))}
                        <div className="flex flex-wrap gap-3">
                          <label className="flex flex-col gap-1">
                            <span className="text-ink-muted">{t('answeredBy')}</span>
                            <input name="answeredBy" className="input input-sm" defaultValue={q.answeredBy ?? ''} />
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-ink-muted">{t('answeredAt')}</span>
                            <input type="date" name="answeredAt" className="input input-sm" />
                          </label>
                        </div>
                      </QuestionActionForm>
                    )}
                    {q.status === 'closed' ? (
                      <QuestionActionForm action={setQuestionStatus.bind(null, q.id)} submitLabel={t('reopen')} okText={{ template: t.raw('statusSaved') as string }} buttonClassName="btn btn-outline btn-sm">
                        <input type="hidden" name="status" value="open" />
                      </QuestionActionForm>
                    ) : (
                      <QuestionActionForm action={setQuestionStatus.bind(null, q.id)} submitLabel={t('close')} okText={{ template: t.raw('statusSaved') as string }} buttonClassName="btn btn-outline btn-sm">
                        <input type="hidden" name="status" value="closed" />
                        <label className="flex flex-col gap-1">
                          <span className="text-ink-muted">{t('resolution')}</span>
                          <input name="resolution" className="input" required />
                        </label>
                      </QuestionActionForm>
                    )}
                  </div>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}

      {canEdit ? (
        <section className="card flex flex-col gap-3 p-4" data-testid="new-question">
          <h2 className="text-sm font-semibold">{t('newTitle')}</h2>
          <QuestionActionForm action={createQuestion.bind(null, projectId)} submitLabel={t('create')} okText={{ template: t.raw('created') as string }}>
            {order.map((l) => (
              <label key={l} className="flex flex-col gap-1 text-sm">
                <span className="text-ink-muted">{t('bodyLabel', { language: specLanguageLabel(l) })}</span>
                <textarea name={`body.${l}`} rows={2} className="input" />
              </label>
            ))}
            <div className="flex flex-wrap gap-3 text-sm">
              <label className="flex flex-col gap-1">
                <span className="text-ink-muted">{t('targetLabel')}</span>
                <select name="target" className="input input-sm max-w-md">
                  <option value="">{t('projectWide')}</option>
                  {project.screens.map((s) => (
                    <optgroup key={s.id} label={`${s.screenId} ${s.name}`}>
                      <option value={`screen:${s.id}`}>{`${s.screenId} ${s.name}`}</option>
                      {s.nodes.map((n) => (
                        <option key={n.id} value={`node:${n.id}`}>
                          {`${s.screenId} ${itemCodeLabel({ specScope: n.specScope, badge: n.badgeNumber, ruleNumber: n.ruleNumber, externalKey: n.externalKey })} ${textIn(n.itemName as LocMap)}`}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ink-muted">{t('priorityLabel')}</span>
                <select name="priority" defaultValue="normal" className="input input-sm">
                  {(['high', 'normal', 'low'] as const).map((p) => (
                    <option key={p} value={p}>
                      {t(`priority.${p}`)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </QuestionActionForm>
        </section>
      ) : (
        <p className="text-sm text-ink-faint">{t('readOnly')}</p>
      )}
    </div>
  );
}
