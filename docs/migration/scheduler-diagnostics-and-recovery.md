# Scheduler: recovery, diagnostics, integration checks

Existing Docker topology only: panda-web + panda-scheduler + current Supabase.
Deploy with the existing paired auto-deploy; do not install a second scheduler or run a second cron. No new database migration is included. The technical log uses the existing app_audit_events table, module system. Fallback queue is bounded to 300 records in the existing web .next/cache volume; flushes on the next recorded event or opening the system log. Technical records have a 90-day retention target (opportunistic cleanup, not business audit deletion). No provider response body, headers, tokens or passwords are included in these new records. The request correlation identifier is local to the diagnostic event; version is shown when PANDA_RELEASE_SHA is supplied. Export is the current filtered page, not the entire database. Framework exceptions and explicitly instrumented operations are covered; container outages, errors before Node starts and arbitrary client-side failures still require infrastructure diagnostics.

The validation UI tests new credentials before replacing the current Vault values. Changed WB fields are checked separately; category ping does not guarantee every possible operation permission. Yandex and Ozon use permissions/account checks; MPStats uses a read-only category request. All checks use fixed provider hosts, bounded request time, no redirects and no mutation of marketplace data. Rejected candidates leave the prior secrets untouched. The production accounts must be tested separately; never put tokens into GitHub, CI logs or diagnostic reports.

The confirmed daily operations can share a process-local lock and verified manual completion marker. This deployment assumes one panda-web process; the existing database leases remain in place for paged finance imports. External clients are not covered by that in-process throttle. Ozon cursor expiry restarts the unpublished generation and preserves prior publication. WB fullstats 204 leaves uncertain batches deferred; it is not proof of zero advertising. Do not mark coverage complete based on a 204. Temporary failures must not erase the existing financial data.

Ozon daily-sync quarantine reconciliation prefers an exact `sync_terminal_receipt`, then a successful `sync_verified` record for the attempt's target day. Releases without terminal receipts may use only one unaggregated legacy `system_error` within the calculated Ozon dispatch window plus the handler timeout (currently two hours), with source `scheduler`, method `GET`, category `RATE_LIMIT`, internal and provider HTTP 429, and provider path `/v1/analytics/stocks`. The legacy event must not contain `attempt_key` or `target_day`; it proves only that the handler returned with a retryable limit response, never that synchronization completed. Multiple, aggregated, mismatched, or out-of-window events leave the Ozon attempt quarantined.

Acceptance after CI and deployment:
- check both services with the existing manage.sh check command
- open Administration / Logs / System errors; verify normalized HTTP and diagnostic fields
- check all connections without changing secrets, then replace only credentials confirmed invalid
- confirm Ozon 22–26 November and advertising 12–26 November coverage, WB advertising and finance snapshots, Yandex financial coverage
- verify FBO Preview with the internal Supabase URL and confirm no duplicate manual/automatic writes
- check active stage status and retry timestamps; use existing rollback if a release regresses.
