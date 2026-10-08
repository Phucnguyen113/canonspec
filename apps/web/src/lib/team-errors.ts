// Kept out of lib/actions/teams.ts ('use server' modules may only export async functions) and out of
// lib/team-access.ts ('server-only', so client components could not import it).
// Stable codes, not sentences: the team components map them to translated labels (same pattern
// as ACCESS_ERROR in lib/project-access-errors.ts).
export const TEAM_ERROR = {
  nameRequired: 'name-required',
  nameTaken: 'name-taken',
  unknownUser: 'unknown-user',
  leadRemoval: 'lead-removal',
  notFound: 'not-found',
  forbidden: 'forbidden',
} as const;

export type TeamErrorCode = (typeof TEAM_ERROR)[keyof typeof TEAM_ERROR];

