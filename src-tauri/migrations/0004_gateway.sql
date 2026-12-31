-- Remove seeded mock provider and any virtual/mock generation data.
DELETE FROM provider_configs WHERE provider_id = 'mock';

DELETE FROM assets
WHERE job_id IN (SELECT id FROM generation_jobs WHERE provider_id = 'mock');

DELETE FROM job_attempts
WHERE job_id IN (SELECT id FROM generation_jobs WHERE provider_id = 'mock');

DELETE FROM generation_jobs WHERE provider_id = 'mock';

DELETE FROM generation_batches WHERE provider_id = 'mock';

-- Real Tokon gateway configuration row.
INSERT OR IGNORE INTO provider_configs (id, provider_id, display_name, enabled, config, created_at, updated_at)
VALUES ('provider-tokon', 'tokon', 'Tokon 中转站', 1, '{"baseUrl":"https://tokon.tech"}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
