// Kept out of lib/actions/project-access.ts: a 'use server' module may only export async functions,
// so a constant exported from there breaks the Next build of any client importer.
// Stable codes, not sentences: the access section maps them to translated labels.
export const ACCESS_ERROR = {
  lastMaintainer: 'last-maintainer',
  unknownRole: 'unknown-role',
  unknownUser: 'unknown-user',
  unknownTeam: 'unknown-team',
  forbidden: 'forbidden',
  notFound: 'not-found',
} as const;

export type AccessErrorCode = (typeof ACCESS_ERROR)[keyof typeof ACCESS_ERROR];
