# AWS Deployment Notes

## Recommended v1 path

- Run the Node app on `AWS App Runner` or `ECS Fargate`
- Keep local development on SQLite
- Move production data to `RDS Postgres` before broad internal rollout
- Store only optional artifacts in `S3` if needed later

## Runtime configuration

Set these environment variables in AWS:

- `PORT`
- `APP_PASSWORD`
- `AUDIO_INNOVATION_AGENT_TOKEN`
- `AUTO_MEDIA_FILL_ENABLED`
- `AUTO_MEDIA_FILL_OVERWRITE`
- `AUTO_MEDIA_FILL_INTERVAL_HOURS`
- `ANTHROPIC_API_KEY`
- `ANTHROPIC_MODEL`

## Current code status

- The app is still SQLite-first in this repo
- Analyst ranking is deterministic and safe to host as-is
- Claude is optional and only used for narrative summaries on top of structured results
- No AWS-specific infrastructure code is included yet

## Migration note

Before multi-user production rollout:

- replace SQLite with Postgres-backed data access
- keep the same API contracts for `/api/campaigns` and `/api/analyst/*`
- preserve the current derived analyst model:
  - `entity_profiles`
  - `entity_campaign_rollups`
  - `entity_aliases`
