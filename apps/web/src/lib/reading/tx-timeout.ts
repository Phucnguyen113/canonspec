// How long a transaction over the reading layer may run: a real screen (hundreds of source pieces)
// takes longer than Prisma's default 5 s.
export const TX_TIMEOUT_MS = 60_000;
