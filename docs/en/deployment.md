# SolveSync · Deployment and migration

[Home](../../README.md) · [简体中文](../zh-CN/deployment.md)

## Configuration

Copy `configs/config.example.json` to `configs/config.json` and run `./solvesync`. The default lookup falls back to an existing root config.json. Use `-config` to select another file. Set `listen`, `public_url` and `data_dir`. Relative paths resolve from the configuration directory. The example uses `../data`.

Complete root setup locally at `/manage/` before exposing the service. Use HTTPS and disable proxy buffering for SSE. Create one contest per team, including teams entering the same event. Manage members and reset tokens in the portal. Captains can add challenges on the board or use the [import API](api.md).

## Migration

Stop the service and back up the entire data directory, including SQLite WAL files, `links.key` and games/{id}/team.db, along with the service configuration. Restrict access to backups. Keep the same resolved data directory when moving the configuration. Members sign in again at `/` with their existing tokens. Only data already imported into the database is available after upgrade. Verify /healthz, sign-in, rosters, challenges and activity before retiring the backup.

Start one instance with the original configuration. Before applying pending migrations the service snapshots the catalog, registered contest databases and available `links.key` to `data_dir/backups/`. Each manifest lists file checksums and database versions. `migration_backups` defaults to 3 successful upgrade backups. Set it to 0 to retain all. Failed upgrades keep their backups separately.

If startup fails, stop the service, fix the reported cause and restart to resume. To roll back, restore the matching backup into a clean directory with the previous binary and configuration. Verify the manifest hashes and restore the key with its databases. Keep the full offline copy for uncatalogued data. Older releases may lack downgrade checks.
