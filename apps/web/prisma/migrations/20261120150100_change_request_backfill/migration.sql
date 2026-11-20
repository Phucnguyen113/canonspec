-- Backfill: wrap every subject that was approved once and is now draft/review (i.e. reopened
-- before change requests existed) in a one-member 'reopen' change request, so the rule "a
-- reopened subject belongs to an open CR" holds from day one. Nothing language-specific is
-- stored: ChangeRequestEvent.data = {"backfill": true} is rendered localized by the UI.
-- baseline stays NULL (no pre-reopen content survives). Idempotent: a target that already holds
-- an open lock key is skipped, and the per-project counter is bumped by what was inserted.
-- One statement per subject kind; each is a single statement of data-modifying CTEs.
-- createdVia / addedVia / the event's via: the latest reopen's via for screens (ReviewEvent.via);
-- 'ui' (the column default) for flows and overviews -- NarrativeReviewEvent records no via.

-- Screens
WITH targets AS (
    SELECT s."id", s."projectId", s."screenId" AS "code",
           COALESCE(NULLIF(btrim(s."name"), ''), s."screenId") AS "name",
           s."status",
           COALESCE(
               (SELECT e."actorId" FROM "ReviewEvent" e WHERE e."screenId" = s."id" AND e."action" = 'reopen' ORDER BY e."createdAt" DESC, e."id" DESC LIMIT 1),
               (SELECT e."actorId" FROM "ReviewEvent" e WHERE e."screenId" = s."id" AND e."action" = 'approve' ORDER BY e."createdAt" DESC, e."id" DESC LIMIT 1)
           ) AS "actorId",
           COALESCE(
               (SELECT e."via" FROM "ReviewEvent" e WHERE e."screenId" = s."id" AND e."action" = 'reopen' ORDER BY e."createdAt" DESC, e."id" DESC LIMIT 1),
               'ui'
           ) AS "via"
    FROM "Screen" s
    WHERE s."status" IN ('draft', 'review')
      AND EXISTS (SELECT 1 FROM "ReviewEvent" e WHERE e."screenId" = s."id" AND e."action" = 'approve')
      AND NOT EXISTS (SELECT 1 FROM "ChangeRequestMember" m WHERE m."openLockKey" = 'screen:' || s."id")
), numbered AS MATERIALIZED (
    SELECT t.*, gen_random_uuid()::text AS "crId", gen_random_uuid()::text AS "memberId", gen_random_uuid()::text AS "eventId",
           p."nextChangeRequestNumber" + ROW_NUMBER() OVER (PARTITION BY t."projectId" ORDER BY t."id") - 1 AS "number"
    FROM targets t JOIN "Project" p ON p."id" = t."projectId"
), crs AS (
    INSERT INTO "ChangeRequest" ("id", "projectId", "number", "title", "reason", "status", "kind", "createdById", "createdVia", "updatedAt")
    SELECT "crId", "projectId", "number", "name", '', CASE WHEN "status" = 'review' THEN 'in_review' ELSE 'open' END, 'reopen', "actorId", "via", CURRENT_TIMESTAMP
    FROM numbered
    RETURNING "id"
), members AS (
    INSERT INTO "ChangeRequestMember" ("id", "changeRequestId", "kind", "targetId", "targetCode", "targetName", "baseline", "openLockKey", "addedById", "addedVia")
    SELECT "memberId", "crId", 'screen', "id", "code", "name", NULL, 'screen:' || "id", "actorId", "via" FROM numbered
    RETURNING "id"
), events AS (
    INSERT INTO "ChangeRequestEvent" ("id", "changeRequestId", "action", "data", "actorId", "via")
    SELECT "eventId", "crId", 'created', '{"backfill": true}'::jsonb, "actorId", "via" FROM numbered
    RETURNING "id"
)
UPDATE "Project" p SET "nextChangeRequestNumber" = p."nextChangeRequestNumber" + n."cnt"
FROM (SELECT "projectId", COUNT(*)::int AS "cnt" FROM numbered GROUP BY "projectId") n
WHERE p."id" = n."projectId";

-- Flows
WITH targets AS (
    SELECT f."id", f."projectId", f."code",
           -- Flow.name is a {language: text} object. Anything else (a bare string, a number, null)
           -- must not abort the rollout: jsonb_each_text raises on a non-object, hence the CASE.
           -- The fallback language is the first by key, so reruns pick the same name.
           COALESCE(
               CASE jsonb_typeof(f."name")
                   WHEN 'object' THEN COALESCE(
                       NULLIF(btrim(f."name" ->> pr."primaryLanguage"), ''),
                       (SELECT v."value" FROM jsonb_each_text(f."name") v WHERE btrim(v."value") <> '' ORDER BY v."key" LIMIT 1)
                   )
                   WHEN 'string' THEN NULLIF(btrim(f."name" #>> '{}'), '')
               END,
               f."code"
           ) AS "name",
           f."status",
           COALESCE(
               (SELECT e."actorId" FROM "NarrativeReviewEvent" e WHERE e."flowId" = f."id" AND e."action" = 'reopen' ORDER BY e."createdAt" DESC, e."id" DESC LIMIT 1),
               (SELECT e."actorId" FROM "NarrativeReviewEvent" e WHERE e."flowId" = f."id" AND e."action" = 'approve' ORDER BY e."createdAt" DESC, e."id" DESC LIMIT 1)
           ) AS "actorId"
    FROM "Flow" f JOIN "Project" pr ON pr."id" = f."projectId"
    WHERE f."status" IN ('draft', 'review')
      AND EXISTS (SELECT 1 FROM "NarrativeReviewEvent" e WHERE e."flowId" = f."id" AND e."action" = 'approve')
      AND NOT EXISTS (SELECT 1 FROM "ChangeRequestMember" m WHERE m."openLockKey" = 'flow:' || f."id")
), numbered AS MATERIALIZED (
    SELECT t.*, gen_random_uuid()::text AS "crId", gen_random_uuid()::text AS "memberId", gen_random_uuid()::text AS "eventId",
           p."nextChangeRequestNumber" + ROW_NUMBER() OVER (PARTITION BY t."projectId" ORDER BY t."id") - 1 AS "number"
    FROM targets t JOIN "Project" p ON p."id" = t."projectId"
), crs AS (
    INSERT INTO "ChangeRequest" ("id", "projectId", "number", "title", "reason", "status", "kind", "createdById", "updatedAt")
    SELECT "crId", "projectId", "number", "name", '', CASE WHEN "status" = 'review' THEN 'in_review' ELSE 'open' END, 'reopen', "actorId", CURRENT_TIMESTAMP
    FROM numbered
    RETURNING "id"
), members AS (
    INSERT INTO "ChangeRequestMember" ("id", "changeRequestId", "kind", "targetId", "targetCode", "targetName", "baseline", "openLockKey", "addedById")
    SELECT "memberId", "crId", 'flow', "id", "code", "name", NULL, 'flow:' || "id", "actorId" FROM numbered
    RETURNING "id"
), events AS (
    INSERT INTO "ChangeRequestEvent" ("id", "changeRequestId", "action", "data", "actorId")
    SELECT "eventId", "crId", 'created', '{"backfill": true}'::jsonb, "actorId" FROM numbered
    RETURNING "id"
)
UPDATE "Project" p SET "nextChangeRequestNumber" = p."nextChangeRequestNumber" + n."cnt"
FROM (SELECT "projectId", COUNT(*)::int AS "cnt" FROM numbered GROUP BY "projectId") n
WHERE p."id" = n."projectId";

-- Overviews (name = project name, code = 'OVERVIEW', like describeTarget)
WITH targets AS (
    SELECT o."id", o."projectId", 'OVERVIEW' AS "code",
           COALESCE(NULLIF(btrim(pr."name"), ''), 'OVERVIEW') AS "name",
           o."status",
           COALESCE(
               (SELECT e."actorId" FROM "NarrativeReviewEvent" e WHERE e."overviewId" = o."id" AND e."action" = 'reopen' ORDER BY e."createdAt" DESC, e."id" DESC LIMIT 1),
               (SELECT e."actorId" FROM "NarrativeReviewEvent" e WHERE e."overviewId" = o."id" AND e."action" = 'approve' ORDER BY e."createdAt" DESC, e."id" DESC LIMIT 1)
           ) AS "actorId"
    FROM "ProjectOverview" o JOIN "Project" pr ON pr."id" = o."projectId"
    WHERE o."status" IN ('draft', 'review')
      AND EXISTS (SELECT 1 FROM "NarrativeReviewEvent" e WHERE e."overviewId" = o."id" AND e."action" = 'approve')
      AND NOT EXISTS (SELECT 1 FROM "ChangeRequestMember" m WHERE m."openLockKey" = 'overview:' || o."id")
), numbered AS MATERIALIZED (
    SELECT t.*, gen_random_uuid()::text AS "crId", gen_random_uuid()::text AS "memberId", gen_random_uuid()::text AS "eventId",
           p."nextChangeRequestNumber" + ROW_NUMBER() OVER (PARTITION BY t."projectId" ORDER BY t."id") - 1 AS "number"
    FROM targets t JOIN "Project" p ON p."id" = t."projectId"
), crs AS (
    INSERT INTO "ChangeRequest" ("id", "projectId", "number", "title", "reason", "status", "kind", "createdById", "updatedAt")
    SELECT "crId", "projectId", "number", "name", '', CASE WHEN "status" = 'review' THEN 'in_review' ELSE 'open' END, 'reopen', "actorId", CURRENT_TIMESTAMP
    FROM numbered
    RETURNING "id"
), members AS (
    INSERT INTO "ChangeRequestMember" ("id", "changeRequestId", "kind", "targetId", "targetCode", "targetName", "baseline", "openLockKey", "addedById")
    SELECT "memberId", "crId", 'overview', "id", "code", "name", NULL, 'overview:' || "id", "actorId" FROM numbered
    RETURNING "id"
), events AS (
    INSERT INTO "ChangeRequestEvent" ("id", "changeRequestId", "action", "data", "actorId")
    SELECT "eventId", "crId", 'created', '{"backfill": true}'::jsonb, "actorId" FROM numbered
    RETURNING "id"
)
UPDATE "Project" p SET "nextChangeRequestNumber" = p."nextChangeRequestNumber" + n."cnt"
FROM (SELECT "projectId", COUNT(*)::int AS "cnt" FROM numbered GROUP BY "projectId") n
WHERE p."id" = n."projectId";
