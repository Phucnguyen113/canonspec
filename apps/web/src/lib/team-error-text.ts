import { TEAM_ERROR } from '@/lib/team-errors';

export type TeamErrorLabels = {
  errorNameRequired: string;
  errorNameTaken: string;
  errorUnknownUser: string;
  errorLeadRemoval: string;
  errorNotFound: string;
  errorForbidden: string;
};

/** Code -> translated label. Unknown text (e.g. a thrown message) is shown as is, not hidden behind a guess. */
export const teamErrorText = (code: string, labels: TeamErrorLabels): string =>
  ({
    [TEAM_ERROR.nameRequired]: labels.errorNameRequired,
    [TEAM_ERROR.nameTaken]: labels.errorNameTaken,
    [TEAM_ERROR.unknownUser]: labels.errorUnknownUser,
    [TEAM_ERROR.leadRemoval]: labels.errorLeadRemoval,
    [TEAM_ERROR.notFound]: labels.errorNotFound,
    [TEAM_ERROR.forbidden]: labels.errorForbidden,
  })[code] ?? code;
